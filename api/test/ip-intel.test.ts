import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { IpIntelDb, SOURCES, classify, parseBulkV4, sourceFile } from '../src/modules/ip-intel/ip-intel.core.ts';

test('classify : ordre des règles', () => {
  assert.equal(classify({ override: 'mobile', providerName: 'AWS' })!.type, 'mobile');
  assert.equal(classify({ providerName: 'Starlink', providerType: 'residential' })!.type, 'residential');
  assert.equal(classify({ asn: 16276, org: 'OVH' })!.confidence, 'high');
  assert.equal(classify({ asn: 1, org: 'Acme Hosting' })!.reason, 'keyword');
  assert.equal(classify({ asn: 1, org: 'Acme Hosting', category: 'i' })!.type, 'residential');
  assert.equal(classify({ asn: 3215, org: 'Orange' })!.confidence, 'low');
  assert.equal(classify({}), undefined);
});

test('parseBulkV4 : plages non triées, adresses seules, format Spamhaus', () => {
  const l = parseBulkV4('# x\n10.1.0.0/24\n9.9.9.9\n{"cidr":"11.0.0.0/8","sblid":"a"}\n10.0.0.0/16\n');
  for (const ip of ['10.0.255.255', '10.1.0.0', '9.9.9.9', '11.200.0.1']) assert.equal(l.has(ip), true, ip);
  for (const ip of ['10.2.0.0', '9.9.9.8', '::1', 'abc']) assert.equal(l.has(ip), false, ip);
});

test('IpIntelDb : charge un dossier, ignore un fichier corrompu', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ip-intel-'));
  const put = (id: string, data: string | Buffer) => fs.writeFileSync(sourceFile(dir, SOURCES.find((s) => s.id === id)!), data);
  try {
    put('ip2asn', zlib.gzipSync('1.0.0.0\t1.0.0.255\t3215\tFR\tOrange\n2001:db8::\t2001:db8::ffff\t3215\tFR\tOrange\n'));
    put('aws', JSON.stringify({ prefixes: [{ ip_prefix: '3.0.0.0/8' }] }));
    put('gcp', '{pas du json');
    put('firehol-proxies', '1.0.0.5\n');
    fs.writeFileSync(path.join(dir, 'overrides.csv'), '1.0.0.9/32,datacenter\n');
    const db = await IpIntelDb.load(dir);
    assert.equal(db.lookup('1.0.0.1').type, 'residential');
    assert.equal(db.lookup('1.0.0.1').country, 'FR');
    assert.deepEqual(db.lookup('1.0.0.5').lists, ['proxy']);
    assert.equal(db.lookup('1.0.0.9').reason, 'override');
    assert.equal(db.lookup('3.4.5.6').provider, 'AWS');
    assert.equal(db.lookup('2001:db8::1').asn, 3215);
    assert.equal(db.lookup('8.8.8.8').type, undefined);
    assert.equal(db.errors.length, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
