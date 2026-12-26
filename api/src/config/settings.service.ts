import { Injectable, Logger, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { randomString } from '../common/utils/proxy-format';

/**
 * Clés de configuration éditables depuis le panel admin.
 * Chaque clé a une valeur par défaut et, optionnellement, une variable d'env
 * de repli (utilisée tant qu'aucune valeur n'est écrite en base).
 *
 * Les valeurs d'infra critiques (DATABASE_URL, PROXY_PORT, API_PORT) ne sont
 * PAS gérées ici : elles restent env-only.
 */
export const SETTING_DEFS = {
  siteName: { def: 'UHQ Panel OS by Bloume.fr', env: undefined, secret: false },
  /** Description publique (moteurs de recherche, aperçu des liens partagés). Vide = phrase par défaut. */
  siteDescription: { def: '', env: undefined, secret: false },
  logoUrl: { def: '/static/logo.png', env: undefined, secret: false },
  registrationEnabled: { def: 'false', env: undefined, secret: false },
  defaultLang: { def: 'fr', env: undefined, secret: false },
  // URL JSON renvoyant { "version": "x.y.z" } pour la vérification de MAJ.
  // Vide = utilisation automatique des releases GitHub officielles.
  updateCheckUrl: { def: '', env: 'UPDATE_CHECK_URL', secret: false },
  // Mise à jour automatique : webhook de déploiement (ex. Coolify « Deploy Webhook »).
  updateWebhookUrl: { def: '', env: 'UPDATE_WEBHOOK_URL', secret: false },
  updateWebhookToken: { def: '', env: 'UPDATE_WEBHOOK_TOKEN', secret: true },
  updateWebhookMethod: { def: 'GET', env: undefined, secret: false },
  updateWebhookAuthHeader: { def: 'Authorization', env: undefined, secret: false },
  updateWebhookAuthScheme: { def: 'Bearer', env: undefined, secret: false },
  updateWebhookBody: { def: '', env: undefined, secret: false },
  updateWebhookHeaders: { def: '', env: undefined, secret: false },
  updateWebhookPreset: { def: 'coolify', env: undefined, secret: false },
  publicProxyHost: { def: 'prx.uhq.monster', env: 'PUBLIC_PROXY_HOST', secret: false },
  publicProxyPort: { def: '990', env: 'PUBLIC_PROXY_PORT', secret: false },
  proxyTimeout: { def: '3', env: 'PROXY_TIMEOUT', secret: false },
  proxyRacingTimeout: { def: '1.5', env: 'PROXY_RACING_TIMEOUT', secret: false },
  // Ferme un tunnel client↔upstream sans AUCUNE donnée échangée dans ce délai
  // (s). Sans ça, un client qui disparaît sans FIN/RST propre (PC éteint
  // brutalement, réseau qui tombe) laisse le socket ouvert côté Node
  // indéfiniment — observé en prod : des threads restés "actifs" plus d'un
  // jour après extinction du poste client.
  connectionIdleTimeout: { def: '600', env: 'CONNECTION_IDLE_TIMEOUT', secret: false },
  scrapeInterval: { def: '3600', env: 'SCRAPE_INTERVAL', secret: false },
  // Adaptive scaling : si le pool de proxies fonctionnels tombe sous ce seuil,
  // un rescrape anticipé est déclenché (toutes les 60s) au lieu d'attendre
  // `scrapeInterval`. Mettre une petite valeur si votre déploiement a
  // naturellement peu de proxies, sinon ça boucle en permanence.
  scraperMinPoolSize: { def: '5000', env: 'SCRAPER_MIN_POOL_SIZE', secret: false },
  proxyCheckInterval: { def: '900', env: 'PROXY_CHECK_INTERVAL', secret: false },
  // Rétention (jours) de l'historique horaire de consommation (ProxyUsageHourly)
  // et de l'historique des cycles checker/scraper (JobRun) — addon Analyse.
  usageHourlyRetentionDays: { def: '90', env: undefined, secret: false },
  jobRunRetentionDays: { def: '90', env: undefined, secret: false },
  geoResolveInterval: { def: '600', env: 'GEO_RESOLVE_INTERVAL', secret: false },
  checkerConcurrency: { def: '500', env: 'CHECKER_CONCURRENCY', secret: false },
  // Délai max (s) accordé à un proxy pour le health-check (connect + handshake).
  // Trop bas = faux négatifs sur les proxies lents (résidentiels, longue distance).
  checkerTimeout: { def: '5', env: 'CHECKER_TIMEOUT', secret: false },
  skipDeadProxies: { def: 'true', env: undefined, secret: false },
  deadProxyMaxRetries: { def: '3', env: undefined, secret: false },
  // Si désactivé, le checker reste inerte au démarrage du conteneur — un
  // "Démarrer" manuel (page Checker) ou un simple "Lancer un cycle" reste
  // toujours possible. Utile pour un déploiement où l'admin veut valider la
  // config (settings, pools) avant de lancer 150k vérifications.
  checkerAutoStartEnabled: { def: 'true', env: undefined, secret: false },
  // Pendant du réglage checker ci-dessus, côté scraper — jusqu'ici la boucle
  // de scraping démarrait TOUJOURS 30s après le boot sans réglage possible.
  scraperAutoStartEnabled: { def: 'true', env: undefined, secret: false },
  // Priorise les proxies au pays inconnu (jamais vérifié avec succès, ou
  // probe pays échouée) en tête de chaque cycle — utile après un import en
  // masse pour résorber rapidement le "Unknown" affiché dans Pool/Analytics.
  checkerPrioritizeUnknownCountry: { def: 'false', env: undefined, secret: false },
  // Purge automatique du pool à la fin de chaque cycle du checker : `off` (défaut, rien n'est supprimé),
  // `archived` (morts définitifs : failCount >= deadProxyMaxRetries) ou `ko` (tout proxy confirmé KO).
  deadProxyPurge: { def: 'off', env: undefined, secret: false },
  // La purge ne touche les proxies importés à la main (provider Manual, souvent payants) que si activé.
  deadProxyPurgeManual: { def: 'false', env: undefined, secret: false },
  // Rétention de la table AuditLog (mois) — contrairement au ring buffer de
  // logs (2000 entrées) et aux fichiers (30 jours), cette table grossissait
  // indéfiniment. Nettoyage quotidien via AuditService.
  auditLogRetentionMonths: { def: '12', env: undefined, secret: false },
  // Rétention des notifications in-app (jours) — même constat que l'audit
  // log : aucune purge n'existait, une seule catégorie (proxy hors ligne, sur
  // un pool de dizaines de milliers d'entrées) a fait grossir la table à
  // plusieurs Go. Nettoyage quotidien via NotificationsCleanupService.
  notificationRetentionDays: { def: '30', env: undefined, secret: false },
  // Bloque l'accès aux pages admin tant que la 2FA n'est pas activée sur le
  // compte (ne bloque PAS le login lui-même — sinon un admin sans 2FA
  // n'aurait plus aucun moyen d'entrer pour l'activer). Voir finishLogin().
  require2faForAdmins: { def: 'false', env: undefined, secret: false },
  // Fait confiance à l'en-tête CF-Connecting-IP (Cloudflare) pour l'IP client
  // (rate-limit login, journal d'audit…) — à activer UNIQUEMENT si l'origine
  // est réellement injoignable autrement que via Cloudflare (règle firewall
  // dédiée), sinon un client peut falsifier son IP en frappant l'origine en
  // direct. Désactivé par défaut (cf. common/utils/client-ip.ts).
  trustCloudflareIps: { def: 'false', env: undefined, secret: false },
  // Rétention des snapshots historiques (jours) — santé du pool et trafic.
  // Était fixée en dur à 7 jours ; configurable pour les déploiements qui
  // veulent garder plus d'historique (Analytics).
  poolHealthSnapshotRetentionDays: { def: '7', env: undefined, secret: false },
  trafficSnapshotRetentionDays: { def: '7', env: undefined, secret: false },
  // Anti-brute-force sur le moteur proxy (port 990) — contrairement à
  // /auth/login (panel), l'authentification Basic-Auth du proxy n'avait
  // aucune protection : une IP pouvait enchaîner des échecs d'auth sans
  // aucune limite (observé en prod : 6-7 échecs à la même seconde depuis une
  // IP). Au-delà du seuil, l'IP est bannie automatiquement (même mécanisme
  // que le bannissement manuel — IP bannies), pour une durée limitée.
  proxyAuthAutoBanEnabled: { def: 'true', env: undefined, secret: false },
  proxyAuthFailBanThreshold: { def: '15', env: undefined, secret: false },
  proxyAuthFailBanWindowSec: { def: '60', env: undefined, secret: false },
  proxyAuthAutoBanDurationHours: { def: '24', env: undefined, secret: false },
  // Anti-VPN par pool (ProxyPool.antiVpnEnabled) — durée du ban déclenché par
  // une détection VPN, configurable séparément du ban anti-brute-force
  // ci-dessus (déclencheur différent : une seule détection positive suffit,
  // pas un seuil de tentatives). `vpnCheckProvider` choisit le service
  // interrogé par VpnDetectionService : `proxycheck` (défaut) ou
  // `vpndetection`, chacun avec sa clé optionnelle, pour qu'un changement
  // de service n'envoie jamais la clé de l'un à l'autre. `vpnCheckApiKey`
  // (proxycheck.io) : sans elle, quota gratuit réduit ; une clé gratuite
  // l'augmente. `vpnDetectionApiKey` (VPNDetection) : sans elle, réponse
  // sans le flag VPN ; une clé gratuite le fournit
  // (https://vpndetection.io/terms, https://vpndetection.io/privacy).
  vpnBanDurationHours: { def: '24', env: undefined, secret: false },
  vpnCheckProvider: { def: 'proxycheck', env: undefined, secret: false },
  // Catégories bloquées par l'anti-VPN (liste séparée par des virgules parmi vpn, proxy, tor, datacenter). Défaut = tout (comportement historique).
  vpnBlockTypes: { def: 'vpn,proxy,tor,datacenter', env: undefined, secret: false },
  // Couche GRATUITE locale (listes CIDR en arbre radix + MaxMind GeoLite2), utilisable en plus du service choisi ; `vpnCheckProvider=local` = seule couche.
  vpnLocalLists: { def: 'false', env: undefined, secret: false },
  // Listes de plages personnalisées : une ligne « vpn|https://… » (types : vpn, datacenter, tor, proxy). Vide = listes publiques par défaut.
  vpnCidrSources: { def: '', env: undefined, secret: false },
  // Quota des services (JSON {"proxycheck":{"limit":1000,"period":"day"}}, limit 0 = illimité). Vide = limites publiques par défaut du service.
  vpnCheckQuota: { def: '{}', env: undefined, secret: false },
  vpnCheckApiKey: { def: '', env: undefined, secret: true },
  vpnDetectionApiKey: { def: '', env: undefined, secret: true },
  // IP2Location.io : sans clé, 1 000 requêtes par jour ; une clé gratuite en donne 50 000 par mois.
  ip2locationApiKey: { def: '', env: undefined, secret: true },
  // Pays des proxies scrapés : `ip-api` (défaut, sans clé) ou `internetdata`, dont les lots demandent la clé d'un forfait
  // payant.
  geoProvider: { def: 'ip-api', env: undefined, secret: false },
  internetdataApiKey: { def: '', env: undefined, secret: true },
  scraperProxy: { def: '', env: 'SCRAPER_PROXY', secret: true },
  groqApiKey: { def: '', env: 'GROQ_API_KEY', secret: true },
  // Clé API de l'API legacy /api/v1 — générée au setup, régénérable depuis le panel.
  apiKey: { def: '', env: 'ADMIN_PASSWORD', secret: true },
  // ── SMTP ────────────────────────────────────────────────────────────────────
  smtpHost: { def: '', env: 'SMTP_HOST', secret: false },
  smtpPort: { def: '587', env: 'SMTP_PORT', secret: false },
  smtpUser: { def: '', env: 'SMTP_USER', secret: false },
  smtpPass: { def: '', env: 'SMTP_PASS', secret: true },
  smtpFrom: { def: '', env: 'SMTP_FROM', secret: false },
  smtpSecure: { def: 'false', env: 'SMTP_SECURE', secret: false },
  // Notifications e-mail
  emailOnRegister: { def: 'false', env: undefined, secret: false },
  emailOnLogin: { def: 'false', env: undefined, secret: false },
  // Modèles d'e-mails : surcharges JSON par modèle (activation, sujet, texte) + habillage commun (nom/logo du site repris tels quels).
  emailTemplates: { def: '', env: undefined, secret: false },
  emailHeaderText: { def: '', env: undefined, secret: false },
  emailFooterText: { def: '', env: undefined, secret: false },
  emailLanguage: { def: 'fr', env: undefined, secret: false },
  emailResetEnabled: { def: 'false', env: undefined, secret: false },
  // Rapports automatiques
  smtpReportsEnabled: { def: 'false', env: undefined, secret: false },
  smtpReportEmail: { def: '', env: undefined, secret: false },
  smtpReportFrequency: { def: 'daily', env: undefined, secret: false },
  // ── Captcha ─────────────────────────────────────────────────────────────────
  // Provider : none | hcaptcha | recaptcha | turnstile | cap
  captchaProvider: { def: 'none', env: undefined, secret: false },
  captchaSiteKey: { def: '', env: undefined, secret: false },
  captchaSecretKey: { def: '', env: undefined, secret: true },
  // CAP seulement : URL de base de l'instance (ex. https://cap.trycap.dev)
  captchaCapEndpoint: { def: '', env: undefined, secret: false },
  // ── Maintenance Mode ────────────────────────────────────────────────────────
  maintenanceModeEnabled: { def: 'false', env: undefined, secret: false },
  // URL publique du panel (liens e-mail). Vide = https://<publicProxyHost>.
  panelUrl: { def: '', env: 'PANEL_URL', secret: false },
  // Autorise les proxies amont du pool PARTAGÉ sur des adresses privées (RFC 1918). Loopback / lien-local : toujours refusés.
  vpnMaxTunnels: { def: '100', env: 'VPN_MAX_TUNNELS', secret: false },
  // Configurations VPN conservées au maximum (0 = sans limite) : au-delà, les moins utiles sont supprimées (modules/vpn/stock.ts).
  vpnMaxStored: { def: '50000', env: 'VPN_MAX_STORED', secret: false },
  vpnRotateMinutes: { def: '10', env: 'VPN_ROTATE_MINUTES', secret: false },
  vpnRotatePercent: { def: '34', env: 'VPN_ROTATE_PERCENT', secret: false },
  // sing-box (V2Ray, WireGuard…) : nombre de tunnels par processus (1 = un processus par tunnel). Un processus Go coûte ~25 Mo au repos.
  vpnShardSize: { def: '50', env: 'VPN_SHARD_SIZE', secret: false },
  vpnSources: { def: '[]', env: undefined, secret: false },
  allowPrivateUpstreams: { def: 'false', env: 'ALLOW_PRIVATE_UPSTREAMS', secret: false },
  // Alertes e-mail/cloche aux propriétaires de comptes (quota 80/100 %, expiration).
  customerAlertsEnabled: { def: 'true', env: undefined, secret: false },
  // Options facultatives dans l'identifiant proxy (`compte-country-fr-session-x-ttl-600`) — ne changent rien pour les identifiants classiques.
  usernameOptionsEnabled: { def: 'true', env: undefined, secret: false },
  // Surveillance : alertes moteur/base/disque/sauvegardes + heartbeat externe (URL appelée chaque minute si tout va bien).
  healthAlertsEnabled: { def: 'true', env: undefined, secret: false },
  heartbeatUrl: { def: '', env: 'HEARTBEAT_URL', secret: false },
  // Page d'état publique (/status) — désactivée par défaut.
  statusPageEnabled: { def: 'false', env: undefined, secret: false },
  statusPageMessage: { def: '', env: undefined, secret: false },
  // ── Discord / Slack / BloumeChat Webhooks ──────────────────────────────────
  discordWebhookUrl: { def: '', env: undefined, secret: true },
  discordAlertsEnabled: { def: 'false', env: undefined, secret: false },
  slackWebhookUrl: { def: '', env: undefined, secret: true },
  slackAlertsEnabled: { def: 'false', env: undefined, secret: false },
  bloumechatWebhookUrl: { def: '', env: undefined, secret: true },
  outgoingWebhookUrl: { def: '', env: undefined, secret: true },
  outgoingWebhookSecret: { def: '', env: undefined, secret: true },
  bloumechatAlertsEnabled: { def: 'false', env: undefined, secret: false },
  // ── Database Backups ────────────────────────────────────────────────────────
  backupDatabaseEnabled: { def: 'false', env: undefined, secret: false },
  backupIntervalCron: { def: '0 0 * * *', env: undefined, secret: false },
  backupStorageType: { def: 'local', env: undefined, secret: false },
  backupLocalPath: { def: './data/backups', env: undefined, secret: false },
  backupS3Endpoint: { def: '', env: undefined, secret: false },
  backupS3Bucket: { def: '', env: undefined, secret: false },
  backupS3AccessKey: { def: '', env: undefined, secret: false },
  backupS3SecretKey: { def: '', env: undefined, secret: true },
  backupS3Region: { def: 'us-east-1', env: undefined, secret: false },
  // ── Invitations ─────────────────────────────────────────────────────────────
  invitationsEnabled: { def: 'false', env: undefined, secret: false },
  // ── Thème (tweakcn-style) ───────────────────────────────────────────────────
  // JSON stringifié : { light: Record<cssVar, "H S% L%">, dark: Record<...> }.
  // Vide = thème par défaut codé en dur dans index.css (aucune régression).
  themeColors: { def: '', env: undefined, secret: false },
  // ── Alerte seuil pool ───────────────────────────────────────────────────────
  poolLowAlertEnabled: { def: 'false', env: undefined, secret: false },
  poolLowThresholdPct: { def: '20', env: undefined, secret: false },
} as const;

export type SettingKey = keyof typeof SETTING_DEFS;

/** Masque affiché à la place d'un secret en lecture API. */
export const SECRET_MASK = '••••••••';

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);
  private cache = new Map<string, string>();
  /** Vrai seulement si le cache a été lu depuis la base (sinon les valeurs sont des défauts, pas la réalité). */
  private loaded = false;

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  /** Les réglages ont-ils été lus depuis la base (sinon ce sont des valeurs par défaut) ? */
  isLoaded(): boolean {
    return this.loaded;
  }

  /** Recharge tout le cache depuis la base. */
  async reload(): Promise<void> {
    try {
      const rows = await this.prisma.setting.findMany();
      this.cache = new Map(rows.map((r) => [r.key, r.value]));
      this.loaded = true;
      this.logger.log(`Loaded ${rows.length} settings from DB.`);
    } catch (e) {
      this.logger.warn(`Could not load settings (DB not ready?): ${e}`);
    }
  }

  /**
   * Résout une valeur : cache DB → variable d'env de repli → défaut.
   * Synchrone : repose sur le cache préchargé (rafraîchi à chaque `set`).
   */
  get(key: SettingKey): string {
    if (this.cache.has(key)) return this.cache.get(key)!;
    const def = SETTING_DEFS[key];
    if (def.env && process.env[def.env] != null && process.env[def.env] !== '') {
      return process.env[def.env] as string;
    }
    return def.def;
  }

  getNumber(key: SettingKey): number {
    const n = Number(this.get(key));
    return Number.isFinite(n) ? n : Number(SETTING_DEFS[key].def);
  }

  /**
   * Comme `getNumber`, mais retombe sur le défaut si la valeur n'est pas
   * strictement positive. Indispensable pour les intervalles qui pilotent une
   * boucle `setTimeout` : `0`/vide/négatif y produirait une pause nulle et
   * donc une boucle quasi infinie au lieu de respecter l'intervalle configuré.
   */
  getPositiveNumber(key: SettingKey): number {
    const n = this.getNumber(key);
    return n > 0 ? n : Number(SETTING_DEFS[key].def);
  }

  getBool(key: SettingKey): boolean {
    return this.get(key).toLowerCase() === 'true';
  }

  /** Écrit une valeur en base et rafraîchit le cache. */
  async set(key: SettingKey, value: string): Promise<void> {
    await this.prisma.setting.upsert({
      where: { key },
      create: { key, value },
      update: { value },
    });
    this.cache.set(key, value);
  }

  async setMany(values: Partial<Record<SettingKey, string>>): Promise<void> {
    for (const [k, v] of Object.entries(values)) {
      if (v === undefined) continue;
      await this.set(k as SettingKey, v);
    }
  }

  /** Génère une nouvelle clé API (32 car.), la persiste et la renvoie. */
  async regenerateApiKey(): Promise<string> {
    const key = randomString(32);
    await this.set('apiKey', key);
    return key;
  }

  /** Garantit l'existence d'une clé API (génère au 1er besoin). Renvoie la clé. */
  async ensureApiKey(): Promise<string> {
    // Cache jamais lu depuis la base (base injoignable au démarrage) : on NE génère
    // surtout pas de clé — elle écraserait celle qui est réellement en base.
    if (!this.loaded) await this.reload();
    if (!this.loaded) throw new ServiceUnavailableException('Base de données indisponible');
    const existing = this.get('apiKey');
    if (existing) return existing;
    return this.regenerateApiKey();
  }

  /**
   * Toutes les clés résolues, secrets masqués (présents) ou vides.
   * `_<key>Set` indique si un secret a une valeur, sans la révéler.
   */
  getAllMasked(): Record<string, string | boolean> {
    const out: Record<string, string | boolean> = {};
    for (const key of Object.keys(SETTING_DEFS) as SettingKey[]) {
      if (key === 'updateCheckUrl') continue;
      const def = SETTING_DEFS[key];
      const raw = this.get(key);
      if (def.secret) {
        out[key] = raw ? SECRET_MASK : '';
        out[`${key}Set`] = !!raw;
      } else {
        out[key] = raw;
      }
    }
    return out;
  }
}
