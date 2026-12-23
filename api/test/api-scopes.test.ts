import { test } from 'node:test';
import assert from 'node:assert/strict';
import { allowedScopes, effectiveScopes } from '../src/common/utils/api-scopes.ts';

const json = (v: unknown) => JSON.stringify(v);

test('seul un ADMIN a les portées qui voient tout le panel', () => {
  for (const role of ['USER', 'SUPPORT', '', 'admin']) {
    for (const scope of ['read:pool', 'read:users', 'write:users']) assert.ok(!allowedScopes(role).includes(scope), `${role} ${scope}`);
  }
  assert.ok(allowedScopes('ADMIN').includes('read:pool'));
});

test('une clé déjà enregistrée perd ce que son propriétaire n’a pas le droit d’avoir', () => {
  const stored = json(['read:proxies', 'read:pool', 'write:users']);
  assert.deepEqual(effectiveScopes(stored, 'USER'), ['read:proxies']);
  assert.deepEqual(effectiveScopes(stored, 'ADMIN'), ['read:proxies', 'read:pool', 'write:users']);
});

test('tout ce qui n’est pas un tableau de portées connues ne donne rien', () => {
  for (const stored of [json('read:proxies read:pool'), json({ 'read:pool': true }), 'null', 'pas du json', json(['*', 'tout', ['read:pool']])]) {
    assert.deepEqual(effectiveScopes(stored, 'ADMIN'), [], stored);
  }
});
