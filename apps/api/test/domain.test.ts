import { describe, expect, it } from 'vitest';
import { ACCOUNT, canTransition, commissionMinor, isBalanced, partnerAmount, priceService, rankDrivers, ServiceStatus } from '@vsp/shared';

describe('service and money rules', () => {
  it('prices a recovery as call-out plus distance and refuses a discount above the gross', () => {
    const quote = priceService({ method: 'callout_plus_distance', defaultChargeMinor: 15000, perKmMinor: 500, distanceKm: 12 });
    expect(quote.grossMinor).toBe(21000);
    expect(quote.netMinor).toBe(21000);
    expect(() => priceService({ method: 'flat', defaultChargeMinor: 1000, discountMinor: 1001 })).toThrow(/discount/);
  });

  it('keeps historical transitions closed and calculates commission and partner share from operating profit', () => {
    expect(canTransition(ServiceStatus.Draft, ServiceStatus.PendingAssignment)).toBe(true);
    expect(canTransition(ServiceStatus.Completed, ServiceStatus.Cancelled)).toBe(false);
    expect(canTransition(ServiceStatus.Assigned, ServiceStatus.Accepted)).toBe(true);
    expect(commissionMinor('percentage', 21000, 1000, 0)).toBe(2100);
    expect(commissionMinor('salary', 21000, 1000, 0)).toBe(0);
    const share = partnerAmount(100000, 30000, 200);
    expect(share.baseMinor).toBe(70000);
    expect(share.amountMinor).toBe(1400);
    expect(partnerAmount(-5000, 0, 200).amountMinor).toBe(0);
  });

  it('does not rank an ineligible driver and keeps journals balanced', () => {
    const ranked = rankDrivers([
      { id: 'near', hardOk: true, distanceKm: 1, assignedToday: 0, assignmentsInWindow: 0, minutesSinceAssigned: 10, liveServices: 0 },
      { id: 'off', hardOk: false, hardReason: 'Not checked in', distanceKm: 0.1, assignedToday: 0, assignmentsInWindow: 0, minutesSinceAssigned: 1000, liveServices: 0 }
    ]);
    expect(ranked[0]?.id).toBe('near');
    expect(ranked.find(row => row.id === 'off')?.eligible).toBe(false);
    const unknown = rankDrivers([
      { id: 'fresh', hardOk: true, distanceKm: 8, assignedToday: 1, assignmentsInWindow: 1, minutesSinceAssigned: 10, liveServices: 0 },
      { id: 'stale', hardOk: true, distanceKm: 0, distanceUnknown: true, assignedToday: 0, assignmentsInWindow: 0, minutesSinceAssigned: 10, liveServices: 0 }
    ]);
    expect(unknown.find(row => row.id === 'stale')?.explanation).toMatch(/location unknown/);
    const tied = rankDrivers([
      { id: 'b', hardOk: true, distanceKm: 2, assignedToday: 0, assignmentsInWindow: 0, minutesSinceAssigned: 10, liveServices: 0 },
      { id: 'a', hardOk: true, distanceKm: 2, assignedToday: 0, assignmentsInWindow: 0, minutesSinceAssigned: 10, liveServices: 0 }
    ]);
    expect(tied[0]?.id).toBe('a');
    expect(isBalanced([
      { direction: 'debit', amountMinor: 100 },
      { direction: 'credit', amountMinor: 100 }
    ])).toBe(true);
    expect(ACCOUNT.partnerDistribution).toBe('3400');
  });
});
