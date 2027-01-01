import { describe, expect, it } from 'vitest';
import { looksLikeMapsLink, parseMapsLink } from '@vsp/shared';
import { isPrivateAddress, resolveMapsLink } from '../src/modules/ops/maps-resolve';

describe('maps link parser', () => {
  it('parses the WhatsApp Google Maps example', () => {
    const parsed = parseMapsLink('https://maps.google.com/?q=25.173058,55.402184');
    expect(parsed).toMatchObject({ kind: 'coordinates', lat: 25.173058, lng: 55.402184 });
  });

  it('parses wrapped WhatsApp text, @ pins, data pins, and geo URIs', () => {
    expect(parseMapsLink('Location\nhttps://www.google.com/maps/@25.2,55.3,17z')).toMatchObject({ kind: 'coordinates', lat: 25.2, lng: 55.3 });
    expect(parseMapsLink('https://www.google.com/maps/place/Test/data=!3d25.1!4d55.4')).toMatchObject({ kind: 'coordinates', lat: 25.1, lng: 55.4 });
    expect(parseMapsLink('geo:25.17,55.40')).toMatchObject({ kind: 'coordinates', lat: 25.17, lng: 55.4 });
  });

  it('detects short links and rejects invalid Maps-looking text', () => {
    expect(parseMapsLink('https://maps.app.goo.gl/abc123')).toMatchObject({ kind: 'short' });
    expect(parseMapsLink('https://maps.google.com/?q=Marina')).toMatchObject({ kind: 'invalid' });
    expect(parseMapsLink('https://maps.google.com/?q=120,55')).toMatchObject({ kind: 'invalid' });
    expect(looksLikeMapsLink('Marina Walk')).toBe(false);
    expect(looksLikeMapsLink('https://maps.google.com/?q=Marina')).toBe(true);
  });
});

describe('maps link resolver security', () => {
  it('treats IPv4 and IPv6 private addresses as blocked', () => {
    expect(isPrivateAddress('127.0.0.1')).toBe(true);
    expect(isPrivateAddress('10.0.0.8')).toBe(true);
    expect(isPrivateAddress('192.168.1.9')).toBe(true);
    expect(isPrivateAddress('169.254.169.254')).toBe(true);
    expect(isPrivateAddress('::1')).toBe(true);
    expect(isPrivateAddress('fd12:3456:789a:1::1')).toBe(true);
    expect(isPrivateAddress('8.8.8.8')).toBe(false);
  });

  it('resolves a short link through an allowlisted redirect', async () => {
    const resolved = await resolveMapsLink('https://maps.app.goo.gl/abc123', {
      lookup: async () => [{ address: '8.8.8.8', family: 4 }],
      request: async ({ url }) => {
        if (url.hostname === 'maps.app.goo.gl') {
          return { status: 302, location: 'https://maps.google.com/?q=25.173058,55.402184' };
        }
        return { status: 200 };
      }
    });
    expect(resolved).toEqual({
      lat: 25.173058,
      lng: 55.402184,
      resolvedUrl: 'https://maps.google.com/?q=25.173058,55.402184'
    });
  });

  it('rejects private DNS answers, rebinding, unsafe redirects, and non-standard ports', async () => {
    await expect(resolveMapsLink('https://maps.app.goo.gl/abc123', {
      lookup: async () => [{ address: '127.0.0.1', family: 4 }]
    })).rejects.toThrow(/blocked address/);

    let lookups = 0;
    await expect(resolveMapsLink('https://maps.app.goo.gl/abc123', {
      lookup: async () => {
        lookups += 1;
        return lookups === 1 ? [{ address: '8.8.8.8', family: 4 }] : [{ address: '10.0.0.4', family: 4 }];
      },
      request: async () => ({ status: 302, location: 'https://maps.app.goo.gl/next' })
    })).rejects.toThrow(/blocked address/);

    await expect(resolveMapsLink('https://maps.app.goo.gl/abc123', {
      lookup: async () => [{ address: '8.8.8.8', family: 4 }],
      request: async () => ({ status: 302, location: 'https://evil.example/?q=1,2' })
    })).rejects.toThrow(/Only Google Maps links/);

    await expect(resolveMapsLink('https://maps.app.goo.gl:8443/abc123')).rejects.toThrow(/default HTTPS port|not valid/);
  });
});
