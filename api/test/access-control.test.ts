import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maskProxyUrl, redactText } from '../src/common/utils/redact.ts';
import { forwardedHeaders } from '../src/modules/addons/forwarded-headers.ts';

test('URL d’un proxy fournisseur : identifiants masqués, quel que soit le mot de passe', () => {
  assert.equal(maskProxyUrl('http://client:S3cr3t@1.2.3.4:8000'), 'http://***@1.2.3.4:8000');
  assert.equal(maskProxyUrl('socks5://user:pa@ss:/ word@host.example:1080'), 'socks5://***@host.example:1080');
  assert.equal(maskProxyUrl('client:S3cr3t@1.2.3.4:8000'), '***@1.2.3.4:8000');
  assert.equal(maskProxyUrl('http://1.2.3.4:8000'), 'http://1.2.3.4:8000');
});

test('journaux et adresses de sources : secrets retirés, le reste intact', () => {
  assert.equal(redactText('via http://u:p@1.2.3.4:80 — KO'), 'via http://***@1.2.3.4:80 — KO');
  assert.equal(redactText('https://fournisseur.example/list?api_key=abc123&country=fr'), 'https://fournisseur.example/list?api_key=***&country=fr');
  assert.equal(redactText('Proxy 1.2.3.4:80 en échec (timeout)'), 'Proxy 1.2.3.4:80 en échec (timeout)');
  assert.equal(redactText('https://example.org/chemin@etc'), 'https://example.org/chemin@etc');
});

test('un texte hostile et long ne bloque pas le masquage', () => {
  const started = Date.now();
  redactText('a://'.repeat(20_000) + '=');
  redactText('x'.repeat(100_000) + '://' + 'y'.repeat(100_000));
  assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
});

test('l’adresse transmise à un addon est celle établie par le panel', () => {
  const out = forwardedHeaders({ 'x-forwarded-for': '198.51.100.7, 203.0.113.9', 'x-real-ip': '198.51.100.7', 'cf-connecting-ip': '198.51.100.7', authorization: 'Bearer x' }, '203.0.113.9');
  assert.deepEqual(out, { 'x-forwarded-for': '203.0.113.9', authorization: 'Bearer x' });
});
