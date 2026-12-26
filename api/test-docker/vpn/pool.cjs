'use strict';
// Scénario « le nombre de tunnels plafonne » : une source publie COPIES configurations par IP de sortie (+ des serveurs morts), le stock est
// limité (CAP) et la rotation active avec un maximum très supérieur au nombre d'actifs. Mesure combien d'IP de sortie sont servies EN MÊME TEMPS.
// VRAI VpnService, VRAIE base (sa table des proxies est VIDÉE). Lancer avec --add-host ip-api.com:127.0.0.1 --add-host www.cloudflare.com:127.0.0.1.
require('reflect-metadata');
const fs = require('fs'), net = require('net'), http = require('http'), cp = require('child_process'), os = require('os'), path = require('path');
const { PrismaClient } = require('@prisma/client');
const { VpnService } = require('/app/dist/modules/vpn/vpn.service');
const EXITS = Number(process.env.EXITS || 150), COPIES = Number(process.env.COPIES || 10), DEAD = 60, CAP = Number(process.env.CAP || 260), SECS = Number(process.env.SECS || 65);
const BASE = 21000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const exitAddr = (k) => `127.0.${1 + Math.floor(k / 250)}.${1 + (k % 250)}`;
const limited = new Set(Array.from({ length: Math.floor(EXITS / 10) }, (_, k) => exitAddr(k * 10))); // IP dont le quota ip-api est épuisé
http.createServer((req, res) => {
  const ip = req.socket.remoteAddress;
  if (req.url.startsWith('/line')) return limited.has(ip) ? res.writeHead(429).end() : res.end(`FR\n${ip}\n`);
  if (req.url === '/cdn-cgi/trace') return res.end(`fl=1\nip=${ip}\nloc=FR\n`);
  res.end('ok');
}).listen(80, '127.0.0.1');
const farm = { log: { level: 'error' }, inbounds: [], outbounds: [], route: { rules: [] } };
const links = [];
for (let k = 0; k < EXITS; k++) {
  const tags = [];
  for (let c = 0; c < COPIES; c++) {
    const i = k * COPIES + c;
    farm.inbounds.push({ type: 'shadowsocks', tag: 's' + i, listen: '127.0.0.1', listen_port: BASE + i, method: 'aes-128-gcm', password: 'pw' + i });
    tags.push('s' + i);
    links.push(`ss://${Buffer.from('aes-128-gcm:pw' + i).toString('base64')}@127.0.0.1:${BASE + i}#n${i}`);
  }
  farm.outbounds.push({ type: 'direct', tag: 'o' + k, inet4_bind_address: exitAddr(k) });
  farm.route.rules.push({ inbound: tags, outbound: 'o' + k });
}
for (let i = 0; i < DEAD; i++) links.push(`ss://${Buffer.from('aes-128-gcm:x').toString('base64')}@127.0.0.1:${40 + i}#mort`);
const FARM = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'uhq-farm-')), 'farm.json');
fs.writeFileSync(FARM, JSON.stringify(farm), { mode: 0o600 });
cp.spawn('sing-box', ['run', '-c', FARM], { stdio: 'ignore' });
global.fetch = async () => new Response(links.join('\n')); // la « liste publique »

const vals = {
  vpnMaxTunnels: '50000', vpnRotateMinutes: '0.3', vpnRotatePercent: '34', vpnShardSize: '50', vpnMaxStored: String(CAP),
  vpnSources: JSON.stringify([{ id: 'banc', provider: 'url', url: 'https://1.1.1.1/liste', max: 0, countries: [], perCountry: 0, pool: 'x', enabled: true }]),
};
const settings = { get: (k) => vals[k] ?? '', getNumber: (k) => Number(vals[k] ?? 0), getBool: () => false, setMany: async () => {} };
function relay(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let stage = 0, buf = Buffer.alloc(0);
    const t = setTimeout(() => end(false), 8000);
    const end = (ok) => { clearTimeout(t); s.destroy(); resolve(ok); };
    s.on('error', () => end(false));
    s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2) { buf = buf.subarray(2); stage = 1; s.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 80])); }
      if (stage === 1 && buf.length >= 10) { if (buf[1] !== 0) return end(false); buf = Buffer.alloc(0); stage = 2; s.write('GET /echo HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'); }
      else if (stage === 2 && /\r\n\r\n[\s\S]*ok/.test(buf.toString())) end(true);
    });
  });
}
(async () => {
  const prisma = new PrismaClient();
  await prisma.backendProxy.deleteMany({});
  // BACKLOG : serveurs muets jamais essayés, en attente dans le stock (à utiliser avec CAP=0) — c'est ce qui déclenchait la rotation de TOUS les tunnels.
  const backlog = Array.from({ length: Number(process.env.BACKLOG || 0) }, (_, i) => {
    const ip = `10.255.${i >> 8}.${i & 255}`;
    return { url: 'vpn://link/muet/' + i, ip, port: 8000, provider: 'VPN', vpnKind: 'link', isWorking: false, protocol: 'ss', lastChecked: new Date(Date.now() - 86_400_000), vpnConfig: `ss://${Buffer.from('aes-128-gcm:x').toString('base64')}@${ip}:8000#m` };
  });
  for (let i = 0; i < backlog.length; i += 2000) await prisma.backendProxy.createMany({ data: backlog.slice(i, i + 2000) });
  await sleep(1500);
  fs.mkdirSync(path.join(process.env.DATA_DIR || '/tmp', 'vpn'), { recursive: true });
  const svc = new VpnService(prisma, settings);
  svc.stockReady = true;
  const t0 = Date.now(), seen = [];
  let sync = Date.now() + 5000, auto = null; // les 5 premières secondes : la version récente doit aller chercher la source seule
  while (Date.now() - t0 < SECS * 1000) {
    if (Date.now() >= sync) {
      auto ??= await prisma.backendProxy.count();
      sync = Date.now() + 6000;
      await svc.maintainStock();
      await svc.syncSources();
    }
    await svc.tick();
    seen.push(svc.summary(0).counts.exitIps);
    await sleep(1000);
  }
  const ups = svc.states().filter((s) => s.state === 'up');
  let ok = 0;
  const pick = ups.slice(0, 40);
  for (const s of pick) { const ep = svc.endpointFor(s.id); if (ep && (await relay(ep.port))) ok++; }
  const second = seen.slice(Math.floor(seen.length / 2));
  console.log('RESULT ' + JSON.stringify({ ipDisponibles: EXITS, ipServiesFin: new Set(ups.map((x) => x.exitIp)).size, max: Math.max(...seen), minSecondeMoitie: Math.min(...second), moyenneSecondeMoitie: Math.round(second.reduce((a, b) => a + b, 0) / second.length),
    enSecours: svc.summary(0).counts.duplicates, stock: await prisma.backendProxy.count(), sourceLueSeule: auto > 0, relais: ok + '/' + pick.length }));
  console.log('COURBE ' + seen.filter((_, i) => i % 5 === 0).join(' '));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
