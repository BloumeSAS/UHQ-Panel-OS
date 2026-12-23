import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// configs.ts importe ses voisins sans extension (style Nest) : on l'ajoute à la volée pour tester le vrai parseur.
register(
  'data:text/javascript,export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (!s.startsWith(".")) throw e; return next(s + ".ts", c); } }',
);
const { parseSubscription, parseVpnInputs, parseVpnText } = await import('../src/modules/vpn/configs.ts');

const ovpn = (host: string, extra = '') => `client\ndev tun\nproto udp\nremote ${host} 1194\n${extra}<ca>\nAAAA\n</ca>\n`;
const wg = (host: string) => `[Interface]\nPrivateKey = k-${host}\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = p\nEndpoint = ${host}:51820\n`;
const link = (host: string) => `trojan://secret@${host}:443#nom`;

test('rappel du bug : des fichiers collés bout à bout n’en donnent qu’un', () => {
  assert.equal(parseVpnText(ovpn('a.example') + ovpn('b.example')).length, 1);
  assert.equal(parseVpnText(wg('a.example') + wg('b.example')).length, 1);
  assert.deepEqual(parseVpnText(wg('a.example') + link('b.example')).map((p) => p.kind), ['wireguard']);
});

test('chaque fichier est importé, les liens des autres aussi', () => {
  const files = [ovpn('a.example'), ovpn('b.example'), wg('c.example'), wg('d.example'), `${link('e.example')}\n${link('f.example')}\n`];
  const { parsed, unreadable } = parseVpnInputs(link('g.example'), files);
  assert.deepEqual(parsed.map((p) => `${p.kind}:${p.host}`), [
    'link:g.example', 'openvpn:a.example', 'openvpn:b.example', 'wireguard:c.example', 'wireguard:d.example', 'link:e.example', 'link:f.example',
  ]);
  assert.deepEqual(unreadable, []);
  assert.ok(!parsed[3].config.includes('d.example'), 'un fichier ne doit rien reprendre du suivant');
});

test('les fichiers sans configuration sont signalés, pas ignorés en silence', () => {
  const { parsed, unreadable } = parseVpnInputs('', ['rien ici', ovpn('a.example'), '', ovpn('b.example', '<connection>\n</connection>\n')]);
  assert.deepEqual(parsed.map((p) => p.host), ['a.example']);
  assert.deepEqual(unreadable, [0, 2, 3]);
});

test('la liste blanche OpenVPN s’applique à chaque fichier', () => {
  const { parsed } = parseVpnInputs('', [ovpn('a.example'), ovpn('b.example', 'up /tmp/x.sh\nscript-security 2\nplugin /tmp/y.so\n')]);
  assert.equal(parsed.length, 2);
  for (const p of parsed) assert.doesNotMatch(p.config, /^(up|script-security|plugin)\b/m);
});

test('grosse liste dans un fichier : pas de débordement de pile', () => {
  const big = Array.from({ length: 200_000 }, (_, i) => link(`h${i}.example`)).join('\n');
  assert.equal(parseVpnInputs('', [big]).parsed.length, 200_000);
});

test('textes piégés : temps linéaire (un texte quadratique figeait tout le processus)', () => {
  const n = 100_000;
  const hostile = [
    `[Interface]\n[Peer]\nEndpoint=a${' '.repeat(n)}b\n`,
    `ss://${'/'.repeat(n)}x`,
    `${'\n'.repeat(n)}x`,
    `${'\u2028'.repeat(n)}x`,
    `${'remote\n'.repeat(n)}`,
  ];
  for (const input of hostile) {
    const t = performance.now();
    parseSubscription(input);
    assert.ok(performance.now() - t < 2000, `trop lent sur « ${input.slice(0, 20)} »`);
  }
});

test('les écritures courantes restent reconnues (indentation, BOM, CRLF, IPv6, « / » final)', () => {
  const one = (s: string) => parseSubscription(s).map((p) => `${p.kind}:${p.host}:${p.port}`);
  assert.deepEqual(one('\ufeff  remote a.example 443\r\n<ca>\r\nAAAA\r\n</ca>\r\n'), ['openvpn:a.example:443']);
  assert.deepEqual(one('[Interface]\r\nPrivateKey = k\r\n[Peer]\r\n\tEndpoint  =  [2001:db8::1]:51820  \r\n'), ['wireguard:2001:db8::1:51820']);
  assert.deepEqual(one(`ss://${Buffer.from('aes-128-gcm:pw').toString('base64')}@b.example:8388///#x`), ['link:b.example:8388']);
});
