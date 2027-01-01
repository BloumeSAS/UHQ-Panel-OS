import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { jsonBody } from '../src/common/utils/body-limit.ts';

const USER_KEY = 'uhq_abcdefgh-cle-de-test';

test('gros corps : seulement sur un import identifié', async () => {
  const app = express();
  app.use(
    jsonBody({
      sessionRole: (t) => (t === 'jeton-admin' ? 'ADMIN' : t === 'jeton-client' ? 'USER' : null),
      masterKey: () => 'cle-maitre',
      apiKeyValid: async (key) => key === USER_KEY,
    }),
  );
  app.use((req, res) => res.json({ length: String((req.body as { text?: string }).text ?? '').length }));
  app.use((err: { status?: number }, _req: unknown, res: express.Response, _next: unknown) => res.status(err.status ?? 500).end());
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (path: string, size: number, headers: Record<string, string> = {}) =>
    (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ text: 'a'.repeat(size) }) })).status;
  const big = 3 * 1024 * 1024;
  const importPath = '/api/panel/monitoring/proxies/import';
  try {
    assert.equal(await send('/api/panel/auth/login', 1000), 200);
    assert.equal(await send('/api/panel/auth/login', big), 413);
    assert.equal(await send(importPath, big), 413);
    assert.equal(await send(importPath, big, { authorization: 'Bearer faux' }), 413);
    assert.equal(await send(importPath, big, { authorization: 'Bearer jeton-client' }), 413);
    assert.equal(await send(importPath, big, { 'x-api-key': 'uhq_abcdefgh-mauvaise' }), 413);
    assert.equal(await send(importPath, big, { authorization: 'Bearer jeton-admin' }), 200);
    assert.equal(await send('/api/v1/nodes/sync', big, { 'x-api-key': 'cle-maitre' }), 200);
    assert.equal(await send('/api/panel/subusers/abc', big, { authorization: 'Bearer jeton-admin' }), 200);
    assert.equal(await send('/api/v1/sub-user/update', big, { 'x-api-key': 'cle-maitre' }), 200);
    assert.equal(await send('/api/v2/pool/proxies', big, { authorization: `Bearer ${USER_KEY}` }), 200);
    assert.equal(await send('/api/panel/vpn/import', big, { authorization: `Basic ${Buffer.from('x:cle-maitre').toString('base64')}` }), 200);
    assert.equal(await send('/api/panel/auth/login', big, { authorization: 'Bearer jeton-admin' }), 413);
  } finally {
    server.close();
  }
});
