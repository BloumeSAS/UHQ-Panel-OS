import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSourceUrl, splitSourceUrls, sourceKey, upsertSource, MAX_SOURCES, MAX_SOURCE_URLS } from '../src/modules/vpn/source-url.ts';

test('lien GitHub blob → fichier brut', () => {
  assert.equal(
    normalizeSourceUrl('https://github.com/user/repo/blob/main/sub/list.txt'),
    'https://raw.githubusercontent.com/user/repo/main/sub/list.txt',
  );
});

test('gist → brut ; autres adresses inchangées', () => {
  assert.equal(normalizeSourceUrl('https://gist.github.com/user/abc123'), 'https://gist.githubusercontent.com/user/abc123/raw');
  assert.equal(normalizeSourceUrl('https://raw.githubusercontent.com/u/r/main/a.txt'), 'https://raw.githubusercontent.com/u/r/main/a.txt');
  assert.equal(normalizeSourceUrl('https://github.com/u/r/raw/main/a.txt'), 'https://github.com/u/r/raw/main/a.txt');
  assert.equal(normalizeSourceUrl('https://example.com/x'), 'https://example.com/x');
  assert.equal(normalizeSourceUrl('pas une adresse'), 'pas une adresse');
});

test('plusieurs adresses : séparateurs, doublons, plafond', () => {
  assert.deepEqual(
    splitSourceUrls('https://a.test/1\nhttps://github.com/u/r/blob/m/x.txt, https://a.test/1 ;https://b.test/2'),
    ['https://a.test/1', 'https://raw.githubusercontent.com/u/r/m/x.txt', 'https://b.test/2'],
  );
  const many = Array.from({ length: 30 }, (_, i) => `https://h.test/${i}`).join('\n');
  assert.equal(splitSourceUrls(many).length, MAX_SOURCE_URLS);
  assert.deepEqual(splitSourceUrls('   '), []);
});

test('même source ajoutée deux fois : mise à jour, identifiant gardé', () => {
  const url = 'https://github.com/u/r/blob/m/x.txt';
  const a = { id: 'a', provider: 'url', url, pool: 'p', max: 20 };
  const r = upsertSource([a], { id: 'b', provider: 'url', url: 'https://raw.githubusercontent.com/u/r/m/x.txt ', pool: 'p', max: 0 })!;
  assert.equal(r.id, 'a');
  assert.equal(r.list.length, 1);
  assert.equal(r.list[0].max, 0);
  assert.equal(r.list[0].id, 'a');
  const other = upsertSource([a], { ...a, id: 'c', pool: 'autre' })!;
  assert.equal(other.id, 'c');
  assert.equal(other.list.length, 2);
  assert.notEqual(sourceKey({ provider: 'vpngate', countries: ['FR'] }), sourceKey({ provider: 'vpngate', countries: ['DE'] }));
});

test('trop de sources : refus clair, jamais un abandon silencieux', () => {
  const list = Array.from({ length: MAX_SOURCES }, (_, i) => ({ id: String(i), provider: 'url', url: `https://h.test/${i}`, pool: '' }));
  assert.equal(upsertSource(list, { id: 'n', provider: 'url', url: 'https://h.test/new', pool: '' }), null);
  assert.equal(upsertSource(list, { id: 'n', provider: 'url', url: 'https://h.test/3', pool: '' })!.id, '3');
});
