import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeStatuses, statusMatches, pickRule, rulesFor, clampRetries, clampBan, maxExtraBytes, type RetryRuleCfg,
} from '../src/modules/proxy-engine/retry-rules.ts';

const rule = (o: Partial<RetryRuleCfg>): RetryRuleCfg => ({
  id: 'r', pool: null, username: null, statuses: '403', retries: 2, banMinutes: 0, switchCountry: null, enabled: true, ...o,
});

test('normalisation des statuts', () => {
  assert.equal(normalizeStatuses('403, 429 ,5XX'), '403,429,5xx');
  assert.equal(normalizeStatuses('403;403 403'), '403');
  assert.equal(normalizeStatuses(''), null);
  assert.equal(normalizeStatuses('   '), null);
  assert.equal(normalizeStatuses('abc'), null);
  assert.equal(normalizeStatuses('99'), null);
  assert.equal(normalizeStatuses('600'), null);
  assert.equal(normalizeStatuses('403,xyz'), null);
  assert.equal(normalizeStatuses('6xx'), null);
  assert.equal(normalizeStatuses(Array.from({ length: 51 }, (_, i) => 100 + i).join(',')), null);
});

test('un statut correspond à un code ou à une classe', () => {
  assert.equal(statusMatches('403,429', 403), true);
  assert.equal(statusMatches('403,429', 404), false);
  assert.equal(statusMatches('5xx', 503), true);
  assert.equal(statusMatches('5xx', 499), false);
  assert.equal(statusMatches('4xx,5xx', 429), true);
  assert.equal(statusMatches('403', 0), false);
  assert.equal(statusMatches('403', NaN), false);
  assert.equal(statusMatches('5xx', 700), false);
});

test('le compte l\'emporte sur la catégorie, les règles désactivées sont ignorées', () => {
  const pool = rule({ id: 'pool', pool: 'Résidentiel', statuses: '403', retries: 3 });
  const acct = rule({ id: 'acct', username: 'alice', statuses: '403', retries: 1 });
  const off = rule({ id: 'off', username: 'alice', statuses: '429', enabled: false });
  assert.equal(pickRule([pool, acct], 'alice', 'Résidentiel', 403)?.id, 'acct');
  assert.equal(pickRule([pool, acct], 'bob', 'Résidentiel', 403)?.id, 'pool');
  assert.equal(pickRule([pool, acct], 'bob', 'Autre', 403), null);
  assert.equal(pickRule([off], 'alice', null, 429), null);
  assert.equal(pickRule([pool], 'bob', null, 403), null);
  assert.equal(pickRule([pool, acct], 'alice', 'Résidentiel', 200), null);
});

test('règles retenues pour un compte', () => {
  const a = rule({ id: 'a', pool: 'P' });
  const b = rule({ id: 'b', username: 'alice' });
  const c = rule({ id: 'c', pool: 'Q' });
  assert.deepEqual(rulesFor([a, b, c], 'alice', 'P').map((r) => r.id), ['a', 'b']);
  assert.deepEqual(rulesFor([a, b, c], 'bob', null).map((r) => r.id), []);
});

test('bornes : retries 1-5, bannissement 0-1440 min, surcoût borné', () => {
  assert.equal(clampRetries(0), 1);
  assert.equal(clampRetries(99), 5);
  assert.equal(clampRetries(NaN), 1);
  assert.equal(clampBan(-5), 0);
  assert.equal(clampBan(99999), 1440);
  assert.equal(clampBan(30.9), 30);
  assert.equal(maxExtraBytes(3), 3 * 32 * 1024);
  assert.equal(maxExtraBytes(100), 5 * 32 * 1024);
});
