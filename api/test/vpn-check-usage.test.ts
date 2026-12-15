import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bump, defaultQuota, effectiveQuota, quotaStatus, rolled } from '../src/modules/proxy-engine/vpn-check-usage.ts';

const D1 = Date.UTC(2026, 11, 15, 10);
const D2 = Date.UTC(2026, 11, 16, 1);
const M2 = Date.UTC(2027, 0, 2, 1);

test('compteurs : jour, mois, remise à zéro au changement', () => {
  let m = bump({}, 'proxycheck', D1);
  m = bump(m, 'proxycheck', D1);
  assert.equal(quotaStatus(m.proxycheck, null, D1).usedDay, 2);
  assert.equal(quotaStatus(m.proxycheck, null, D2).usedDay, 0); // lendemain
  assert.equal(quotaStatus(m.proxycheck, null, D2).usedMonth, 2); // même mois
  assert.equal(quotaStatus(m.proxycheck, null, M2).usedMonth, 0); // mois suivant
  assert.equal(quotaStatus(m.proxycheck, null, M2).total, 2);
  assert.equal(rolled(undefined, D1).dayCount, 0);
});

test('quota : défauts, réglage, illimité, épuisé', () => {
  assert.deepEqual(defaultQuota('proxycheck', false), { limit: 100, period: 'day' });
  assert.deepEqual(defaultQuota('proxycheck', true), { limit: 1000, period: 'day' });
  assert.deepEqual(defaultQuota('ip2location', true), { limit: 50_000, period: 'month' });
  assert.equal(defaultQuota('vpndetection', true), null);
  assert.deepEqual(effectiveQuota('{"proxycheck":{"limit":5000,"period":"month"}}', 'proxycheck', true), { limit: 5000, period: 'month' });
  assert.equal(effectiveQuota('{"proxycheck":{"limit":0}}', 'proxycheck', true), null);
  assert.deepEqual(effectiveQuota('pas du json', 'proxycheck', true), { limit: 1000, period: 'day' });
  let m = {};
  for (let i = 0; i < 3; i++) m = bump(m, 'x', D1);
  const s = quotaStatus((m as any).x, { limit: 3, period: 'day' }, D1);
  assert.equal(s.exhausted, true);
  assert.equal(s.remaining, 0);
  assert.equal(quotaStatus((m as any).x, { limit: 10, period: 'day' }, D1).remaining, 7);
});

test('dernière erreur conservée', () => {
  const m = bump({}, 'ip2location', D1, 'quota dépassé');
  assert.equal(quotaStatus(m.ip2location, null, D1).lastError, 'quota dépassé');
});
