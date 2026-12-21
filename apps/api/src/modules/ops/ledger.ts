import type { ClientSession, Types } from 'mongoose';
import { ACCOUNT, SYSTEM_ACCOUNTS, isBalanced, type Direction } from '@vsp/shared';
import { AppError, isDuplicateKeyError } from '../../core/errors';
import { requireTenantContext } from '../../core/db/tenant-context';
import { withTransaction } from '../../core/db/transaction';
import { writeAudit } from '../../core/audit/audit';
import { formatReference, nextSeq } from '../../core/counters/counters';
import { FiscalPeriod, JournalEntry, JournalLine, LedgerAccount } from './models';

export interface PostingLine {
  accountCode: string;
  direction: Direction;
  amountMinor: number;
  partyType?: string | null;
  partyId?: string | null;
  serviceId?: string | null;
  memo?: string | null;
}

export interface PostingInput {
  postingKey: string;
  date: string;
  module: string;
  sourceType: string;
  sourceId: string;
  description: string;
  lines: PostingLine[];
  postedBy: string;
  reversalOf?: Types.ObjectId | null;
}

export function periodOf(date: string): string {
  return date.slice(0, 7);
}

export async function ensureChart(session?: ClientSession): Promise<void> {
  for (const account of SYSTEM_ACCOUNTS) {
    const existing = await LedgerAccount.findOne({ code: account.code }).session(session ?? null);
    if (existing) continue;
    await LedgerAccount.create(
      [{ ...account, isSystem: true, active: true }] as any,
      session ? { session, ordered: true } : undefined
    );
  }
}

async function accountId(code: string, session: ClientSession): Promise<Types.ObjectId> {
  const account = await LedgerAccount.findOne({ code, active: true }).session(session);
  if (!account) throw new AppError('VALIDATION', `Unknown ledger account ${code}`);
  return account._id as Types.ObjectId;
}

async function claimPeriod(period: string, session: ClientSession): Promise<void> {
  const open = await FiscalPeriod.findOneAndUpdate(
    { period, status: 'open' },
    { $inc: { postingCount: 1 } },
    { session, new: true }
  );
  if (open) return;
  const locked = await FiscalPeriod.findOne({ period, status: 'locked' }).session(session);
  if (locked) throw new AppError('PERIOD_LOCKED', `Period ${period} is locked`);
  try {
    await FiscalPeriod.create([{ period, status: 'open', postingCount: 1 }] as any, { session, ordered: true });
  } catch (err) {
    if (!isDuplicateKeyError(err)) throw err;
    const again = await FiscalPeriod.findOneAndUpdate(
      { period, status: 'open' },
      { $inc: { postingCount: 1 } },
      { session, new: true }
    );
    if (!again) throw new AppError('PERIOD_LOCKED', `Period ${period} is locked`);
  }
}

/** The only writer of journal entries. A second journal with the same posting key is refused. */
export async function postJournal(session: ClientSession, input: PostingInput): Promise<{ id: string; number: string }> {
  if (!input.postingKey) throw new AppError('VALIDATION', 'A posting key is required');
  if (!isBalanced(input.lines) || input.lines.length < 2) {
    throw new AppError('UNBALANCED_JOURNAL', 'A journal must balance and contain at least two lines');
  }
  if (input.lines.some(line => line.amountMinor <= 0)) {
    throw new AppError('VALIDATION', 'Journal line amounts must be positive');
  }
  const duplicate = await JournalEntry.findOne({ postingKey: input.postingKey }).session(session);
  if (duplicate) throw new AppError('POSTING_KEY_EXISTS', 'This business fact has already been posted');

  await ensureChart(session);
  await claimPeriod(periodOf(input.date), session);
  const companyId = requireTenantContext().companyId;
  const number = formatReference('JNL', await nextSeq(companyId, 'journal'));
  const total = input.lines.filter(line => line.direction === 'debit').reduce((sum, line) => sum + line.amountMinor, 0);
  const created = await JournalEntry.create(
    [
      {
        number,
        date: input.date,
        period: periodOf(input.date),
        module: input.module,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
        postingKey: input.postingKey,
        reversalOf: input.reversalOf ?? null,
        description: input.description,
        totalMinor: total,
        postedBy: input.postedBy
      }
    ] as any,
    { session, ordered: true }
  );
  const journal = created[0] as { _id: Types.ObjectId };
  const lines = [];
  for (const line of input.lines) {
    lines.push({
      journalId: journal._id,
      accountId: await accountId(line.accountCode, session),
      accountCode: line.accountCode,
      direction: line.direction,
      amountMinor: line.amountMinor,
      date: input.date,
      partyType: line.partyType ?? null,
      partyId: line.partyId ?? null,
      serviceId: line.serviceId ?? null,
      memo: line.memo ?? null
    });
  }
  await JournalLine.create(lines as any, { session, ordered: true });
  await writeAudit(session, {
    action: 'journal.post',
    entityType: 'journal_entry',
    entityId: String(journal._id),
    after: { postingKey: input.postingKey, number, totalMinor: total }
  });
  return { id: String(journal._id), number };
}

export async function reverseJournal(session: ClientSession, journalId: string, postedBy: string, date: string): Promise<{ id: string; number: string }> {
  const original = await JournalEntry.findById(journalId).session(session);
  if (!original) throw AppError.notFound();
  const lines = await JournalLine.find({ journalId: original._id }).session(session);
  return postJournal(session, {
    postingKey: `reversal:${String(original._id)}`,
    date,
    module: original.module,
    sourceType: 'journal_reversal',
    sourceId: String(original._id),
    description: `Reversal of ${original.number}`,
    postedBy,
    reversalOf: original._id as Types.ObjectId,
    lines: lines.map(line => ({
      accountCode: line.accountCode,
      direction: line.direction === 'debit' ? 'credit' : 'debit',
      amountMinor: line.amountMinor,
      partyType: line.partyType,
      partyId: line.partyId,
      serviceId: line.serviceId,
      memo: `Reversal of ${original.number}`
    }))
  });
}

export async function setPeriodStatus(period: string, status: 'open' | 'locked'): Promise<unknown> {
  const existing = await FiscalPeriod.findOne({ period });
  if (!existing && status === 'locked') throw new AppError('PERIOD_NOT_LOCKED', 'That period has no postings to lock');
  if (!existing) {
    const created = await FiscalPeriod.create({ period, status, postingCount: 0 });
    return { period, status: created.status };
  }
  if (existing.status === status) return { period, status };
  const updated = await FiscalPeriod.findOneAndUpdate({ period, status: status === 'locked' ? 'open' : 'locked' }, { $set: { status, lockedAt: status === 'locked' ? new Date() : null } }, { new: true });
  if (!updated) throw new AppError('PERIOD_LOCKED', 'The period status changed concurrently');
  return { period, status: updated.status };
}

export async function accountStatement(code: string, from?: string, to?: string): Promise<unknown> {
  await ensureChart();
  const account = await LedgerAccount.findOne({ code });
  if (!account) throw AppError.notFound();
  const filter: Record<string, unknown> = { accountId: account._id };
  if (from || to) filter.date = { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) };
  const lines = await JournalLine.find(filter).sort({ date: 1, _id: 1 }).limit(500);
  let running = 0;
  const rows = lines.map(line => {
    running += line.direction === 'debit' ? line.amountMinor : -line.amountMinor;
    return {
      id: String(line._id),
      journalId: String(line.journalId),
      date: line.date,
      direction: line.direction,
      amountMinor: line.amountMinor,
      memo: line.memo,
      runningMinor: running
    };
  });
  return { account: { id: String(account._id), code: account.code, name: account.name, type: account.type }, lines: rows };
}

export async function trialBalance(): Promise<{ debits: number; credits: number; balanced: boolean }> {
  const grouped = await JournalLine.aggregate<{ _id: string; total: number }>([
    { $group: { _id: '$direction', total: { $sum: '$amountMinor' } } }
  ]);
  const debits = grouped.find(row => row._id === 'debit')?.total ?? 0;
  const credits = grouped.find(row => row._id === 'credit')?.total ?? 0;
  return { debits, credits, balanced: debits === credits };
}

export async function profitForPeriod(period: string): Promise<{ incomeMinor: number; expenseMinor: number; profitMinor: number }> {
  const lines = await JournalLine.find({ date: { $gte: `${period}-01`, $lte: `${period}-31` } });
  const accounts = await LedgerAccount.find({ code: { $in: lines.map(line => line.accountCode) } });
  const typeOf = new Map(accounts.map(account => [account.code, account.type]));
  let income = 0;
  let expense = 0;
  for (const line of lines) {
    if (line.accountCode === ACCOUNT.partnerDistribution) continue;
    const type = typeOf.get(line.accountCode);
    if (type === 'income') income += line.direction === 'credit' ? line.amountMinor : -line.amountMinor;
    if (type === 'expense') expense += line.direction === 'debit' ? line.amountMinor : -line.amountMinor;
  }
  return { incomeMinor: income, expenseMinor: expense, profitMinor: income - expense };
}

export async function runIntegrity(): Promise<{ ok: boolean; checks: { name: string; ok: boolean; detail?: string }[] }> {
  const checks: { name: string; ok: boolean; detail?: string }[] = [];
  const trial = await trialBalance();
  checks.push({ name: 'trial_balance', ok: trial.balanced, detail: `${trial.debits} debits, ${trial.credits} credits` });
  const journals = await JournalEntry.find({}).limit(1000);
  let unbalanced = 0;
  for (const journal of journals) {
    const lines = await JournalLine.find({ journalId: journal._id });
    if (!isBalanced(lines)) unbalanced += 1;
  }
  checks.push({ name: 'journals_balance', ok: unbalanced === 0, detail: unbalanced ? `${unbalanced} unbalanced` : 'all balanced' });
  const items = await (await import('./models')).DriverOpenItem.find({
    $expr: { $gt: [{ $add: ['$settledMinor', '$reservedMinor'] }, '$amountMinor'] }
  });
  checks.push({ name: 'open_item_reservation', ok: items.length === 0, detail: items.length ? `${items.length} over-reserved` : 'within limits' });
  return { ok: checks.every(check => check.ok), checks };
}

export async function postBalancedJournal(
  who: string,
  input: { postingKey: string; date: string; description: string; lines: PostingLine[]; module?: string; sourceType?: string; sourceId?: string }
): Promise<{ id: string; number: string }> {
  return withTransaction(session =>
    postJournal(session, {
      postingKey: input.postingKey,
      date: input.date,
      module: input.module ?? 'manual',
      sourceType: input.sourceType ?? 'manual',
      sourceId: input.sourceId ?? input.postingKey,
      description: input.description,
      postedBy: who,
      lines: input.lines
    })
  );
}
