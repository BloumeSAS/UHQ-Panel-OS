import { test } from 'node:test';
import assert from 'node:assert/strict';
import { vpnIdentity, vpnUrlOf } from '../src/modules/vpn/identity.ts';

const url = (config: string) => vpnUrlOf({ kind: 'link', host: 'a.example', port: 443, config });
const vmess = (o: Record<string, unknown>) => 'vmess://' + Buffer.from(JSON.stringify(o)).toString('base64');

test('le nom affiché ne crée pas un nouveau VPN', () => {
  assert.equal(url('vless://id@a.example:443?security=tls#FR 12 ms'), url('vless://id@a.example:443?security=tls#FR 15 ms'));
  assert.equal(url('vless://id@a.example:443?security=tls'), url('vless://id@a.example:443?security=tls#x'));
  const base = { add: 'a.example', port: 443, id: 'u', net: 'ws' };
  assert.equal(url(vmess({ ...base, ps: 'un' })), url(vmess({ ps: 'deux', net: 'ws', id: 'u', port: 443, add: 'a.example' })));
});

test('des réglages différents restent des VPN différents', () => {
  assert.notEqual(url('vless://id@a.example:443?sni=un.example#n'), url('vless://id@a.example:443?sni=deux.example#n'));
  assert.notEqual(url('vless://id1@a.example:443#n'), url('vless://id2@a.example:443#n'));
  assert.notEqual(url(vmess({ add: 'a.example', id: 'u', path: '/a' })), url(vmess({ add: 'a.example', id: 'u', path: '/b' })));
});

test('fichiers WireGuard / OpenVPN inchangés, vmess illisible gardé tel quel', () => {
  const conf = '[Interface]\n# commentaire\n[Peer]\n';
  assert.equal(vpnIdentity('wireguard', conf), conf);
  assert.equal(vpnIdentity('link', 'vmess://pas-du-json'), 'vmess://pas-du-json');
});
