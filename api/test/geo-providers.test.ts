import { test } from 'node:test';
import assert from 'node:assert/strict';
import { geoBatchRequest, geoProviderOf, geoRefused, parseGeoBatch, UnknownIps } from '../src/modules/scraper/geo/geo-providers.ts';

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
  assert.deepEqual(parseGeoBatch('ip-api', data), { countries: { '1.1.1.1': 'AU' }, unknown: [], refused: [] });
  assert.deepEqual(parseGeoBatch('ip-api', null), { countries: {}, unknown: [], refused: [] });
});

test('réponse InternetData : IP sans pays et IP refusées, quota épuisé, sont séparées', () => {
  const data = {
    results: { '1.1.1.1': { location: { country: 'AU' } }, '10.0.0.1': { location: { country: '' } } },
    errors: {
      nonsense: { status: 400, error: 'not a valid IP address, AS number or domain' },
      '8.8.8.8': { status: 429, error: 'quota exceeded' },
      '9.9.9.9': { status: 500, error: 'internal error' },
    },
  };
  assert.deepEqual(parseGeoBatch('internetdata', data), {
    countries: { '1.1.1.1': 'AU' },
    unknown: ['10.0.0.1', 'nonsense'],
    refused: ['8.8.8.8'],
  });
  assert.deepEqual(parseGeoBatch('internetdata', { error: 'invalid API key' }), { countries: {}, unknown: [], refused: [] });
});

test('lot refusé en entier : clé, forfait ou quota, jamais une rafale ni ip-api.com', () => {
  for (const status of [401, 402, 403, 429]) assert.equal(geoRefused('internetdata', status, undefined), true);
  assert.equal(geoRefused('internetdata', 429, '2'), false);
  assert.equal(geoRefused('internetdata', 500, undefined), false);
  assert.equal(geoRefused('ip-api', 429, undefined), false);
});

test('une IP sans pays n’est pas redemandée avant la fin du délai', () => {
  const unknown = new UnknownIps(1000);
  unknown.add('10.0.0.1', 0);
  assert.equal(unknown.has('10.0.0.1', 999), true);
  assert.equal(unknown.has('10.0.0.1', 1000), false);
  assert.equal(unknown.has('1.1.1.1', 0), false);
});
