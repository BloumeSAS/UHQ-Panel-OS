import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shardFaultyIndexes } from '../src/modules/vpn/shard-log.ts';

test('sorties fautives lues dans le journal de sing-box', () => {
  assert.deepEqual(shardFaultyIndexes('FATAL create service: initialize outbound[3]: bad uuid', 10), [3]);
  assert.deepEqual(shardFaultyIndexes('initialize outbound/vless[out7]: x\ninitialize outbound[2]: y', 10).sort(), [2, 7]);
  assert.deepEqual(shardFaultyIndexes('outbound[99]: hors plage', 10), []);
  assert.deepEqual(shardFaultyIndexes('erreur sans indice', 10), []);
});
