import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register(
  'data:text/javascript,export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (!s.startsWith(".")) throw e; return next(s + ".ts", c); } }',
);
const { parseVpnText, singBoxConfig } = await import('../src/modules/vpn/configs.ts');
const ID = '11111111-1111-1111-1111-111111111111';
const out = (link: string): any => (singBoxConfig('link', parseVpnText(link)[0].config, 0) as any).outbounds[0];

test('champs vides = absents', () => {
  assert.equal(out(`vless://${ID}@a.example:80?security=&type=ws&path=/x`).tls, undefined);
  assert.equal(out(`vless://${ID}@a.example:443?security=tls&sni=&host=b.example&type=ws`).tls.server_name, 'b.example');
  assert.equal(out('trojan://p@a.example:443?security=').tls.enabled, true);
});

test('liens recopiés d’une page HTML (&amp;) : réglages lus', () => {
  const o = out(`vless://${ID}@a.example:443?type=ws&amp;security=tls&amp;sni=b.example`);
  assert.equal(o.tls.server_name, 'b.example');
  assert.equal(o.transport.type, 'ws');
});

test('certificat : vérifié sauf demande explicite du lien', () => {
  assert.equal(out('trojan://p@a.example:443?sni=b.example').tls.insecure, undefined);
  assert.equal(out('trojan://p@a.example:443?allowInsecure=0').tls.insecure, undefined);
  assert.equal(out('trojan://p@a.example:443?allowInsecure=true').tls.insecure, true);
});

test('transports : TCP déguisé en HTTP accepté, xhttp refusé, TCP simple inchangé', () => {
  assert.deepEqual(out(`vless://${ID}@a.example:80?type=tcp&headerType=http&host=x.example,y.example&path=/`).transport, { type: 'http', path: '/', method: 'GET', host: ['x.example', 'y.example'] });
  assert.throws(() => out(`vless://${ID}@a.example:443?type=xhttp&security=tls`), /xhttp/);
  assert.equal(out(`vless://${ID}@a.example:443?type=tcp&headerType=none&security=tls`).transport, undefined);
});
