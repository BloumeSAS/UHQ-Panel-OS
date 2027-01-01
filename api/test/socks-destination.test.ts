import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import * as net from 'node:net';
import * as os from 'node:os';

register(
  'data:text/javascript,export async function resolve(s, c, next) { try { return await next(s, c); } catch (e) { if (!s.startsWith(".")) throw e; return next(s + ".ts", c); } }',
);
const { isForbiddenDestination, publicDestination } = await import('../src/modules/vpn/destination.ts');
const { startSocksServer } = await import('../src/modules/vpn/socks-server.ts');

/** Demande une connexion au relais et rend le code de réponse SOCKS5 suivi de ce que la cible a envoyé. */
function through(port: number, host: string, dport: number): Promise<{ code: number; body: string }> {
  return new Promise((resolve, reject) => {
    const s = net.connect(port, '127.0.0.1');
    let step = 0;
    let code = -1;
    let body = '';
    const done = () => { s.destroy(); resolve({ code, body }); };
    s.setTimeout(5000, done);
    s.on('error', reject);
    s.on('close', done);
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d: Buffer) => {
      if (step === 0) {
        step = 1;
        const h = Buffer.from(host);
        s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([dport >> 8, dport & 255])]));
        return;
      }
      if (step === 1) { code = d[1]; step = 2; d = d.subarray(10); }
      body += d.toString();
    });
  });
}

const listen = (server: net.Server) => new Promise<number>((res) => server.listen(0, '127.0.0.1', () => res((server.address() as net.AddressInfo).port)));

test('les destinations internes sont interdites', () => {
  for (const ip of ['127.0.0.1', '127.9.9.9', '0.0.0.0', '10.1.2.3', '172.17.0.2', '192.168.1.1', '169.254.169.254', '224.0.0.1', '255.255.255.255', '::1']) {
    assert.equal(isForbiddenDestination(ip), true, ip);
  }
  for (const list of Object.values(os.networkInterfaces())) for (const i of list ?? []) assert.equal(isForbiddenDestination(i.address), true, i.address);
  for (const ip of ['1.1.1.1', '93.184.216.34', '172.32.0.1']) assert.equal(isForbiddenDestination(ip), false, ip);
});

test('un nom ou une écriture détournée d’une adresse interne est refusé', async () => {
  for (const host of ['localhost', '127.0.0.1', '0.0.0.0', '::1']) assert.equal(await publicDestination(host), null, host);
  assert.equal(await publicDestination('1.1.1.1'), '1.1.1.1');
});

test('le relais refuse un service local et relaie toujours une destination autorisée', async () => {
  const target = net.createServer((s) => s.end('REPONSE'));
  const targetPort = await listen(target);
  const strict = await startSocksServer('127.0.0.1');
  const open = await startSocksServer('127.0.0.1', async () => '127.0.0.1');
  try {
    for (const host of ['127.0.0.1', 'localhost', '0.0.0.0']) {
      assert.deepEqual(await through(strict.port, host, targetPort), { code: 2, body: '' }, host);
    }
    assert.deepEqual(await through(open.port, 'un.site.public', targetPort), { code: 0, body: 'REPONSE' });
  } finally {
    strict.server.close();
    open.server.close();
    target.close();
  }
});
