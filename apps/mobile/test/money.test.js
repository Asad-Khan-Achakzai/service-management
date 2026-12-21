import test from 'node:test';
import assert from 'node:assert/strict';
import { amountDueMinor, currencyFromWorkspace, formatMoney, parseMajorToMinor } from '../src/money.js';

test('formats minor units as major units with the company currency code', () => {
  assert.equal(formatMoney(1250, { currency: 'USD', locale: 'en' }), 'USD 12.50');
  assert.equal(formatMoney(0, { currency: 'USD', locale: 'en' }), 'USD 0.00');
  assert.equal(formatMoney(null, { currency: 'USD' }), '—');
});

test('does not invent a currency code when workspace currency is missing', () => {
  assert.equal(formatMoney(8000, { currency: null, locale: 'en' }), '80.00');
  assert.equal(currencyFromWorkspace({ currency: null, company: { currency: null } }).currency, null);
});

test('reads currency from workspace then company', () => {
  assert.equal(currencyFromWorkspace({ currency: 'EUR' }).currency, 'EUR');
  assert.equal(currencyFromWorkspace({ currency: null, company: { currency: 'GBP' } }).currency, 'GBP');
});

test('parses major-unit input into integer minor units', () => {
  assert.equal(parseMajorToMinor('12.5'), 1250);
  assert.equal(parseMajorToMinor('12.50'), 1250);
  assert.equal(parseMajorToMinor('12'), 1200);
  assert.equal(parseMajorToMinor(''), null);
  assert.equal(parseMajorToMinor('12.555'), null);
});

test('amount due uses net minus applied minus deposit', () => {
  assert.equal(amountDueMinor({ pricing: { netMinor: 7000 }, appliedMinor: 2000, depositMinor: 1000 }), 4000);
});

test('negative amounts keep the minus sign', () => {
  assert.match(formatMoney(-250, { currency: 'USD', locale: 'en' }), /-/);
});
