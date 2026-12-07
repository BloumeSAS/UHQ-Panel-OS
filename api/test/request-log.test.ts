import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RequestLog, customerView, safeHost } from '../src/modules/proxy-engine/request-log.ts';

const base = { username: 'alice', host: 'example.com', method: 'GET', port: 990, durationMs: 12, bytesIn: 10, bytesOut: 20, upstreamId: 'up-secret', pool: 'Interne', clientIp: '1.2.3.4' };

test('hôte nettoyé : ni schéma, ni chemin, ni identifiants', () => {
  assert.equal(safeHost('https://user:pw@Example.com:8080/a/b?token=x#f'), 'example.com');
  assert.equal(safeHost('example.com:443'), 'example.com');
  assert.equal(safeHost('http://a.b/c?secret=1'), 'a.b');
});

test('la vue client ne contient AUCUN champ interne', () => {
  const log = new RequestLog();
  log.record({ ...base, host: 'https://example.com/private?token=abc' });
  const v = log.forUser('alice')[0];
  assert.deepEqual(Object.keys(v).sort(), ['bytesIn', 'bytesOut', 'durationMs', 'host', 'method', 'ts']);
  const json = JSON.stringify(log.forUser('alice'));
  for (const secret of ['up-secret', 'Interne', '1.2.3.4', 'token', 'private', 'alice']) assert.equal(json.includes(secret), false, secret);
  assert.equal(Object.keys(customerView({ ...base, ts: 1 })).includes('upstreamId'), false);
});

test('la vue admin contient l\'amont et la catégorie', () => {
  const log = new RequestLog();
  log.record(base);
  const a = log.recent()[0];
  assert.equal(a.upstreamId, 'up-secret');
  assert.equal(a.pool, 'Interne');
});

test('un client ne voit que ses propres requêtes et le journal est borné', () => {
  const log = new RequestLog();
  log.record({ ...base, username: 'bob' });
  for (let i = 0; i < 700; i++) log.record(base);
  assert.equal(log.forUser('bob').length, 1);
  assert.equal(log.forUser('alice', 1000).length, 100);
  assert.equal(log.recent(1000).length, 500);
  assert.equal(log.forUser('inconnu').length, 0);
});
