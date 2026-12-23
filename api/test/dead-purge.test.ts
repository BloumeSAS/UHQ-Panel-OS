import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePurgeMode, purgeWhere } from '../src/modules/checker/dead-purge.ts';

const and = (m: 'archived' | 'ko', includeManual = false, keepPools: string[] = []) => (purgeWhere(m, { includeManual, keepPools }) as { AND: any[] }).AND;

test('désactivé par défaut, valeur inconnue = désactivé', () => {
  assert.equal(parsePurgeMode(undefined), 'off');
  assert.equal(parsePurgeMode('all'), 'off');
  assert.equal(purgeWhere('off', { includeManual: true, keepPools: [] }), null);
});

test('jamais les blacklistés, VPN, nodes ; les imports manuels seulement si demandé', () => {
  const a = and('ko');
  assert.ok(a.some((c) => c.isBlacklisted === false));
  assert.ok(a.some((c) => c.vpnKind === null));
  assert.deepEqual(a[2].OR[1].provider.notIn, ['Node', 'Manual']);
  assert.deepEqual(and('ko', true)[2].OR[1].provider.notIn, ['Node']);
});

test('archived = morts définitifs ; ko = échec confirmé par le checker', () => {
  assert.deepEqual(and('archived').at(-1), { archived: true });
  assert.deepEqual(and('ko').at(-1), { isWorking: false, failCount: { gte: 1 } });
});

test('les catégories protégées sont exclues, pas les proxies sans catégorie', () => {
  const c = and('ko', false, ['vip']).find((x) => x.OR?.[0]?.pool === null);
  assert.deepEqual(c.OR[1].pool.notIn, ['vip']);
});
