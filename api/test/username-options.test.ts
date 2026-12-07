import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseUsernameOptions, isCountryAllowed, effectiveTtl } from '../src/modules/proxy-engine/username-options.ts';

test('identifiant simple : aucune option', () => {
  assert.equal(parseUsernameOptions('alice'), null);
  assert.equal(parseUsernameOptions('alice-bob'), null);
  assert.equal(parseUsernameOptions(''), null);
});

test('convention historique -session- inchangée', () => {
  assert.deepEqual(parseUsernameOptions('alice-session-abc123'), { base: 'alice', session: 'abc123', country: null, ttl: null });
  // La valeur de session peut contenir des tirets (UUID…), comme avant.
  assert.equal(parseUsernameOptions('alice-session-a1b2-c3d4')?.session, 'a1b2-c3d4');
  // Un compte dont le nom contient des tirets garde son nom entier.
  assert.equal(parseUsernameOptions('my-shop-session-x')?.base, 'my-shop');
});

test('pays, session et durée, dans n\'importe quel ordre', () => {
  const a = parseUsernameOptions('alice-country-fr-session-abc-ttl-600');
  assert.deepEqual(a, { base: 'alice', session: 'abc', country: 'FR', ttl: 600 });
  const b = parseUsernameOptions('alice-ttl-60-country-de');
  assert.deepEqual(b, { base: 'alice', session: null, country: 'DE', ttl: 60 });
  assert.equal(parseUsernameOptions('alice-country-us')?.country, 'US');
});

test('options invalides ou ambiguës : null (retour à l\'analyse historique)', () => {
  assert.equal(parseUsernameOptions('alice-country-france'), null);
  assert.equal(parseUsernameOptions('alice-country-f'), null);
  assert.equal(parseUsernameOptions('alice-country-'), null);
  assert.equal(parseUsernameOptions('alice-ttl-abc'), null);
  assert.equal(parseUsernameOptions('alice-ttl-0'), null);
  assert.equal(parseUsernameOptions('alice-ttl-99999999'), null);
  assert.equal(parseUsernameOptions('alice-ttl-86401'), null);
  assert.equal(parseUsernameOptions('-session-abc'), null);
  assert.equal(parseUsernameOptions('alice-session-a-session-b'), null);
  assert.equal(parseUsernameOptions('alice-country-fr-country-de'), null);
  assert.equal(parseUsernameOptions(`alice-session-${'x'.repeat(129)}`), null);
});

test('un compte dont le nom ressemble à une option reste utilisable', () => {
  // "my-country-xyz" : valeur de pays invalide → null → l'appelant garde le nom entier.
  assert.equal(parseUsernameOptions('my-country-xyz'), null);
});

test('le pays demandé reste dans le plafond du compte', () => {
  assert.equal(isCountryAllowed(null, 'FR'), true);
  assert.equal(isCountryAllowed('', 'FR'), true);
  assert.equal(isCountryAllowed('FR,DE', 'fr'), true);
  assert.equal(isCountryAllowed('fr, de', 'DE'), true);
  assert.equal(isCountryAllowed('FR,DE', 'US'), false);
});

test('la durée ne peut que raccourcir celle du compte', () => {
  assert.equal(effectiveTtl(1800, null), 1800);
  assert.equal(effectiveTtl(1800, 600), 600);
  assert.equal(effectiveTtl(1800, 7200), 1800);
  assert.equal(effectiveTtl(60, 1), 1);
});
