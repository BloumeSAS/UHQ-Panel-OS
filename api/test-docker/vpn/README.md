# Banc d'essai VPN dans Docker (règle : tout test VPN passe par là)

Image jetable avec sing-box : `docker build -t uhqtest-singbox api/test-docker/vpn`.

1. **Mémoire / démarrage** (vrai `VpnService`, base en mémoire, N faux serveurs Shadowsocks) — après `cd api && npm run build` :
   `docker run --rm --memory=4g --add-host ip-api.com:127.0.0.1 -e NODE_PATH=/app/node_modules -e N=500 -e SHARD=50 -v "<api>/dist:/app/dist:ro" -v "<api>/node_modules:/app/node_modules:ro" -v "<ce dossier>:/t:ro" -w /app uhqtest-singbox node /t/harness.cjs`
   (`SHARD=1` = ancien comportement ; `MAXT`, `ROTATE`, `SOAK`, `KILL=1` pour la rotation et la reprise après arrêt d'un processus).
2. **Panel complet** : `docker build -t uhqtest-panel .`, réseau + `postgres:16-alpine` + `farm.cjs` (faux VPN) + le panel (`SETUP_TOKEN=off`), puis
   `python e2e.py <ip de la ferme> 500` (installation, import, attente des tunnels, création d'un compte proxy) et des `curl -x` via le port proxy.
Nettoyer ensuite : `docker rm -f uhqtest-*`, `docker network rm uhqtest-net`. Ne jamais toucher aux conteneurs `uhq-demo-*`, `uhqrec-*`, `bcrec-*`, `bloumeid-*`.
