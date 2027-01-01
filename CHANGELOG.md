# Changelog

All notable changes to UHQ Panel OS. 🇬🇧 English · [🇫🇷 Français](CHANGELOG.fr.md) · [GitHub Releases](https://github.com/BloumeSAS/UHQ-Panel-OS/releases) · [Online changelog](https://uhq-panel-os-docs.bloume.fr/en/changelog)

## v2.37.x

### v2.37.2 — Security hardening
- **Security**: hardening of the VPN module, addon proxy, request size limits and logs; dependencies up to date in the panel and the 11 addons.
- **Support role**: supplier credentials hidden, pool export reserved to administrators.
- OpenVPN tunnels only give access to public Internet addresses.
- A request to an unreachable destination no longer marks a VPN as dead.
- [UHQ Panel OS v2.37.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.37.2)

### v2.37.1 — Dependency upkeep
- `cron` and `express` declared as direct API dependencies.
- Minor and patch dependency updates.
- [UHQ Panel OS v2.37.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.37.1)

### v2.37.0 — VPN URL import fixed, faster panel, bilingual release notes
- **VPN**: URL / subscription import takes the whole list by default (before: 20 random VPNs); adding the same address again updates the source; result of the last read shown per source. Older sources keep their limit: set "Max" to 0.
- **Speed and SEO**: main panel file about 7 times lighter, "Site description" setting, `robots.txt` and sitemap.
- **UHQ.Monster Reseller 1.4.1**: v3 API (v2 is closed), exact price before paying.
- **Release notes** in English and French.
- Stricter reading of IP addresses (contributed by @luxiaoyu070).
- [UHQ Panel OS v2.37.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.37.0)

## v2.36.x

### v2.36.0 — VPN: no more tunnel ceiling, duplicates removed, full Spanish
- **VPN**: rotation no longer stops tunnels while there are free slots; duplicate exit IPs are removed from the stock; WebSocket and HTTP links from public lists are read more reliably.
- **VPN**: dead or duplicate VPNs no longer come straight back from the sources, which are read again automatically once everything has been tried.
- **Spanish**: guided tour, help and diagnostics translated.
- [UHQ Panel OS v2.36.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.36.0)

## v2.35.x

### v2.35.0 — The panel in Spanish
- The panel is available in Spanish (contributed by @Kartikey22196); some sections are still in English.
- A missing translation now falls back to English instead of French.
- Global search and pool search are translated.
- [UHQ Panel OS v2.35.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.35.0)

## v2.34.x

### v2.34.0 — Choice of proxy country service
- New "Proxy country service" setting: ip-api.com (default) or InternetData, with automatic fallback to ip-api.com (contributed by @UmanShahzad).
- Old unused translation files removed (contributed by @Kartikey22196).
- Anti-VPN: database download size capped and address lists checked before being saved.
- [UHQ Panel OS v2.34.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.34.0)

## v2.33.x

### v2.33.3 — Security: changing a password signs out other devices
- **Security**: changing or resetting a password now closes the other sessions; live logs and the live dashboard check the current session and role. API keys are not revoked: delete them if an account was compromised. Thanks to SWAN-HTET-NAING for the report.
- [UHQ Panel OS v2.33.3](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.33.3)

### v2.33.2 — Security: API keys follow their owner's permissions
- **Security (update recommended)**: a USER account could give its API key an administrator-only permission (`read:pool`) and read the pool list; keys of a disabled or expired account were still accepted. Fixed, including for existing keys. Thanks to Ugur Celik (ucsurf) for the report.
- [UHQ Panel OS v2.33.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.33.2)

### v2.33.1 — Security: a crafted VPN text can no longer freeze the panel
- **Security**: a malformed or crafted VPN configuration (import or public list) could freeze the panel and the proxy engine; it is now read in a few milliseconds. Update recommended.
- [UHQ Panel OS v2.33.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.33.1)

### v2.33.0 — VPN: imports tested immediately, several files at once
- **Imported VPNs are tested immediately**: an import made from the panel goes ahead of the waiting stock, and the dialog follows its progress (tested, working, IP already in use, not answering).
- **Duplicates shown on import**: number of copies ignored and configurations refused.
- **Several files at once**: every `.ovpn`, `.conf` or `.txt` file is imported (previously a single OpenVPN / WireGuard file); unrecognised files are named.
- An imported VPN is no longer removed by the stock limit before it has been tried.
- [UHQ Panel OS v2.33.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.33.0)

## v2.32.x

### v2.32.0 — VPN: a fast panel with a very large stock (50,000 kept at most)
- **⚠ VPNs are permanently deleted by this update**: 50,000 kept at most, exact copies and surplus removed, then dead VPN links removed after 3 failures. Make a backup first; to keep more, set `VPN_MAX_STORED` (`0` = no limit) before updating.
- New setting: Settings → Scraper & checker → VPN → "Maximum stored VPNs".
- Much faster panel with a large VPN stock (pool list, memory, freezes gone in our measurements).
- Fewer logs and notifications for dead proxies.
- VPN links refused by sing-box are fixed or skipped.
- [UHQ Panel OS v2.32.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.32.0)

## v2.31.x

### v2.31.0 — Dead proxy purge, status per category, BloumeID security
- Proxy accounts: usernames and passwords are blurred and revealed on hover; country filter limited to 3 flags, then "+N".
- Automatic purge of dead proxies (Settings → Scraper & checker), off by default: permanently dead ones or all failing ones.
- Status add-on 1.2.0: status per proxy category (drop-down) and new detections (categories, VPN, checker, slowness, instability).
- **Security add-on 2.0.0 (breaking change)**: BloumeID only, URL and keys required; protection is off until it is configured.
- [UHQ Panel OS v2.31.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.31.0)

## v2.30.x

### v2.30.3 — Security: domain blocking and Stripe payments
- Security: domain-blocking bypasses fixed; a single request per connection over plain HTTP.
- Orders add-on 1.7.1: delayed Stripe payments are delivered only once received.
- [UHQ Panel OS v2.30.3](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.30.3)

### v2.30.2 — VPN: up to 50,000 tunnels, 500 per process
- VPN: up to 50,000 tunnels and 500 per process, fewer port collisions.
- [UHQ Panel OS v2.30.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.30.2)

### v2.30.1 — VPN: one tunnel per exit IP
- VPN: a single active tunnel per exit IP; duplicates are set aside and replaced automatically.
- [UHQ Panel OS v2.30.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.30.1)

### v2.30.0 — API v2, redesigned pool, faster VPNs, more reliable backups
- API v2 (`/api/v2`) with an OpenAPI specification; v1 is unchanged.
- Proxy pool: My proxies / Scraper / VPN sections and category filter.
- VPN: faster start, stable memory, rotation by exit IP, lighter dialog.
- Anti-VPN "Local database": no MaxMind account needed any more.
- Backups, logs and outgoing ports fixed; security fix for scoped API keys.
- [UHQ Panel OS v2.30.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.30.0)

## v2.29.x

### v2.29.0 — Ultra-light VPN, free anti-VPN, more reliable backups
- VPN: V2Ray / WireGuard tunnels grouped into shared processes (500 VPNs ≈ 0.6 GB instead of ~26 GB), VPN import from GitHub links or .txt files.
- Anti-VPN: free "Local database" option (CIDR radix tree + MaxMind GeoLite2, automatic updates), blocking by category (VPN / proxy / Tor / data centre), quotas per service.
- Automatic backups: missed backups are caught up and the status is displayed.
- [UHQ Panel OS v2.29.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.29.0)

## v2.28.x

### v2.28.0 — IP2Location.io for anti-VPN
- Anti-VPN: IP2Location.io as an option (API key optional). The Free and Starter plans only report open proxies, not VPNs or Tor.
- Docker: sing-box build stage on Alpine 3.25.
- Contributed by @kim-ip2location.
- [UHQ Panel OS v2.28.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.28.0)

## v2.27.x

### v2.27.0 — Choice of VPN detection service
- Anti-VPN: choose the detection service (proxycheck.io by default, or VPNDetection), each with its own API key.
- Changing the service clears the check cache.
- Contributed by @UmanShahzad.
- [UHQ Panel OS v2.27.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.27.0)

## v2.26.x

### v2.26.1 — Engine performance and IPv6 nodes
- Engine: faster upstream selection on large pools.
- IPv6 nodes: much lighter synchronisation of the lines (index + targeted updates).
- [UHQ Panel OS v2.26.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.26.1)

### v2.26.0 — Outgoing webhook, OpenAPI, SDK, success rate per site
- Signed outgoing webhook (`quota.exceeded`, `system.alert`).
- OpenAPI specification of the public `/api/v1` API and Python/Node SDKs.
- Success rate per target site and per category (Analytics).
- [UHQ Panel OS v2.26.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.26.0)

## v2.25.x

### v2.25.0 — Username options, retry rules, request log
- Optional settings inside the username (`-country-`, `-session-`, `-ttl-`) and a `generate-username` endpoint.
- Retry rules per category or account (Settings → Scraper).
- Log of served requests and "Test my connection" for customers.
- More complete JSON backup (categories, IPs, profiles, invitations, API keys, rules).
- [UHQ Panel OS v2.25.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.25.0)

## v2.24.x

### v2.24.2 — minimatch 11.0.10
- `minimatch` development dependency updated (security alert).
- [UHQ Panel OS v2.24.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.24.2)

### v2.24.1 — Docker image: Alpine 3.22 base (postgresql16)
- Docker image: base pinned to `node:22-alpine3.22` (PostgreSQL 16 is required to restore backups); dependencies updated.
- [UHQ Panel OS v2.24.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.24.1)

### v2.24.0 — Node 22, tar 8 and ws fixed
- Node 22 runtime; tar 8.1 (backup restore) and ws 8.23.1: 0 known vulnerabilities.
- [UHQ Panel OS v2.24.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.24.0)

## v2.23.x

### v2.23.0 — Nodes 1.9.0: installation options and commands
- Nodes add-on 1.9.0: installation options as switches, management commands on the node, clean shutdown.
- [UHQ Panel OS v2.23.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.23.0)

## v2.22.x

### v2.22.2 — Nodes: no more frozen server
- Nodes add-on 1.8.3: a server no longer freezes with thousands of IPv6 addresses (systemd-resolved).
- [UHQ Panel OS v2.22.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.22.2)

### v2.22.1 — Nodes: no more false "offline"
- Nodes add-on 1.8.2: no more false "offline" while the network is being prepared.
- [UHQ Panel OS v2.22.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.22.1)

### v2.22.0 — Pool: file and folder import
- Pool: import files or folders of proxies (automatic parsing, duplicates removed, tested after import).
- [UHQ Panel OS v2.22.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.22.0)

## v2.21.x

### v2.21.1 — Nodes: end of the IPv6 loop
- Nodes add-on 1.8.1: end of the IPv6 /48 ↔ /64 loop (addresses added in batches).
- [UHQ Panel OS v2.21.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.21.1)

### v2.21.0 — Nodes 1.8.0: advanced settings
- Nodes add-on 1.8.0: advanced settings per node, default settings, installation script options.
- [UHQ Panel OS v2.21.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.21.0)

## v2.20.x

### v2.20.0 — Nodes 1.7.0: reliable IPv6 and unattended installation
- Nodes add-on 1.7.0: reliable IPv6 (/64 first, automatic retry), unattended installation, duplicate rotating lines removed.
- [UHQ Panel OS v2.20.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.20.0)

## v2.19.x

### v2.19.2 — Nodes: strict IPv6 when IPv4 is excluded
- Nodes add-on 1.6.2: strict IPv6 when IPv4 is excluded (no more IPv4 fallback).
- [UHQ Panel OS v2.19.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.19.2)

### v2.19.1 — Nodes: clearer "Exclude IPv4" option
- Nodes add-on 1.6.1: clearer "Exclude IPv4" option (on = IPv6 only in the pool).
- [UHQ Panel OS v2.19.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.19.1)

### v2.19.0 — Rotation across the whole category, no hidden limit, security
- Engine: rotation across the whole category (no longer just the 2 fastest proxies), a single provider connection per client connection.
- No more hidden connection limit: only the account's thread limit applies (empty or 0 = unlimited).
- Security: dependencies fixed (0 vulnerabilities), CodeQL on every repository, hardened /docs page.
- Official add-ons: NestJS 11 and fixed dependencies (Wallet 1.5.0, Orders 1.7.0, Analytics 1.2.0, Reseller 1.3.0, Promo Codes 1.1.0, Vitrine 1.3.0, Tickets 1.1.0, Referral 1.1.0, Status 1.1.0, Security 1.1.0, Nodes 1.6.0).
- [UHQ Panel OS v2.19.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.19.0)

## v2.18.x

### v2.18.0 — Nodes 1.5.0, 2,000 OpenVPN tunnels, IPv6 test
- Nodes add-on 1.5.0: IP rotation on each connection, up to 50,000 IPv6 addresses, "IPv4 lines" option, shared category, update badge, faster agent.
- VPN: up to 2,000 simultaneous OpenVPN tunnels (previously 100).
- Account and proxy tests work with IPv6 exits.
- [UHQ Panel OS v2.18.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.18.0)

## v2.17.x

### v2.17.6 — Nodes 1.4.1: stable IPv6
- Nodes add-on 1.4.1: stable IPv6 on /48 prefixes (no more /48 ↔ /64 switching), strict exit test.
- The production docker-compose uses the Docker Hub image built by the CI.
- [UHQ Panel OS v2.17.6](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.6)

### v2.17.5 — Nodes 1.4.0: wide prefixes, IPv6 filtering detected
- Nodes add-on 1.4.0: better handling of IPv6 prefixes wider than /64; IPv6 filtering by the host is detected and explained.
- [UHQ Panel OS v2.17.5](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.5)

### v2.17.4 — Nodes 1.3.1: IPv6 fallback fixed
- Nodes add-on 1.3.1: "addresses added to the interface" IPv6 fallback fixed.
- [UHQ Panel OS v2.17.4](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.4)

### v2.17.3 — Nodes 1.3.0: tracked installation, on-link IPv6, diagnostics
- Nodes add-on 1.3.0: installation tracked in the panel (removed if cancelled), waiting indicator, sturdier "on-link" IPv6 fallback, network diagnostics, interactive charts.
- Nodes add-on video added.
- [UHQ Panel OS v2.17.3](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.3)

### v2.17.2 — Nodes 1.2.0: install from the page, automatic address, checks
- Nodes add-on 1.2.0: installation command shown directly (no more dialog), panel address detected automatically, server checks before installation, questions (name, port), reinstallation that takes over the existing node.
- [UHQ Panel OS v2.17.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.2)

### v2.17.1 — Nodes add-on 1.1.0: IPv6 /48-/64, IPv6 repair, SMTP blocked
- Nodes add-on 1.1.0: IPv6 prefixes from /48 to /64, node type (IPv4 + IPv6, IPv4 only, IPv6 only), IPv6 gateway repair, ndppd for on-link prefixes, outgoing SMTP blocked (proxy + firewall).
- [UHQ Panel OS v2.17.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.1)

### v2.17.0 — Nodes add-on: your IPv4 / IPv6 servers as proxies
- New official **Nodes** add-on: your IPv4 / IPv6 servers turned into proxies (one-command installation, every IP of a /64, remote monitoring and actions, dedicated category).
- Proxy pool: exit IP and "Node" badge for the lines of a node.
- [UHQ Panel OS v2.17.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.17.0)

## v2.16.x

### v2.16.3 — VPN: another VPN tried immediately, fake VPNs skipped
- VPN: a failed start immediately tries another VPN.
- VPN: servers that intercept traffic (HTML page instead of relaying) and unreadable configurations are skipped.
- [UHQ Panel OS v2.16.3](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.16.3)

### v2.16.2 — Proxy rotation, memory of refused connections, up to 5,000 VPN tunnels
- Proxy rotation fixed: the same proxy is no longer reused for most connections made close together.
- Refused connections (banned IP, quota, blocked account, thread limit…) are closed immediately: memory no longer grows during a flood.
- VPN: up to 5,000 simultaneous tunnels (default 100; OpenVPN limited to 100).
- Documentation: minimum / recommended / ideal machine.
- [UHQ Panel OS v2.16.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.16.2)

### v2.16.1 — Security add-on: behaviour during an outage
- Security add-on: when enabled but unavailable, it now applies its "allow / refuse" policy instead of being ignored.
- [UHQ Panel OS v2.16.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.16.1)

### v2.16.0 — Security add-on (BloumeID)
- **New Security add-on (BloumeID)**: device fingerprinting (open-source BloumeID, ThumbmarkJS, FingerprintJS, optional Fingerprint.com) on sign-in, sign-up and forgotten password.
- Bundled add-ons: no more double start at boot; hardened reveal of add-on secrets (Orders 1.6.1).
- [UHQ Panel OS v2.16.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.16.0)

## v2.15.x

### v2.15.2 — Professional repository and Docker Hub image
- Docker image also published on Docker Hub: `bloumesas/uhq-panel-os` (amd64 + arm64).
- GitHub repository: English + French README, MIT licence, security policy, changelog, contribution guide.
- [UHQ Panel OS v2.15.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.15.2)

### v2.15.1 — Banned IPs: allow-list
- **Banned IPs: allow-list** — allowed IPs (e.g. your website's server) are never banned (auto-ban, anti-VPN, manual ban).
- [UHQ Panel OS v2.15.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.15.1)

### v2.15.0 — Tickets, Referral and Status add-ons
- **3 new official add-ons**: Tickets (customer support), Referral (commissions paid to the Wallet) and Status (public status page with automatic detection of outages and redeployments).
- The panel's public `/status` page uses the Status add-on when it is enabled.
- `/health` exposes `uptimeSec`; 10 new e-mail templates; Orders 1.6.0.
- [UHQ Panel OS v2.15.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.15.0)

## v2.14.x

### v2.14.2 — Database connection pool: 9 → 40
- **Panel unavailable under heavy load**: database connection pool raised from 9 to 40 (`DB_POOL_SIZE` / `DB_POOL_TIMEOUT` variables).
- [UHQ Panel OS v2.14.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.14.2)

### v2.14.1 — VPN import: invalid lines ignored
- **VPN source import**: links without a valid port or host are ignored instead of failing the whole import.
- [UHQ Panel OS v2.14.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.14.1)

### v2.14.0 — VPN: unlimited imports
- VPN: unlimited imports (0 = import everything), imported in batches (10,850 configurations in 3 s).
- [UHQ Panel OS v2.14.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.14.0)

## v2.13.x

### v2.13.0 — Security: NestJS 11, Express 5, React Router 7 (0 vulnerabilities)
- Security: migration to NestJS 11 / Express 5 and React Router 7; `npm audit` of production dependencies = 0 vulnerabilities (API and web).
- [UHQ Panel OS v2.13.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.13.0)

## v2.12.x

### v2.12.1 — Security: dependencies updated
- Security: dependencies updated (API from 23 to 3 production vulnerabilities, web fixed); NestJS 11 / react-router 7 remain (major migrations).
- [UHQ Panel OS v2.12.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.12.1)

### v2.12.0 — VPN: rotation over the whole pool, options in Settings
- VPN: tunnel rotation to use the whole pool (even thousands of VPNs), fast discovery of working ones, options in Settings → Scraper → VPN.
- [UHQ Panel OS v2.12.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.12.0)

## v2.11.x

### v2.11.1 — VPN: suggested sources and automatic renewal
- VPN: suggested sources (public GitHub lists) in one click and automatic renewal by random draw; the lifetime only applies to the VPNs of the source.
- [UHQ Panel OS v2.11.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.11.1)

### v2.11.0 — VPN: expiry, adjustable limit, SSH and TUIC
- VPN: lifetime (automatic expiry), adjustable maximum number of tunnels (1 to 100), SSH and TUIC protocols.
- [UHQ Panel OS v2.11.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.11.0)

## v2.10.x

### v2.10.0 — VPN: URL / subscription source, real protocol displayed
- VPN: new "URL / subscription" source (V2Ray links, base64 lists, WireGuard, OpenVPN) with automatic updates; the Pool shows the real protocol (openvpn, wireguard, vless…).
- [UHQ Panel OS v2.10.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.10.0)

## v2.9.x

### v2.9.2 — Build fix: VPN helper published
- Build fix (Coolify): the VPN helper file was missing from the repository.
- [UHQ Panel OS v2.9.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.9.2)

### v2.9.1 — VPN security: allow-list of OpenVPN directives
- VPN security: OpenVPN configurations are filtered by an allow-list (in the panel AND in the privileged helper) — update recommended if you use 2.9.0.
- [UHQ Panel OS v2.9.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.9.1)

### v2.9.0 — VPN in proxy categories (VPNGate, OpenVPN, WireGuard, V2Ray)
- New: **VPN in proxy categories** — OpenVPN, WireGuard and V2Ray (VLESS, VMess, Trojan, Shadowsocks, Hysteria2), automatic VPNGate source with country choice, manual import. Each VPN is a proxy of the category (one fixed IP per VPN).
- [UHQ Panel OS v2.9.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.9.0)

## v2.8.x

### v2.8.5 — Automatic backups: more reliable scheduling
- Fix: automatic backups reschedule themselves if the database was not ready at start-up (60 s watchdog).
- [UHQ Panel OS v2.8.5](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.8.5)

### v2.8.4 — Country in the username of a category's proxies (dc-{country} gateways)
- "Gateway" category: new "Apply this format to the category's proxies" checkbox — the account's country is inserted in the username (e.g. `dc-{country}` → `dc-fr`) instead of a random country.
- [UHQ Panel OS v2.8.4](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.8.4)

### v2.8.3 — Error codes: website HTTP codes explained
- Error codes page: new "Website HTTP codes" tab (303, 403, 429, Cloudflare…) with explanations and ready-made answers for customers; X-UHQ-Error present = panel, absent = website.
- [UHQ Panel OS v2.8.3](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.8.3)

### v2.8.2 — Vitrine: themed admin and built-in preview
- Vitrine 1.2.0: admin page in sync with the panel theme; built-in desktop / mobile preview.
- [UHQ Panel OS v2.8.2](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.8.2)

### v2.8.1 — Blank page fix, themed and animated Vitrine
- Fix: blank page after a click from the Vitrine (navigation mistaken for an add-on call); Vitrine 1.1.1: panel theme respected + modern animations.
- [UHQ Panel OS v2.8.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.8.1)

### v2.8.0 — Vitrine add-on (public home page)
- New official **Vitrine** add-on (v1.0.0): public home page for signed-out visitors — catalogue by category (Orders), available countries, price simulator, FAQ and contacts. Orders 1.5.1.
- [UHQ Panel OS v2.8.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.8.0)

## v2.7.x

### v2.7.1 — External logo, DNS diagnostics, collapsible sections
- External (CDN) panel logo/icon finally displayed; name + icon used for the browser tab and /status (footer and About unchanged).
- Diagnostics: "Run again" refreshes the DNS immediately (uncached lookup).
- "Update in progress" badge at the bottom right.
- Settings and Extensions: collapsible sections (click to show the fields); Wallet 1.4.1: collapsible top-up.
- [UHQ Panel OS v2.7.1](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.7.1)

### v2.7.0 — Role verified by the server, tour by category, new hosting guides
- Security: administrator role confirmed by the server (`/auth/staff-check`), admin pages loaded on demand; `GET /setup/db-probe` no longer discloses the database URL once installed.
- Guided tour **by category**: review only the proxy pool, the settings, etc. from the ? button or the Help page.
- Documentation: new design, hosting guides (Coolify Docker Compose, Dokploy, VPS, Portainer, CapRover, Railway, why not Vercel/Netlify/Heroku).
- [UHQ Panel OS v2.7.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.7.0)

## v2.6.x

### v2.6.0 — Promo codes, balance top-ups, per-GB sales, installation wizard
- New **Promo codes** add-on (gift codes, top-up bonuses, shop discounts); **Wallet 1.4**: online top-ups (offers, min/max, tiered bonuses); **Orders 1.5**: per-GB sales and promo codes in the cart.
- E-mail templates used by the add-ons (shop, balance, promo codes); sending restricted to the master API key.
- Documentation: "Start the installation" wizard, E-mails page, installation token FAQ.
- [UHQ Panel OS v2.6.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.6.0)

## v2.5.x

### v2.5.0 — Complete e-mails, add-on status, DNS diagnostics, multi-platform updates
- E-mails: 21 templates you can enable, preview, test and customise (FR/EN); header = site name + logo; add-ons can send through /api/v1/mail/send.
- /status page: state of add-ons and ports.
- Diagnostics: DNS record to create (IP, type, name) for the main domain and the category domains.
- Automatic updates: presets for Coolify, Dokploy, CapRover, Portainer, Watchtower, Render, Railway, Heroku, Vercel, Netlify, Pterodactyl.
- Security: real visitor IP behind Cloudflare in "Active sessions".
- Audit: missing actions logged and translated.
- [UHQ Panel OS v2.5.0](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.5.0)

## v2.4.x

### v2.4.99 — Update progress as a badge
- Panel update: "Hide" reduces the progress window to a badge at the bottom left (click to reopen); tracking survives closing the tab.
- [UHQ Panel OS v2.4.99](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.99)

### v2.4.98 — Orders 1.4: approval, renewal, PayPal F&F, PDF invoices
- **Orders 1.4.0**: manual order approval, automatic renewal (Wallet balance), PayPal Friends & Family payment (IPN), PDF invoices and receipts, product features in the shop.
- **My proxies** redesigned (statistics, bandwidth, expiry, orders awaiting approval).
- "No refusal" help: shows the account's real port.
- [UHQ Panel OS v2.4.98](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.98)

### v2.4.97 — Purchased proxies appear in My proxies
- Shop: the delivered proxy account is linked to the buyer (visible in "My proxies"), with automatic repair of earlier deliveries; API v1: `owner_id`.
- [UHQ Panel OS v2.4.97](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.97)

### v2.4.96 — Wallet/Orders security and professional interface
- Security: Wallet and Orders now verify tokens with the panel (v1.3.0) — update recommended; creation of a product with a category fixed; new Wallet and Shop interface.
- [UHQ Panel OS v2.4.96](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.96)

### v2.4.95 — Reseller: uhq_ and UHQ- API keys accepted
- Reseller add-on: API keys starting with uhq_ or UHQ- are accepted (v1.2.1).
- [UHQ Panel OS v2.4.95](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.95)

### v2.4.94 — Pool: UHQ.Monster GB and password in one click
- Pool page: UHQ.Monster dialog per proxy (add/remove GB, reset the password); Reseller add-on 1.2.0.
- [UHQ Panel OS v2.4.94](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.94)

### v2.4.93 — Reseller API key in Settings → Extensions
- UHQ.Monster Reseller add-on: the API key is set in the panel's Settings → Extensions.
- [UHQ Panel OS v2.4.93](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.93)

### v2.4.92 — New UHQ.Monster Reseller add-on
- New official UHQ.Monster Reseller add-on (buy proxies, add/remove GB, automatic import into a category); the Pool page can host add-on widgets.
- [UHQ Panel OS v2.4.92](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.92)

### v2.4.91 — Fallback per category in the settings (no more global fallback)
- Global fallback removed: the fallback is set per category in Settings → Scraper; the old setting becomes "Scraper outgoing proxy".
- [UHQ Panel OS v2.4.91](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.91)

### v2.4.90 — Fallback per category, JSON errors, error code sheet
- Own or disabled fallback per category; uniform JSON errors (the real error of an upstream proxy is never shown); "Error codes" sheet in the panel.
- [UHQ Panel OS v2.4.90](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.90)

### v2.4.89 — Show the update webhook token
- Settings: the API token of the update webhook can be displayed again.
- [UHQ Panel OS v2.4.89](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.89)

### v2.4.88 — Automatic updates: invalid webhook token
- Automatic updates: API token cleaned and checked, clear messages for an invalid webhook token or URL.
- [UHQ Panel OS v2.4.88](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.88)

### v2.4.87 — Customer tools, support and guided installation
- Connection line generator (host:port:user:pass, curl, Python, Node, Playwright…) for admins and customers.
- "Why doesn't it work?": log of refused connections per account, with the cause and the solution.
- E-mail alerts for customers (80 % / 100 % quota, expiry); support information without secrets; "What's new" window; demo mode; Help page.
- Guided installation (domain / port 990 / Cloudflare checks) and verification of a backup before restoring it.
- [UHQ Panel OS v2.4.87](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.87)

### v2.4.86 — Automatic updates: no more Cloudflare cut-off (background task)
- Automatic updates: the trigger (backup + webhook) is a background task followed on screen, which avoids Cloudflare cut-offs (520/524) on large databases.
- [UHQ Panel OS v2.4.86](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.86)

### v2.4.85 — Synchronised dashboard, monitoring alerts, hardened engine
- Dashboard: a single consistent snapshot for all live values, status indicator, frozen stream detection, HTTP fallback.
- Monitoring: engine/database/disk/backup alerts (bell, Discord/Slack/BloumeChat, e-mail) and external heartbeat.
- Proxy engine: limit on unauthenticated connections, bounded headers, internal upstreams refused (`ALLOW_PRIVATE_UPSTREAMS`).
- [UHQ Panel OS v2.4.85](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.85)

### v2.4.84 — Connection test: right port and precise diagnosis
- Connection test: uses the dedicated port of the account or its category, diagnoses blocked/expired/quota/allowed-IP accounts.
- Engine: connections from the server itself (test) are no longer auto-banned.
- [UHQ Panel OS v2.4.84](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.84)

### v2.4.83 — Automatic update from About (progress and reconnection)
- "Update now" button in About: triggers the deployment webhook (Coolify), with progress and automatic reconnection.
- Settings → General → Automatic updates; optional backup before updating; /health exposes the version.
- [UHQ Panel OS v2.4.83](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.83)

### v2.4.82 — Security: installation token also when the state is unknown
- Security: the installation token is also generated when the installation state cannot be checked at start-up (database unreachable).
- [UHQ Panel OS v2.4.82](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.82)

### v2.4.81 — Installation token generated automatically
- Installation token generated automatically and shown in the logs; removed after the installation.
- An installed panel is not affected; `SETUP_TOKEN` forces a value, `SETUP_TOKEN=off` disables it.
- [UHQ Panel OS v2.4.81](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.81)

### v2.4.80 — Go-live: checklist, diagnostics, connection test, status page, installation token
- Go-live: "Getting started" checklist, backup banner, diagnostics (DNS/Cloudflare, ports, HTTPS…), connection test for an account.
- Public /status page and `SETUP_TOKEN` installation token to protect /setup.
- Security: e-mail links built from the configuration (public panel URL), rate limits on sign-up and password reset.
- [UHQ Panel OS v2.4.80](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.80)

### v2.4.79 — Guided tour of the panel (A to Z tutorial)
- Interactive guided tour of the panel (≈45 steps), started after the installation and available again from the ? icon.
- Covers the installation, the architecture, the ports, every page and every Settings tab (FR/EN, mobile, keyboard).
- [UHQ Panel OS v2.4.79](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.79)

### v2.4.78 — JSON restore from /setup + import of every setting
- Restore from /setup: accepts the panel's JSON backups (in addition to the PostgreSQL 16 .tar.gz).
- Settings import: every setting (secrets and API key included), flat / export / full backup formats.
- Restoring a partial file only replaces the tables it contains.
- [UHQ Panel OS v2.4.78](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.78)

### v2.4.77 — Server restart: waiting for the database (theme, API key, add-ons kept)
- Start-up: the panel waits for PostgreSQL to be ready (theme/API key/add-ons are no longer lost after a server restart).
- The API key is never regenerated if the settings could not be read.
- Proxy credentials masked in "dead proxy" alerts.
- [UHQ Panel OS v2.4.77](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.77)

### v2.4.76 — Restore a backup from /setup
- Restore a full backup (PostgreSQL 16 .tar.gz) directly from the `/setup` page.
- Chunked upload with resume, atomic restore, locked after the installation.
- [UHQ Panel OS v2.4.76](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.76)

### v2.4.75 — Analytics security hardening and verified theme sync
- **Statistics security**: a SUPPORT user no longer sees the e-mails of account owners or banned IPs (ADMIN only), and can no longer probe them through the search.
- **Analytics add-on 1.1.1**: cache keyed by the hash of the full token (a forged token can no longer read another user's responses), token refused in the query string, CORS disabled, non-root container. Audit checked by 36 automated tests.
- Panel / add-on theme sync verified (light, dark, live switch, custom colours).
- [UHQ Panel OS v2.4.75](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.75)

### v2.4.74 — Analytics 1.1.0: Settings-style navigation and full translation
- **Analytics add-on 1.1.0**: navigation modelled on the Settings page (grouped side menu, section header) and full French / English translation, including the values returned by the panel (countries, error reasons, ban reasons).
- The panel's statistics API no longer returns French labels in its data.
- [UHQ Panel OS v2.4.74](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.74)

### v2.4.73 — New official Analytics add-on (70+ charts)
- **New official add-on: Analytics** (free), bundled in the image: **Extensions → Analytics → Enable**. More than 70 charts, 8 analysis sections, busiest hours and days, automatic findings, "My activity" page for each user. See [the add-on page](https://uhq-panel-os-docs.bloume.fr/en/addons/official/analytics).
- The panel's statistics API (`/api/panel/analytics/*`) is richer: comparison with the previous period, hourly timeline, breakdowns, rises and falls, times of day, weekdays / weekends.
- [UHQ Panel OS v2.4.73](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.73)

### v2.4.72 — Groundwork for Analytics: hourly history and statistics API
- **Groundwork for the Analytics add-on**: the panel now records each account's usage **per hour** and the **history of the checker and scraper cycles**. 90-day retention, automatic purge.
- **New read-only statistics API**: `/api/panel/analytics/*` (ADMIN and SUPPORT roles) and `/api/panel/me/proxies/:id/activity` (a user only sees their own accounts).
- The hourly history builds up from this version on; weekdays and the daily trend already cover the whole history.
- [UHQ Panel OS v2.4.72](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.72)

### v2.4.71 — Corrective version (version number) + release script
- Corrective version: v2.4.70 still displayed "v2.4.69" in the footer. Same content as v2.4.70, with 2.4.71 everywhere.
- New release script: versions, commit, push, tag, GitHub release and documentation changelog in a single command, with a final check.
- [UHQ Panel OS v2.4.71](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.71)

### v2.4.70 — CAP captcha: instrumentation unblocked (unsafe-eval)
- CAP's instrumentation challenge evaluates JavaScript in an iframe that inherits the panel's CSP: it was blocked. `'unsafe-eval'` is added to `script-src` **only when CAP is the active captcha**; otherwise the CSP stays strict.
- ⚠ This version still displayed "v2.4.69" in the footer: use v2.4.71, which contains the same fix.
- [UHQ Panel OS v2.4.70](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.70)

### v2.4.69 — CAP captcha: no longer stuck on "Verifying…"
- The verification script run by CAP in an isolated iframe was blocked by the CSP for lack of a nonce. Every panel page now receives the CSP nonce, which the widget passes to CAP. Inline scripts without a nonce are still blocked.
- [UHQ Panel OS v2.4.69](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.69)

### v2.4.68 — CAP captcha works again
- Since the security headers were hardened (v2.4.60), the CSP blocked the CAP captcha: self-hosted instance refused, `blob:` Web Worker blocked, WebAssembly blocked.
- The CAP instance URL set in Settings is now allowed automatically; `worker-src 'self' blob:` and `'wasm-unsafe-eval'` added (WebAssembly only: JavaScript `eval()` stays blocked).
- [UHQ Panel OS v2.4.68](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.68)

### v2.4.67 — Usage multiplier per category
- New **Usage multiplier** option in proxy categories: every byte of the category's accounts counts ×N (usage, quota, history). Example ×2: 500 MB of real traffic = 1 GB used.
- Default ×1; decimals accepted; a value below 1 is a discount. The global bandwidth chart stays in real traffic.
- [UHQ Panel OS v2.4.67](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.67)

### v2.4.66 — Balance table removed from the Proxy accounts page
- The Wallet extension (v1.2.3) no longer shows the "Account balances" table on the Proxy accounts page. Balances are still managed from "Balance management".
- Bundled extensions reload their manifest when the panel starts: an extension update applies immediately instead of after the hourly refresh.
- [UHQ Panel OS v2.4.66](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.66)

### v2.4.65 — Connections ~5× faster, decimal GB without changing displayed figures
- **Faster connections**: proxy selection read the latency (milliseconds) as seconds, so freshly scraped proxies, often dead, went ahead of proven ones and every connection lost ~1.5 s. Fixed, along with a continuous race, failing proxies removed at once, latency learned live, DNS cache and remembered protocol for private lists. Locally: tunnel ready in 0.30 s (median) instead of ~1.5-2 s.
- **Proxies that intercept HTTPS** (fake certificate): detected, disabled, then blacklisted.
- **Decimal GB everywhere** (1 GB = 10⁹ bytes, like resellers), **without changing any displayed figure**: one-off conversion of existing data, only new traffic is counted in decimal GB.
- [UHQ Panel OS v2.4.65](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.65)

### v2.4.64 — Usage aligned with the reseller's billing
- An account's bytes are measured on the connection to the upstream proxy, where the reseller measures. CONNECT/SOCKS negotiation and failed attempts included. Checked against a simulated reseller: **0-byte difference** over HTTP, HTTPS tunnels and in parallel.
- The rate limit (`bandwidthLimit`) applies to the whole account, no longer to each connection.
- Plain HTTP: one request per connection (exact attribution per domain, domain blocking cannot be bypassed).
- The global traffic chart no longer loses data after a reset or an account deletion.
- [UHQ Panel OS v2.4.64](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.64)

### v2.4.63 — Exact bandwidth metering per account, quota enforced live
- **Billing on delivery**: a byte is only counted once actually sent to the client. Before, a slow client could receive a truncated download and be billed for all of it, and a cancelled download was billed in full.
- **Bytes not counted until now**: proxy request headers and the `200 Connection established` response of HTTPS tunnels.
- **Real-time quota**: checked at connection and on every packet; an account's open tunnels are cut as soon as its quota is reached, or it is blocked, expired or deleted.
- **No more lost traffic**: retry when the database fails, atomic write per account, final write on shutdown/redeployment; each byte is dated to the day it was used.
- Live rate on a true sliding window; reports without a one-day shift; "My proxies" aggregated over the whole period; static session threads counted on the real account.
- [UHQ Panel OS v2.4.63](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.63)

### v2.4.62 — Regression fix: bundled add-ons were broken since v2.4.60
- The hardened security headers (v2.4.60) set `Referrer-Policy: no-referrer`, which removed the `Referer` header that the bundled add-ons' API routing relies on. Wallet and Orders were unusable.
- Fixed with `strict-origin-when-cross-origin` (the modern browser default).
- [UHQ Panel OS v2.4.62](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.62)

### v2.4.61 — Hardened CSP (0 nuclei findings), Checker/Scraper stop button fixed
- **CSP**: `script-src` without `'unsafe-inline'` (nonce per request for `/docs`), `Cross-Origin-Embedder-Policy: credentialless`, `Permissions-Policy` added. Checked with nuclei: 11 → 3 → **0** findings.
- **Checker / Scraper**: the Start/Stop button is replaced by an explicit "Automatic loop" switch, separate from the "cycle running" indicator.
- [UHQ Panel OS v2.4.61](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.61)

### v2.4.60 — Security: HTTP headers (CSP, X-Frame-Options, HSTS…)
- Missing HTTP security headers added: `Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Strict-Transport-Security`, `X-Permitted-Cross-Domain-Policies`.
- Tailored CSP (allows `/docs`, the captcha providers and flagcdn.com; blocks the rest).
- [UHQ Panel OS v2.4.60](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.60)

### v2.4.59 — Scraper autostart setting, audit log translations, local setup note
- **Scraper**: new "Start automatically at boot" setting; until now the loop always started 30 s after boot.
- **Setup wizard**: note added — a local environment lets you test the interface, but the proxy engine needs a real domain (DNS) outside local tests.
- **Audit log**: the detail table (Key/Before/After) was never translated — fixed.
- [UHQ Panel OS v2.4.59](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.59)

### v2.4.58 — Security: strict validation of theme colours on /docs
- The `/docs` theme sync (v2.4.57) inserted the custom theme's HSL values in a JavaScript literal without validation — every component is now strictly validated.
- [UHQ Panel OS v2.4.58](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.58)

### v2.4.57 — Start/Stop buttons fixed, /docs theme in sync, API response examples
- **Checker / Scraper**: the "Stop" button could appear before the automatic loop had really started. Fixed.
- **`/docs`** did not follow the panel's custom theme. Fixed.
- **`/api/v1` documentation**: response examples added to every endpoint.
- [UHQ Panel OS v2.4.57](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.57)

### v2.4.56 / Wallet v1.2.2 — Extensions on the dashboard, scraper stop/live, CAP captcha rewritten
- **Dashboard**: add-on widgets move to a dedicated **Extensions** tab.
- **Scraper**: Start/Stop buttons for the automatic loop + "Live stats" dialog.
- **Logs → File history**: search, file count/size, refresh button, banner explaining the need for a persistent Docker volume.
- **CAP captcha rewritten**: `@cap.js/widget` as a real npm dependency instead of a CDN script.
- **Version history**: wider dialog, text wraps. **Checker page**: the status card no longer overlaps its buttons on narrow screens.
- **Wallet**: "View history" in a paginated dialog, paginated account table.
- [UHQ Panel OS v2.4.56](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.56) · [UHQ-Addon-Wallet v1.2.2](https://github.com/BloumeSAS/UHQ-Addon-Wallet/releases/tag/v1.2.2)

### v2.4.55 / Wallet v1.2.1 / Orders v1.2.7 — No more native browser dialogs
- The last browser confirmation boxes are replaced by themed dialogs, in the panel and in both official add-ons.
- [UHQ Panel OS v2.4.55](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.55) · [UHQ-Addon-Wallet v1.2.1](https://github.com/BloumeSAS/UHQ-Addon-Wallet/releases/tag/v1.2.1) · [UHQ-Addon-Orders v1.2.7](https://github.com/BloumeSAS/UHQ-Addon-Orders/releases/tag/v1.2.7)

### v2.4.54 — Security: trust in the Cloudflare header is now explicit
- The Cloudflare IP fix of v2.4.53 trusted `CF-Connecting-IP` unconditionally, which can be forged if the origin is reachable directly. New **"Trust the Cloudflare header"** setting (Settings → Security), off by default; enable it only if the origin accepts Cloudflare only.
- [UHQ Panel OS v2.4.54](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.54)

### v2.4.53 — Markdown changelog, themed scrollbars, checker start/stop, Cloudflare IP fix
- **Markdown changelog** in the "Version history" dialog (About).
- **Thin, themed scrollbars** everywhere; **admin sidebar reorganised**.
- **Banned IPs** and **scraper sources**: search + pagination.
- **Checker**: "Start automatically at boot" and "Unknown countries first" settings; the automatic loop can be stopped/restarted from the Checker page.
- **Fix**: visitors behind Cloudflare all seemed to come from Cloudflare IPs.
- [UHQ Panel OS v2.4.53](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.53)

### v2.4.52 — Security: scoped API keys could access every proxy account
- **Important**: an API key generated by a standard user could read/modify **every** proxy account of the panel through `/api/v1/sub-user/*`, a route meant for the admin master key. Fixed: these routes (as well as `/api/v1/user/balance` and `/api/v1/stats/*`, except global aggregates) now require the master key.
- `/api/v1/me/*` (the safe equivalent, filtered by owner) gains write actions for a user's own accounts: allowed IPs, blocked domains.
- The API keys page only shows non-admin accounts the scopes that are safe and useful, with built-in documentation.
- Existing keys keep working but can no longer reach the global routes; no action required.
- [UHQ Panel OS v2.4.52](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.52)

### v2.4.51 — Fix: Extensions tab always empty with the Shop enabled
- **Settings → Extensions** never displayed anything, even with the Orders add-on enabled. Fixed: detection now uses the add-on's internal URL.
- [UHQ Panel OS v2.4.51](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.51)

### v2.4.50 — Fix: empty add-on widgets + CAP captcha that seemed to reset
- **Empty add-on widgets** on the dashboard: the token was read from the wrong key, so the widget loaded without authentication. Fixed.
- **CAP captcha on the sign-in page**: the checkbox sometimes reappeared right after being validated. The confirmation is now driven by the application state.
- [UHQ Panel OS v2.4.50](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.50)

### v2.4.49 — About page: GitHub link + version history
- The **About** page shows the official GitHub link and a short presentation of the project.
- New **"See all changelogs"** button: timeline of every published version, with date and notes. New `GET /api/panel/about/releases` endpoint, cached for 5 minutes.
- [UHQ Panel OS v2.4.49](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.49)

### Wallet add-on v1.2.0 — "Balance management" redesigned: e-mail, search, charts, history
- **"Balance management" (admin)**: e-mail column, search bar, key figures and a "Top accounts" mini chart.
- **History per account**: full history, delete one or several transactions, or clear everything (confirmation required). Never changes the balance.
- **"My balance" (user)**: balance chart rebuilt from the history.

### v2.4.48 / Orders add-on v1.2.6 — product dialog + delivery category
- **Add/edit a product** (Orders) opens in a dialog.
- **Delivery: category choice** — a product can restrict the delivered proxy account to one category (pool) instead of the whole shared pool. Ignored if a private proxy list is set.
- **New `GET /api/v1/common/pools` endpoint** (`read:pool` scope): lists the declared categories.
- [UHQ Panel OS v2.4.48](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.48) · [UHQ-Addon-Orders v1.2.6](https://github.com/BloumeSAS/UHQ-Addon-Orders/releases/tag/v1.2.6)

### v2.4.47 / Orders add-on v1.2.5 — payment gateways moved to the panel
- **New "Extensions" tab in Settings**: settings of the active bundled add-ons. The Shop (Orders) shows its payment gateways there (Stripe, NOWPayments).
- Secrets work as in the rest of Settings: masked, revealed only after confirming the admin's password.
- [UHQ Panel OS v2.4.47](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.47) · [UHQ-Addon-Orders v1.2.5](https://github.com/BloumeSAS/UHQ-Addon-Orders/releases/tag/v1.2.5)

### v2.4.46 / Orders add-on v1.2.4 — Shop link pinned under "My proxies"
- **New**: an add-on page can declare `"primary": true` in its manifest to be pinned under "My proxies" in the sidebar, for standard users only. **Orders v1.2.4** uses it for its Shop page.
- [UHQ Panel OS v2.4.46](https://github.com/BloumeSAS/UHQ-Panel-OS/releases/tag/v2.4.46) · [UHQ-Addon-Orders v1.2.4](https://github.com/BloumeSAS/UHQ-Addon-Orders/releases/tag/v1.2.4)

### Wallet v1.1.5 / Orders v1.2.3 add-ons — critical custom theme fix
- **The panel's custom theme never had any effect** in the add-ons. Fixed in both.
- **Orders**: the Stripe/NOWPayments webhook hints now show the real URL, ready to copy.

### Wallet v1.1.4 / Orders v1.2.2 add-ons — accessibility
- **Visible keyboard focus**, **labels correctly linked** to form fields, and explicit names for controls that only had a symbol.

### Orders add-on v1.2.1 — card (Stripe) and crypto (NOWPayments) payments
- **New: card and crypto payments** in addition to the Wallet balance. The cart offers a payment method as soon as an external gateway is enabled.
- An order paid by card/crypto stays `pending` (never charged, never delivered) until a signed webhook confirms the payment.
- **Security fix (v1.2.1)**: timing-safe comparison of the NOWPayments IPN signature.
- No banking data goes through the add-on: Stripe/NOWPayments handle everything.

### Wallet/Orders add-ons v1.1.3 — custom theme + missing accounts
- **Wallet and Orders follow the panel's custom theme** (Settings → Theme).
- **Wallet fix**: "Balance management" now lists every panel account (€0 for those without a wallet).

### v2.4.45 — Clean logs for bundled add-ons, versions in sync
- **Fix**: raw colour codes no longer pollute the panel log for bundled add-ons.
- **Versions in sync**: Wallet and Orders bumped to **v1.1.2** and the registry updated.

### Additional fix (Wallet/Orders add-ons) — page still blank after v2.4.44
- The add-ons' router did not know its base path, so no route matched under `/addon-proxy/<slug>/`. Fixed in both add-ons; rebuilding the panel image is enough, no new panel version needed.

### v2.4.44 — Fix: blank page on a bundled add-on (absolute asset and API paths)
- Bundled add-ons are designed for the root of their own domain; once bundled, their absolute paths pointed to the panel. The bundled build now uses the right base path, and the internal proxy also recognises absolute API calls.

### v2.4.43 — Critical fix: the proxy for bundled add-ons (v2.4.42) never answered
- **Fix**: `Cannot GET /addon-proxy/<slug>/...` on every page of a bundled add-on. The internal reverse proxy is now mounted directly in Express.

### v2.4.42 — Official add-ons bundled in the image (one-click activation)
- **New**: the official add-ons (Wallet, Orders) are built into the panel's Docker image but only run once you click **Enable** on their card (Extensions page).
- **No separate VPS, no `docker.sock` access**: each add-on runs as a child process of the panel, reached through an internal reverse proxy. The state survives restarts.
- **Future official add-ons are automatic**: one entry in `addons/addons.json` is enough.

### v2.4.41 — "Modules" page removed (v2.4.40)
- The **System → Modules** page and its "Prometheus export" example (v2.4.40) are removed.

### ~~v2.4.40 — Internal modules you can switch on and off~~ (removed in v2.4.41, see above)

### v2.4.39 — Settings navigation redesigned
- **Dedicated side navigation** for the Settings tabs, grouped by theme, with a short description under each label.
- **Section header** (icon + title + description) at the top of each panel. No functional change to the settings.

### v2.4.38 — Critical fix: memory leak (anti-VPN cache)
- **Critical fix**: the cache of proxycheck.io results added in v2.4.37 was never purged, and memory went from ~60 MB to ~700 MB in a day. Periodic purge (10 min) + hard limit of 20,000 entries.
- **Fix**: the "proxy offline" alert cache was not purged either. If your instance ran v2.4.37, redeploy to start with clean memory.

### v2.4.37 — Anti-VPN: detection through proxycheck.io, configurable ban duration
- **Fix**: detection relied only on the local ASN heuristic and missed some VPNs. A check through [proxycheck.io](https://proxycheck.io) is added (one request per IP, 6 h cache, works without a key).
- **New**: **configurable anti-VPN ban duration** (default 24 h) and **optional proxycheck.io API key**.

### v2.4.36 — Anti-VPN per pool, Cap captcha UX fix
- **New: "Anti-VPN" option per pool** — refuses and bans for 24 h any client IP identified as VPN/hosting, using the free [DB-IP Lite](https://db-ip.com/db/download/ip-to-asn-lite) database. See [Proxy pools](https://uhq-panel-os-docs.bloume.fr/en/guide/proxy-pools).
- **Fix**: the Cap captcha showed a "try again" message after a successful resolution.

### v2.4.35 — Critical fix: several settings were never saved
- **Critical fix**: `logoUrl`, `connectionIdleTimeout`, `require2faForAdmins`, the 4 retention settings, the low-pool alert settings and the 4 `proxyAuth*` settings were silently dropped when saving. All are saved now; if you had changed one of them, enter it again.

### v2.4.34 — Brute-force protection on the proxy engine
- **New: automatic ban after repeated authentication failures on the proxy (port 990)**, reusing the banned IP mechanism, with an in-app notification. Settings → Security: on/off, failure threshold (default 15), sliding window (default 60 s), ban duration (default 24 h).

### v2.4.33 — Cap captcha fix, better Reports page, Settings reorganised
- **Fix**: broken Cap captcha (404).
- **Reports**: daily traffic as a real curve, **PNG/PDF export**.
- **Settings: new "Security" tab** — mandatory 2FA and the 4 retention settings.

### v2.4.32 — Filter by account, period comparison, PNG/PDF export
- **New: filter by sub-user** (Analytics), **period-over-period comparison** on the traffic chart, and **PNG/PDF export of the Analytics dashboard**.
- **New: configurable retention** for pool health and traffic history, notifications and the audit log.

### v2.4.31 — Traffic chart over time, "this device" badge
- **New: traffic chart over time** (Analytics) — snapshot every 15 min, 7-day retention, 6 h/24 h/7 d ranges.
- **New: "this device" badge** (Security page) — the current session is highlighted and cannot be revoked by mistake.

### v2.4.30 — Richer Analytics, audit log translations
- **Analytics: real-time strip** (5 s), **top domains of the day** and **active accounts** (live rate, quota).
- **Fix**: raw action names in the audit log are now translated.

### v2.4.29 — Mandatory admin 2FA, recovery codes, server-side pagination
- **New: mandatory 2FA for admins** — the account stays on the Security page until 2FA is enabled.
- **New: 2FA recovery codes** — 10 single-use codes, regeneration protected by the current code.
- **New: alert for a new sign-in IP / use of a recovery code** — in-app + e-mail.
- **Fix**: minor XSS in the new alert e-mails (unescaped IP/user agent), found and fixed the same day.
- **New**: server-side search + pagination for Sub-users, reusable confirmation dialog, source badge in the proxy pool, `GET /api/panel/health/detailed` (admin).

### v2.4.28 — Critical 2FA fix at sign-in, sidebar reorganised
- **Critical security fix: 2FA was never checked at sign-in.** A 2FA account now receives a temporary token (5 min) after the password and must validate its 6-digit code (10 attempts/min/IP) before getting a real session.
- **Sidebar grouped into sections**; **Profile and Security** open from the e-mail/role area at the top right.

### v2.4.27 — Remove/resynchronise blocked domains (sub-user API)
- **New**: `POST /api/v1/sub-user/blocked-domains/remove` and `POST /api/v1/sub-user/blocked-domains/set` (replaces the whole list in one call).

### v2.4.26 — Domain tracking fix, blocked domains per account
- **Fix**: the traffic tracker often showed "google.com" instead of the real domain for HTTPS requests without a `Host` header; the residential fallback tunnel even connected to google.com instead of the real destination.
- **New: blocked domains per proxy account** — exact domain + its subdomains, from the admin panel, self-service (My proxies) and the [sub-user API](https://uhq-panel-os-docs.bloume.fr/en/guide/proxy-pools).

### v2.4.25 — Notification table bloat fix (5.4 GB)
- **Critical fix**: the "Proxy offline" alert made the `Notification` table grow without limit (5.4 GB / 610k rows). It no longer writes in-app rows (webhooks unchanged).
- **New**: automatic retention (default 30 days) and a "Purge" button in the notification bell. After a massive purge, a PostgreSQL `VACUUM FULL` may be needed to give the space back to the system.

### v2.4.24 — File descriptor limit raised (1,048,576)
- `ulimits.nofile` raised from 200,000 to 1,048,576 in `docker-compose.yml`. The host's Docker daemon must also allow this value: see [Docker & Coolify](https://uhq-panel-os-docs.bloume.fr/en/guide/docker).

### v2.4.23 — File descriptor leak fix (EMFILE)
- **Critical fix**: `EMFILE: too many open files` after repeated database outages: the old database client was never closed before reconnecting.

### v2.4.22 — Banned IPs, Profile page
- **New: IP bans** — **Banned IPs** admin page: bans one or several IPs, checked before authentication. Optional reason and expiry; individual or bulk unban.
- **New: Profile page** (all roles) — account information + password change, with a shortcut to 2FA.
- **Fix**: Security and API keys pages are now linked in the admin menu.

### v2.4.21
- **Fix**: country flags did not display in Chrome on Windows; emoji flags replaced by images.

### v2.4.20
- **Fix**: the "Country" column of Sub-users broke with many countries; now shown as flags, with a "+N" button.

### v2.4.19 — Logs & audit
- **New**: Docker volume for `/app/logs`, reading of existing log files ("File history" tab), `LOG_LEVEL` variable, audit log retention (default 12 months), correlation ID per request.
- **New: error dimension on traffic** — 403/captcha/geo-block detected over plain HTTP are stored and exposed in the statistics. HTTPS stays opaque: no interception was added.
- **Fix**: the audit log CSV export now contains the whole filtered result; new filters (action, e-mail, dates).

### v2.4.18
- **Fix**: the "selectable country" format only requires `{country}`; `{user}` becomes optional.

### v2.4.17
- **Fix**: with several countries requested, the first one was always used; a country is now drawn at random for each connection.

### v2.4.16
- **New: statistics per proxy account in the admin panel** — period filter, requests, data, active threads and top 25 most visited sites.
- **Fix**: the sticky list shown to admins still used the old 5-field format.

### v2.4.13 – v2.4.15 — "Selectable country" proxies
- **New: configurable username format to insert the country**, per pool (residential fallback) and per proxy (manual import or bulk action). See [Proxy pools](https://uhq-panel-os-docs.bloume.fr/en/guide/proxy-pools).
- **v2.4.14**: interface clarification on what the pool-level field covers.

### v2.4.12
- **Security fix**: the sign-in/forgotten-password rate limiter read `X-Forwarded-For` directly, which let a client bypass the per-IP limit. Only one proxy hop is now trusted.

### v2.4.11
- **Security fix**: path traversal (admin) when restoring/deleting local backups.
- **Security fix**: brute-force protection on `/auth/login` (5 attempts/min per IP+e-mail, 20/min per IP) and `/auth/forgot-password` (5/min per IP).

### v2.4.10
- **Major fix**: "Uncaught exception: read ECONNRESET" crashes — a permanent error handler is attached to every socket.
- **Fix**: "Detect the pattern" (Groq) could fail with an empty response.

### v2.4.9
- **Fix**: "Detect the pattern" could report success with an empty pattern; the returned expression is now checked.

### v2.4.8
- **Fix**: decommissioned Groq model `gemma2-9b-it` replaced by `openai/gpt-oss-20b`.

### v2.4.7
- **Fix**: "Empty the category" returned an error 500 on very large categories; it now runs in the background, in batches.

### v2.4.6
- **Major fix**: scraper and checker no longer run at the same time (crashes/restarts caused by their combined memory use).
- **Automatic backup**: waits for a quiet window (up to 20 min) before starting.
- **Major fix**: "active" connections that were never released — tunnels close after an inactivity period (`connectionIdleTimeout`, default 600 s).
- **New: empty a category** — deletes all its proxies in one click without deleting the category.

### v2.4.5
- **Major fix**: manually added proxies were still ignored in well-stocked pools; the cache now holds each pool's whole active stock.
- **Major fix**: automatic backups failed on large databases; they are now streamed, with multipart S3 upload.
- **Fix**: generated "session" proxies use the standard 4-field format `host:port:user-session-XXXX:pass`.
- **New: "Active accounts" tab** on the dashboard — live list with threads, bandwidth, category and quota.

### v2.4.4
- **Major fix**: proxies added manually to a pool were never used if it already contained scraped proxies.
- **Dashboard**: "Proxies in use" shows the category, with a filter.

### v2.4.3
- **Fix**: `check-update` could return an outdated "latest version".

### v2.4.2
- **Proxy rotation by trust score** (success rate + latency), with weighted draw and cooldown. See [Proxy pools](https://uhq-panel-os-docs.bloume.fr/en/guide/proxy-pools).
- **Fix**: manual import of large lists ("entity too large"), limit raised to 25 MB.
- **New: static session** — temporary credentials pinned to one upstream for the duration of the TTL.
- **Major fix**: the checker marked working HTTP proxies as dead when they did not support `CONNECT`.
- **New**: database size and volumes in Settings → Dashboard; live list of proxies in use; compact mode extended to the whole panel.

### v2.4.1
- **Major fix**: manual backups did not work for large databases (~200 MB and more); they now run in the background and the real result is displayed.
- **Fix**: false "success" displayed when a backup, restore, deletion or settings import had failed.
- Restore transaction timeout raised from 30 s to 5 minutes.

### v2.4.0
- **Major fix**: the automatic backup never took effect before a restart; it is now rescheduled as soon as the settings are saved.
- **More detailed backup logs**, **Local/S3 choice** for a manual backup, and a new **"Test the connection"** button (S3).

## v2.3.x

### v2.3.0
- **Fix**: `npm install` broken in `api/` (mismatched NestJS versions).
- **Fix**: automatic reconnection after a database outage.
- **New: "Checker enabled" per category** — when off, the automatic checker ignores the category's proxies; the manual "Test" button still works.

## v2.2.x

### v2.2.0
- **Theme import from tweakcn.com** (free URL + gallery of 12 presets).
- **Sub-user templates** (reusable profiles: threads/quota/countries/TTL).
- **Settings change history**: before/after per key, visible in Audit.
- **Quick view (slide-over) on sub-users**.
- **Full Analytics dashboard**: pool trend, country/provider/protocol breakdown, latency distribution, top proxies.
- **Period-over-period comparison**, **PDF export** and **calendar heatmap** of daily activity.
- **UI animations**.

## v2.1.x

### v2.1.0
- **Custom panel theme** with reset to the default one.
- **Low proxy pool alert** (in-app + Discord/Slack/BloumeChat).
- **Bulk CSV import of sub-users.**
- **"System health" view** (RAM/CPU/database latency/threads).
- **Global search** Cmd/Ctrl+K.
- **Compact mode** for tables.
- **Import/export of the full configuration.**
- **SUPPORT role** (read-only).
- **Temporary share links** for proxy accounts (no sign-in, configurable expiry, revocable).

## v2.0.x

### v2.0.25
- **Notification for every manual scraper run**.
- **Customisable panel icon and name** (Settings → General). The footer credit stays fixed.

### v2.0.24
- **Performance**: lower memory/CPU use of the checker (~3× less RAM) and of the scraper (incremental deduplication, faster parsing).

### v2.0.23
- **Fix: dedicated port per category** — an account assigned to such a pool is refused on any other port.
- **Fix**: "Always online" pools no longer lose proxies after a connection failure.
- **Fix**: re-importing a dead or already assigned proxy reactivates it and moves it to the requested category.
- **`GET /api/v1/sub-user/usage-stat/get`** also returns `host`/`port`.

### v2.0.22
- **Priority countries for simulated IPs** (`ProxyPool.fakePriorityCountries`).

### v2.0.21
- **Unlimited simulated countries** and **rotating mode** for simulated IPs.

### v2.0.20
- **Simulated countries/IPs**: independent draw per country, and a "Regenerate simulated IPs" button.
- **Fix**: `GET /api/v1/common/category-stats?pool=` missed a pool whose name contained special spaces.

### v2.0.19
- **Fix**: simulated countries/IPs badge shown without "Always online".
- **Security — proxy engine**: constant-time password comparison.
- **Security — token in the URL**: `?token=` is no longer accepted on every protected route.

### v2.0.18
- **Fix**: failing proxies are no longer permanently deleted by a background task.
- **New**: permanently dead proxies are archived instead of deleted.
- **Missing audit log translations** added.

### v2.0.17
- **Simulated countries/IPs** work on any pool and add to the real figures.
- **Stronger scraper anti-spam**: strict IPv4 validation at every step.
- **Panel notifications** based on sonner.
- **Panel API performance**: new database indexes and aggregation on the database side.

### v2.0.16
- **"Always online" pools + simulated statistics**.
- **Fix**: bulk deletion of dead proxies no longer removes blacklisted ones.
- **Domain/port resolution** extended to the legacy API; **rotating format without session** added to sticky lists.
- **Panel**: active overrides listed in Settings; real `host:port` shown in "My proxies".

### v2.0.15
- **Wider dedicated port range**: `9000-9999`. Widen your own `docker-compose.yml` before redeploying if you customised it.
- **Dedicated domain** for pools and sub-users (display only).

### v2.0.14
- **Dedicated ports (pools & sub-users)** in addition to the shared port 990, enabled live without a restart.

### v2.0.13
- **Checker**: configurable timeout, automatic retry before declaring a proxy dead, latency and success counters filled in, **Test** button per proxy.
- **Legacy API**: `latency_ms` per proxy and new `GET /api/v1/common/category-stats?pool=<name>`.

### v2.0.12
- Scraper: limit of 50,000 entries per source (random sample), no more freezes on huge sources, `scraperMinPoolSize` setting.
- Scraper + Checker: an interval of 0 or empty no longer runs the loop continuously.

### v2.0.11
- **Proxy pools**: named categories (data centre, residential, mobile…) with a dedicated page, filters, and assignment to proxies, scraper sources and sub-users.

### v2.0.10
- **Scraper**: automatic protocol detection and HTML page parsing.
- **Official extensions**: the Extensions tab lists the free official add-ons.
- **Orders add-on v1.1.0**: automatic delivery of proxy accounts after payment.

### v2.0.9
- Private lists: more reliable upstream connections (complete CONNECT handshake, automatic protocol detection, sequential attempts).
- Fix: editing a proxy account from the panel; the footer shows the real version.

### v2.0.6
- Fix: four settings (BloumeChat webhook, dead proxies) were not saved.

### v2.0.5
- Checker, pool, users and sub-users: failure counter, filters, bulk actions, export, full CRUD.
- Webhooks: test button and new **BloumeChat** provider. API: translated response messages. Docker: fixed ports. New documentation pages.

### v2.0.4
- Fix: Prisma moved to `dependencies`.

### v2.0.3
- JWT secret generated automatically at first boot.

### v2.0.2
- Fix: `randomBytes` imported from `crypto`.

### v2.0.0 — Major rewrite
- Full migration to NestJS 10 + React 18 + Vite.
- Built-in TCP proxy engine, replacing the old Python architecture.
- Modular add-on system, modern React panel (Tailwind + shadcn), JWT authentication + legacy `/api/v1/*` API key.
- Setup wizard, full SMTP support, captcha (hCaptcha, reCAPTCHA, Turnstile, CAP), Discord and Slack webhooks.
- Automatic backups (local + S3), proxy health checker with real geolocation, French and English interface.

---

## v1.x (legacy)

Versions 1.x used a Python (FastAPI) architecture and a minimal React panel. The move to v2 is a complete rewrite — existing PostgreSQL data is compatible through Prisma.
