import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextBaseline, poolState } from '../src/modules/system/pool-state.ts';

test('catégorie vide, en panne, toujours en ligne', () => {
  assert.equal(poolState(0, 0, undefined), 'empty');
  assert.equal(poolState(100, 0, undefined), 'outage');
  assert.equal(poolState(100, 0, undefined, true), 'operational');
});

test('beaucoup de morts ne suffit pas à dégrader ; presque vide ou chute brutale oui', () => {
  assert.equal(poolState(10_000, 400, 420), 'operational');
  assert.equal(poolState(10_000, 2, undefined), 'degraded');
  assert.equal(poolState(10_000, 100, 420), 'degraded');
  assert.equal(poolState(4, 2, undefined), 'operational');
});

test('la référence suit lentement', () => {
  assert.equal(nextBaseline(undefined, 50), 50);
  assert.ok(nextBaseline(100, 0) > 98);
});
