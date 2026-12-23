'use strict';
// Scénario « import pendant que le panel travaille » : un stock de liens jamais essayés (serveurs morts) est déjà en file, puis on importe à
// la main des liens vivants ; mesure le délai avant qu'ils soient connectés. VRAI VpnService avec ses propres minuteries, VRAIE base
// (DATABASE_URL, schéma déjà appliqué — sa table des proxies est VIDÉE). Lancé comme harness.cjs (cf. README) ; LIVE, BACKLOG, SHARD.
require('reflect-metadata');
const fs = require('fs'), net = require('net'), http = require('http'), cp = require('child_process'), os = require('os'), path = require('path');
const { PrismaClient } = require('@prisma/client');
const { VpnService } = require('/app/dist/modules/vpn/vpn.service');

const LIVE = Number(process.env.LIVE || 200), BACKLOG = Number(process.env.BACKLOG || 5000), SHARD = process.env.SHARD || '100';
const BASE = 21000, EXTRA = 40; // EXTRA : serveurs du 2e import, fait une fois le plafond de tunnels atteint
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exitAddr = (k) => `127.0.${1 + Math.floor(k / 250)}.${1 + (k % 250)}`;

http.createServer((req, res) => res.end(req.url.startsWith('/line') ? `FR\n${req.socket.remoteAddress}\n` : 'ok')).listen(80, '127.0.0.1');
const farm = { log: { level: 'error' }, inbounds: [], outbounds: [], route: { rules: [] } };
for (let i = 0; i < LIVE + EXTRA; i++) {
  farm.inbounds.push({ type: 'shadowsocks', tag: 's' + i, listen: '127.0.0.1', listen_port: BASE + i, method: 'aes-128-gcm', password: 'pw' + i });
  farm.outbounds.push({ type: 'direct', tag: 'o' + i, inet4_bind_address: exitAddr(i) });
  farm.route.rules.push({ inbound: ['s' + i], outbound: 'o' + i });
}
const FARM = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'uhq-farm-')), 'farm.json');
fs.writeFileSync(FARM, JSON.stringify(farm), { mode: 0o600 });
cp.spawn('sing-box', ['run', '-c', FARM], { stdio: 'ignore' });

const cred = (i) => Buffer.from('aes-128-gcm:pw' + i).toString('base64');
const link = (i, name) => `ss://${cred(i)}@127.0.0.1:${BASE + i}#${name}`;
/** Même serveur écrit autrement : pas une copie exacte, mais la même IP de sortie. */
const sameServer = (i) => `ss://aes-128-gcm:pw${i}@127.0.0.1:${BASE + i}#autre`;

const prisma = new PrismaClient();
const vals = { vpnMaxTunnels: '50000', vpnRotateMinutes: '0', vpnRotatePercent: '34', vpnShardSize: SHARD, vpnSources: '[]', vpnMaxStored: '0' };
const settings = { get: (k) => vals[k] ?? '', getNumber: (k) => Number(vals[k] ?? 0), getBool: () => false, setMany: async () => {} };

function relay(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let stage = 0, buf = Buffer.alloc(0);
    const end = (ok) => { clearTimeout(t); s.destroy(); resolve(ok); };
    const t = setTimeout(() => end(false), 8000);
    s.on('error', () => end(false));
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) { buf = buf.subarray(2); stage = 1; s.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 80])); }
      if (stage === 1 && buf.length >= 10) { if (buf[1] !== 0) return end(false); buf = Buffer.alloc(0); stage = 2; s.write('GET /echo HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'); }
      else if (stage === 2 && /\r\n\r\nok/.test(buf.toString())) end(true);
    });
  });
}

(async () => {
  await prisma.backendProxy.deleteMany({});
  const old = new Date(Date.now() - 86_400_000);
  const rows = Array.from({ length: BACKLOG }, (_, i) => {
    const host = `10.255.${(i >> 8) & 255}.${i & 255}`;
    return { id: 'old' + i, url: 'vpn://link/old/' + i, ip: host, port: 8000, provider: 'VPN', vpnKind: 'link', isWorking: false, protocol: 'ss', lastChecked: old, vpnConfig: `ss://${cred(0)}@${host}:8000#mort` };
  });
  for (let i = 0; i < rows.length; i += 2000) await prisma.backendProxy.createMany({ data: rows.slice(i, i + 2000) });

  const svc = new VpnService(prisma, settings);
  svc.onModuleInit();
  await sleep(45_000); // le panel travaille déjà sur sa file (premier passage à 20 s)

  const text = [
    ...Array.from({ length: LIVE }, (_, i) => link(i, 'a' + i)),
    ...Array.from({ length: 10 }, (_, i) => link(i, 'copie' + i)), // copies exactes (seul le nom change)
    ...Array.from({ length: 5 }, (_, i) => sameServer(i)),
    'vless://pas-un-lien',
  ].join('\n');
  let t0 = Date.now();
  console.log('IMPORT ' + JSON.stringify(await svc.importText(text, { pool: 'x' })));
  const mine = new Map((await prisma.backendProxy.findMany({ where: { port: { gte: BASE, lt: BASE + LIVE } }, select: { id: true, port: true } })).map((x) => [x.id, x.port]));
  let ports = new Set();
  for (;;) {
    ports = new Set(svc.states().filter((s) => s.state === 'up' && mine.has(s.id)).map((s) => mine.get(s.id)));
    if (ports.size >= LIVE || Date.now() - t0 > 600_000) break;
    await sleep(500);
  }
  await sleep(1000);
  console.log('RESULT connectes=' + ports.size + '/' + LIVE + ' en ' + Math.round((Date.now() - t0) / 100) / 10 + ' s ; suivi=' + JSON.stringify(svc.summary(0).lastImport ?? null));

  if (svc.summary(0).lastImport === undefined) process.exit(0); // ancienne version : pas de 2e partie
  // Plafond de tunnels ET de stock atteint : un import doit quand même être gardé et essayé tout de suite.
  const up = svc.states().filter((s) => s.state === 'up').length;
  vals.vpnMaxTunnels = String(up);
  vals.vpnMaxStored = String(await prisma.backendProxy.count());
  t0 = Date.now();
  console.log('IMPORT2 ' + JSON.stringify(await svc.importText(Array.from({ length: EXTRA }, (_, i) => link(LIVE + i, 'b' + i)).join('\n'), { pool: 'x' })));
  while (svc.summary(0).lastImport?.pending && Date.now() - t0 < 600_000) await sleep(500);
  const took = Math.round((Date.now() - t0) / 100) / 10;
  await sleep(3000);
  const extra = await prisma.backendProxy.findMany({ where: { port: { gte: BASE + LIVE, lt: BASE + LIVE + EXTRA } }, select: { isWorking: true } });
  console.log('RESULT2 essayes en ' + took + ' s ; suivi=' + JSON.stringify(svc.summary(0).lastImport) + ' ; gardes=' + extra.length + ' marques_vivants=' + extra.filter((x) => x.isWorking).length + ' ; tunnels actifs=' + svc.states().filter((s) => s.state === 'up').length + ' (max ' + up + ')');
  const live = svc.states().filter((s) => s.state === 'up' && mine.has(s.id)).slice(0, 30);
  let ok = 0;
  for (const s of live) if (await relay(svc.endpointFor(s.id).port)) ok++;
  console.log('RELAIS ' + ok + '/' + live.length);
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
