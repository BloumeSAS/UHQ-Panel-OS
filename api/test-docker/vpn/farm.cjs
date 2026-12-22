// Faux « internet » + N serveurs VPN Shadowsocks (un processus sing-box), écoute sur toutes les interfaces.
const fs = require('fs'), http = require('http'), cp = require('child_process');
const N = Number(process.env.N || 120), BASE = 21000;
http.createServer((req, res) => res.end(req.url.startsWith('/line') ? 'FR\n203.0.113.9\n' : 'ok-from-fake-internet')).listen(80, '127.0.0.1');
const cfg = { log: { level: 'error' }, inbounds: [], outbounds: [{ type: 'direct', tag: 'direct' }] };
for (let i = 0; i < N; i++) cfg.inbounds.push({ type: 'shadowsocks', tag: 's' + i, listen: '0.0.0.0', listen_port: BASE + i, method: 'aes-128-gcm', password: 'pw' + i });
// Dossier temporaire au nom imprévisible (jamais un chemin fixe dans /tmp).
const FARM = require('path').join(fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'uhq-farm-')), 'farm.json');
fs.writeFileSync(FARM, JSON.stringify(cfg), { mode: 0o600 });
cp.spawn('sing-box', ['run', '-c', FARM], { stdio: 'inherit' });
console.log('farm prête', N);
