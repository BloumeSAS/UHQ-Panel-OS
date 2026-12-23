import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CidrIndex, FLAG, formatCidr, parseCidr, parseIp, typesOfFlags } from '../src/modules/proxy-engine/cidr-trie.ts';

test('parseIp : IPv4, IPv6, IPv4 mappée, invalides', () => {
  assert.deepEqual([...parseIp('1.2.3.4')!.bytes], [1, 2, 3, 4]);
  assert.equal(parseIp('1.2.3.4')!.v, 4);
  assert.equal(parseIp('2001:db8::1')!.v, 6);
  assert.deepEqual([...parseIp('::1')!.bytes].slice(14), [0, 1]);
  const m = parseIp('::ffff:10.0.0.1')!;
  assert.equal(m.v, 4);
  assert.deepEqual([...m.bytes], [10, 0, 0, 1]);
  for (const bad of ['', '1.2.3', '1.2.3.256', '1.2.3.4.5', 'abc', '2001:::1', '1:2:3:4:5:6:7:8:9', 'g::1']) assert.equal(parseIp(bad), null, bad);
});

test('parseCidr : longueurs, commentaires, adresse seule', () => {
  assert.equal(parseCidr('10.0.0.0/8')!.len, 8);
  assert.equal(parseCidr('10.0.0.1')!.len, 32);
  assert.equal(parseCidr('2001:db8::/32')!.len, 32);
  assert.equal(parseCidr('2001:db8::1')!.len, 128);
  assert.equal(parseCidr('  1.2.3.0/24  # commentaire')!.len, 24);
  assert.equal(parseCidr('# seulement un commentaire'), null);
  assert.equal(parseCidr('1.2.3.0/33'), null);
  assert.equal(parseCidr('1.2.3.0/x'), null);
});

test('recherche : plages contenantes, drapeaux cumulés, hors plage', () => {
  const idx = new CidrIndex();
  assert.equal(idx.add('1.2.3.0/24', FLAG.vpn), true);
  assert.equal(idx.add('1.2.0.0/16', FLAG.datacenter), true);
  assert.equal(idx.add('9.9.9.9', FLAG.tor), true);
  assert.equal(idx.add('2001:db8::/32', FLAG.proxy), true);
  assert.equal(idx.add('n’importe quoi', FLAG.vpn), false);
  assert.equal(idx.lookup('1.2.3.77'), FLAG.vpn | FLAG.datacenter);
  assert.equal(idx.lookup('1.2.9.1'), FLAG.datacenter);
  assert.equal(idx.lookup('1.3.0.1'), 0);
  assert.equal(idx.lookup('9.9.9.9'), FLAG.tor);
  assert.equal(idx.lookup('9.9.9.10'), 0);
  assert.equal(idx.lookup('2001:db8:abcd::1'), FLAG.proxy);
  assert.equal(idx.lookup('2001:db9::1'), 0);
  assert.equal(idx.lookup('::ffff:1.2.3.4'), FLAG.vpn | FLAG.datacenter);
  assert.equal(idx.lookup('pas une ip'), 0);
  assert.deepEqual(typesOfFlags(FLAG.vpn | FLAG.tor), ['vpn', 'tor']);
});

test('volume : 200 000 plages, recherches correctes', () => {
  const idx = new CidrIndex();
  for (let i = 0; i < 200_000; i++) idx.add(`${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}.0/24`, FLAG.datacenter);
  assert.equal(idx.ranges, 200_000);
  assert.equal(idx.lookup('3.13.63.200'), FLAG.datacenter);
  assert.equal(idx.lookup('200.1.1.1'), 0);
});

test('la forme écrite sur disque se relit à l’identique et ne garde rien du texte d’origine', () => {
  for (const line of ['10.0.0.0/8  # commentaire', '203.0.113.7', '2001:db8::/32 ; note', '::1', '::ffff:1.2.3.4/120', '0.0.0.0/0']) {
    const parsed = parseCidr(line)!;
    const written = formatCidr(parsed);
    assert.match(written, /^[0-9a-f.:]+\/\d{1,3}$/);
    assert.deepEqual(parseCidr(written), parsed, line);
  }
  assert.equal(formatCidr(parseCidr('203.0.113.7 <script>')!), '203.0.113.7/32');
});
