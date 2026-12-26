import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SeenConfigs } from '../src/modules/vpn/seen.ts';
import { EXIT_SERVICES, parseExit, responseComplete, rotationCount } from '../src/modules/vpn/exit-probe.ts';

test('rotation : jamais tant qu’il reste des places libres', () => {
  assert.equal(rotationCount(2539, 50_000, 34), 0); // cas réel : tout était arrêté toutes les 10 minutes
  assert.equal(rotationCount(0, 0, 34), 0);
  assert.equal(rotationCount(100, 100, 34), 34);
  assert.equal(rotationCount(96, 100, 34), 33);
});

test('configurations écartées : oubliées après le délai, bornées, relues après redémarrage', async () => {
  const now = 1_800_000_000_000;
  const s = new SeenConfigs(3);
  s.add('a', 48, now);
  assert.ok(s.has('a', now + 47 * 3600_000));
  assert.ok(!s.has('a', now + 50 * 3600_000));
  assert.ok(!s.has('b', now));
  for (const u of ['b', 'c', 'd']) s.add(u, 48, now);
  assert.equal(s.size, 3);
  assert.ok(!s.has('a', now), 'la plus ancienne est oubliée');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'uhq-seen-')), 'seen.bin');
  await s.save(file, now);
  const again = new SeenConfigs();
  await again.load(file, now);
  assert.ok(['b', 'c', 'd'].every((u) => again.has(u, now)));
  const later = new SeenConfigs();
  await later.load(file, now + 60 * 3600_000);
  assert.equal(later.size, 0);
  await new SeenConfigs().load(file + '.absent');
});

test('IP de sortie : les deux services, et les réponses qui ne prouvent rien', () => {
  const [api, cf] = EXIT_SERVICES;
  const ok = (body: string) => `HTTP/1.1 200 OK\r\nContent-Length: ${body.length}\r\n\r\n${body}`;
  assert.deepEqual(parseExit(api, ok('FR\n1.2.3.4\n')), { country: 'FR', ip: '1.2.3.4' });
  assert.deepEqual(parseExit(cf, ok('fl=1\nh=x\nip=2001:db8::1\nts=1\nloc=DE\n')), { country: 'DE', ip: '2001:db8::1' });
  assert.equal(parseExit(api, 'HTTP/1.1 429 Too Many Requests\r\nX-Ttl: 30\r\n\r\n'), null);
  assert.equal(parseExit(api, ok('<html>\n400 Bad Request')), null);
  assert.equal(parseExit(api, 'FR\n1.2.3.4'), null);
  assert.ok(responseComplete(ok('FR\n1.2.3.4\n')));
  assert.ok(!responseComplete('HTTP/1.1 200 OK\r\nContent-Length: 50\r\n\r\nFR'));
  assert.ok(!responseComplete('HTTP/1.1 200 OK\r\n\r\nFR\n1.2'));
});
