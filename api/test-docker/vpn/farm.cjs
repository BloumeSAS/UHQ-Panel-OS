// Faux « internet » + N serveurs VPN Shadowsocks (un processus sing-box), écoute sur toutes les interfaces.
const fs = require('fs'), http = require('http'), cp = require('child_process');
const N = Number(process.env.N || 120), BASE = 21000;
// Une IP de sortie par serveur (sinon l'anti-doublon n'en garde qu'un) : chacun sort par sa propre adresse de bouclage, reflétée par « ip-api ».
http.createServer((req, res) => res.end(req.url.startsWith('/line') ? `FR\n${req.socket.remoteAddress}\n` : 'ok-from-fake-internet')).listen(80, '127.0.0.1');
const cfg = { log: { level: 'error' }, inbounds: [], outbounds: [], route: { rules: [] } };
for (let i = 0; i < N; i++) {
  cfg.inbounds.push({ type: 'shadowsocks', tag: 's' + i, listen: '0.0.0.0', listen_port: BASE + i, method: 'aes-128-gcm', password: 'pw' + i });
  cfg.outbounds.push({ type: 'direct', tag: 'o' + i, inet4_bind_address: `127.0.${1 + Math.floor(i / 250)}.${1 + (i % 250)}` });
  cfg.route.rules.push({ inbound: ['s' + i], outbound: 'o' + i });
}
// Dossier temporaire au nom imprévisible (jamais un chemin fixe dans /tmp).
const FARM = require('path').join(fs.mkdtempSync(require('path').join(require('os').tmpdir(), 'uhq-farm-')), 'farm.json');
fs.writeFileSync(FARM, JSON.stringify(cfg), { mode: 0o600 });
cp.spawn('sing-box', ['run', '-c', FARM], { stdio: 'inherit' });
console.log('farm prête', N);
