import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geoBatchRequest, geoProviderOf, parseGeoBatch } from '../src/modules/scraper/geo/geo-providers.ts';

test('réglage geoProvider : InternetData seulement avec une clé', () => {
  assert.equal(geoProviderOf('internetdata', 'k1'), 'internetdata');
  assert.equal(geoProviderOf('internetdata', ''), 'ip-api');
  assert.equal(geoProviderOf('', 'k1'), 'ip-api');
  assert.equal(geoProviderOf(undefined, ''), 'ip-api');
});

test("requête ip-api.com : inchangée, la clé d'InternetData n'y part jamais", () => {
  assert.deepEqual(geoBatchRequest('ip-api', ['1.1.1.1'], 'k1'), {
    url: 'http://ip-api.com/batch',
    headers: { 'Content-Type': 'application/json' },
    body: '[{"query":"1.1.1.1","fields":"query,countryCode,status"}]',
  });
});

test('requête InternetData : un lot, la clé en en-tête', () => {
  assert.deepEqual(geoBatchRequest('internetdata', ['1.1.1.1', '2001:db8::1'], 'k1'), {
    url: 'https://api.internetdata.io/batch',
    headers: { 'Content-Type': 'application/json', 'X-Api-Key': 'k1' },
    body: '{"ips":["1.1.1.1","2001:db8::1"]}',
  });
});

test('réponse ip-api.com', () => {
  const data = [{ query: '1.1.1.1', status: 'success', countryCode: 'AU' }, { query: '10.0.0.1', status: 'fail' }];
  assert.deepEqual(parseGeoBatch('ip-api', data), { '1.1.1.1': 'AU' });
  assert.deepEqual(parseGeoBatch('ip-api', null), {});
});

test('réponse InternetData : une IP sans pays ou en erreur est absente', () => {
  const data = {
    results: { '1.1.1.1': { location: { country: 'AU' } }, '10.0.0.1': { location: { country: '' } } },
    errors: { nonsense: { status: 400, error: 'not a valid IP address, AS number or domain' } },
  };
  assert.deepEqual(parseGeoBatch('internetdata', data), { '1.1.1.1': 'AU' });
  assert.deepEqual(parseGeoBatch('internetdata', { error: 'invalid API key' }), {});
});
