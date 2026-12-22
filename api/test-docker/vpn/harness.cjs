'use strict';
// Banc d'essai VPN : N faux serveurs Shadowsocks locaux (un seul processus sing-box), N lignes de pool, le VRAI VpnService.
require('reflect-metadata');
const fs = require('fs'), net = require('net'), http = require('http'), cp = require('child_process');
const N = Number(process.env.N || 250), SHARD = String(process.env.SHARD || '1'), TIMEOUT = Number(process.env.TIMEOUT || 600);
const BASE = 21000;
const DEAD = Number(process.env.DEAD || 0); // part de VPN morts (serveur muet), ex. 0.9
const { VpnService } = require('/app/dist/modules/vpn/vpn.service');

// --- faux "internet" : serveur HTTP qui joue ip-api.com (port 80, via /etc/hosts) et une cible /echo
// EXITS = nombre d'IP de sortie distinctes (défaut : une par serveur). La réponse reflète l'adresse source réelle du faux serveur.
const EXITS = Math.min(N, Number(process.env.EXITS || N));
const exitAddr = (k) => `127.0.${1 + Math.floor(k / 250)}.${1 + (k % 250)}`;
http.createServer((req, res) => { res.end(req.url.startsWith('/line') ? `FR\n${req.socket.remoteAddress}\n` : 'ok'); }).listen(80, '127.0.0.1');

// --- faux serveurs VPN : un processus sing-box, N entrées shadowsocks
const farm = { log: { level: 'error' }, inbounds: [], outbounds: [], route: { rules: [] } };
for (let k = 0; k < EXITS; k++) farm.outbounds.push({ type: 'direct', tag: 'o' + k, inet4_bind_address: exitAddr(k) });
for (let k = 0; k < EXITS; k++) farm.route.rules.push({ inbound: Array.from({ length: N }, (_, i) => i).filter((i) => i % EXITS === k).map((i) => 's' + i), outbound: 'o' + k });
for (let i = 0; i < N; i++) farm.inbounds.push({ type: 'shadowsocks', tag: 's' + i, listen: '127.0.0.1', listen_port: BASE + i, method: 'aes-128-gcm', password: 'pw' + i });
// Dossier temporaire au nom imprévisible (jamais un chemin fixe dans /tmp).
const FARM = require('path').join(fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'uhq-farm-')), 'farm.json');
fs.writeFileSync(FARM, JSON.stringify(farm), { mode: 0o600 });
const farmProc = cp.spawn('sing-box', ['run', '-c', FARM], { stdio: 'ignore' });

const rows = [];
for (let i = 0; i < N; i++) {
  const cred = Buffer.from('aes-128-gcm:pw' + i).toString('base64');
  rows.push({ id: 'id' + String(i).padStart(4, '0'), vpnKind: 'link', country: 'FR', isWorking: false, failCount: 0, successCount: 0, lastChecked: null, archived: false, isBlacklisted: false, protocol: 'ss', vpnConfig: `ss://${cred}@127.0.0.1:${BASE + i}#t${i}` });
}
if (DEAD > 0) for (let i = 0; i < N; i++) if ((i % 100) < DEAD * 100) { const r = rows[i]; const c = Buffer.from('aes-128-gcm:pw' + i).toString('base64'); r.vpnConfig = `ss://${c}@10.255.255.1:${BASE + i}#dead`; }
const prisma = { backendProxy: {
  deleteMany: async () => ({ count: 0 }), updateMany: async () => ({ count: 0 }), delete: async () => ({}), createMany: async () => ({ count: 0 }),
  findMany: async (a) => { const w = (a && a.where) || {}; if (w.id && w.id.in) return rows.filter((r) => w.id.in.includes(r.id)); if (w.protocol) return []; return rows; },
  update: async ({ where, data }) => { const r = rows.find((x) => x.id === where.id); if (r) { if (typeof data.isWorking === 'boolean') r.isWorking = data.isWorking; if (data.failCount && typeof data.failCount === 'object') r.failCount++; if (data.failCount === 0) r.failCount = 0; r.lastChecked = new Date(); } return r; },
} };
const vals = { vpnMaxTunnels: String(process.env.MAXT || N), vpnRotateMinutes: String(process.env.ROTATE || '0'), vpnRotatePercent: '34', vpnShardSize: SHARD, vpnSources: '[]' };
const settings = { get: (k) => vals[k] ?? '', getNumber: (k) => Number(vals[k] ?? 0), getBool: () => false, setMany: async () => {} };

const rss = (name) => { let kb = 0, n = 0; for (const p of fs.readdirSync('/proc')) { if (!/^\d+$/.test(p)) continue; try { const c = fs.readFileSync(`/proc/${p}/comm`, 'utf8').trim(); if (c !== name) continue; const m = /VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8')); if (m) { kb += +m[1]; n++; } } catch {} } return { mb: Math.round(kb / 1024), n }; };
const pidRss = (pid) => { try { return Math.round(+/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))[1] / 1024); } catch { return 0; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function socksFetch(port, host, dport, path) {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: '127.0.0.1', port }); let st = 0, buf = Buffer.alloc(0); const t = setTimeout(() => { s.destroy(); reject(new Error('timeout')); }, 8000);
    s.on('error', reject); s.on('connect', () => s.write(Buffer.from([5, 1, 0])));
    s.on('data', (d) => { buf = Buffer.concat([buf, d]);
      if (st === 0 && buf.length >= 2) { buf = buf.subarray(2); st = 1; const h = Buffer.from(host); s.write(Buffer.concat([Buffer.from([5, 1, 0, 3, h.length]), h, Buffer.from([dport >> 8, dport & 255])])); }
      if (st === 1 && buf.length >= 10) { if (buf[1] !== 0) { clearTimeout(t); s.destroy(); return reject(new Error('connect ' + buf[1])); } buf = Buffer.alloc(0); st = 2; s.write(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`); }
      else if (st === 2 && /\r\n\r\n[\s\S]+/.test(buf.toString())) { clearTimeout(t); s.destroy(); resolve(buf.toString().split('\r\n\r\n')[1]); } });
  });
}

(async () => {
  await sleep(1500);
  fs.mkdirSync('/tmp/vpn', { recursive: true });
  const svc = new VpnService(prisma, settings);
  const farmMb = rss('sing-box').mb;
  const t0 = Date.now(); let lastLog = 0;
  for (;;) {
    await svc.tick();
    const st = svc.states(); const up = st.filter((x) => x.state === 'up').length;
    if (Date.now() - lastLog > 10000) { lastLog = Date.now(); console.log(`t=${Math.round((Date.now() - t0) / 1000)}s up=${up}/${N} starting=${st.filter((x) => x.state === 'starting').length} error=${st.filter((x) => x.state === 'error').length} sing-box RSS(total incl. farm)=${rss('sing-box').mb}MB procs=${rss('sing-box').n}`); }
    if (up >= Math.min(EXITS, Math.round(N * (1 - DEAD))) || (Date.now() - t0) / 1000 > TIMEOUT) break;
    await sleep(500);
  }
  if (process.env.SOAK) {
    const soak = Number(process.env.SOAK);
    let hit = false;
    for (let el = 0; el < soak; el += 15) {
      for (let k = 0; k < 15; k++) { await svc.tick(); await sleep(1000); }
      const st2 = svc.states(); const r = rss('sing-box');
      console.log('soak t=' + (el + 15) + 's up=' + st2.filter((x) => x.state === 'up').length + ' notUp=' + st2.filter((x) => x.state !== 'up').length + ' vpnProcs=' + (r.n - 1) + ' vpnRSS=' + (r.mb - pidRss(farmProc.pid)) + 'MB');
      if (process.env.KILL && !hit && el >= 30) {
        hit = true;
        const pids = fs.readdirSync('/proc').filter((q) => /^\d+$/.test(q) && q !== String(farmProc.pid)).filter((q) => { try { return fs.readFileSync('/proc/' + q + '/comm', 'utf8').trim() === 'sing-box'; } catch (e) { return false; } });
        process.kill(+pids[0], 'SIGKILL'); console.log('>>> processus partage tue, pid ' + pids[0]);
      }
    }
  }
  await sleep(3000);
  if (process.env.DEBUG) console.log('ERRORS', JSON.stringify([...new Set(svc.states().map((x) => x.error))].slice(0, 5)));
  const st = svc.states(); const up = st.filter((x) => x.state === 'up');
  const all = rss('sing-box');
  // test fonctionnel : un « compte proxy » passe par 30 tunnels tirés au hasard et atteint le faux internet à travers eux
  let ok = 0, fail = 0; const pick = up.sort(() => Math.random() - 0.5).slice(0, 30);
  for (const t of pick) { const ep = svc.endpointFor(t.id); try { const b = await socksFetch(ep.port, '127.0.0.1', 80, '/echo'); if (/ok/.test(b)) ok++; else fail++; } catch (e) { fail++; } }
  const farmNow = pidRss(farmProc.pid);
  console.log('RESULT ' + JSON.stringify({ mode: SHARD === '1' ? 'un processus par tunnel (ancien)' : 'processus partages (' + SHARD + '/processus)', tunnels: N, up: up.length,
    exitIps: new Set(up.map((x) => x.exitIp)).size, duplicates: svc.summary(0).counts.duplicates, vpnProcs: all.n - 1, vpnProcsRSS_MB: all.mb - farmNow, faux_serveurs_RSS_MB: farmNow, nodeRSS_MB: Math.round(process.memoryUsage().rss / 1048576), relayOk: ok, relayFail: fail }));
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
