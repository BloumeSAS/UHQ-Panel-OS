import { test } from 'node:test';
import assert from 'node:assert/strict';
import { realityParams, safePath, ssCipher, utlsFingerprint, vlessFlow } from '../src/modules/vpn/link-params.ts';

test('méthodes Shadowsocks : alias acceptés, déchets refusés', () => {
  assert.equal(ssCipher('AES-256-GCM', 'x'), 'aes-256-gcm');
  assert.equal(ssCipher('chacha20-poly1305', 'x'), 'chacha20-ietf-poly1305');
  assert.throws(() => ssCipher('ss', 'x'));
  assert.throws(() => ssCipher('\ufffd\ufffd', 'x'));
  assert.throws(() => ssCipher('2022-blake3-aes-256-gcm', 'trop-court'));
  assert.equal(ssCipher('2022-blake3-aes-128-gcm', Buffer.alloc(16).toString('base64')), '2022-blake3-aes-128-gcm');
});

test('empreintes, flux, REALITY et chemins', () => {
  assert.equal(utlsFingerprint('unsafe', false), null);
  assert.equal(utlsFingerprint('hellochrome_120', false), 'chrome');
  assert.equal(utlsFingerprint(null, true), 'chrome');
  assert.equal(utlsFingerprint('Firefox', false), 'firefox');
  assert.equal(vlessFlow('xtls-rprx-vision-udp443'), 'xtls-rprx-vision');
  assert.equal(vlessFlow('none'), '');
  assert.throws(() => vlessFlow('xtls-rprx-direct'));
  assert.deepEqual(realityParams('A'.repeat(43) + '=', 'ab12'), { public_key: 'A'.repeat(43), short_id: 'ab12' });
  assert.throws(() => realityParams('court', ''));
  assert.throws(() => realityParams('A'.repeat(43), 'abc'));
  assert.equal(safePath('/a%F%20b'), '/a%25F%20b');
  assert.equal(safePath(null), '/');
});

test('réglages Xray recopiés dans les listes : alpn, données anticipées, booléens', async () => {
  const { alpnFor, isTrue, wsPath } = await import('../src/modules/vpn/link-params.ts');
  assert.deepEqual(alpnFor('h2,http/1.1', 'ws'), ['http/1.1']);
  assert.deepEqual(alpnFor('h2,http/1.1', 'grpc'), ['h2', 'http/1.1']);
  assert.equal(alpnFor('', 'ws'), null);
  assert.deepEqual(wsPath('/a?ed=2048'), { path: '/a', max_early_data: 2048, early_data_header_name: 'Sec-WebSocket-Protocol' });
  assert.equal(wsPath('/a?x=1&ed=2560').path, '/a?x=1');
  assert.deepEqual(wsPath('/a?x=1'), { path: '/a?x=1' });
  assert.deepEqual(wsPath('/a?ed=abc'), { path: '/a?ed=abc' });
  assert.ok(isTrue('true') && isTrue('1') && isTrue(1) && !isTrue('0') && !isTrue(undefined) && !isTrue('false'));
});
