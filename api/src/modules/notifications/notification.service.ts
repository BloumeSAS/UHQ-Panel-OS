import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { SettingsService } from '../../config/settings.service';
import { PrismaService } from '../../database/prisma.service';
import { MailService } from '../mail/mail.service';
import { request } from 'undici';
import { createHmac, randomUUID } from 'node:crypto';

@Injectable()
export class NotificationService {
  private readonly logger = new Logger(NotificationService.name);
  private readonly proxyDeadCache = new Map<string, number>();
  private lastPoolLowAlert = 0;

  constructor(
    private readonly settings: SettingsService,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
  ) {
    // Pré-existant, repéré en vérifiant les autres caches mémoire clé→IP/URL
    // pendant l'investigation de la fuite anti-VPN (v2.4.38) : une entrée par
    // URL de proxy jamais purgée, sur un pool qui peut compter des centaines
    // de milliers de proxies avec un fort taux de renouvellement (scraper).
    // Même correctif que `RateLimiterService`/`VpnDetectionService.apiCache`.
    setInterval(() => this.sweepProxyDeadCache(), 60 * 60_000).unref();
  }

  /**
   * Webhook sortant générique (JSON signé HMAC-SHA256 dans `X-UHQ-Signature: sha256=<hex>`, `X-UHQ-Event`, `X-UHQ-Delivery`).
   * Best-effort : timeout 5 s, aucune relance, jamais bloquant. Événements : quota.exceeded, system.alert.
   * Ne contient jamais de secret ni de mot de passe.
   */
  async emitWebhook(event: string, data: Record<string, unknown>): Promise<void> {
    const url = this.settings.get('outgoingWebhookUrl');
    if (!url || !/^https?:\/\//i.test(url)) return;
    const body = JSON.stringify({ event, createdAt: new Date().toISOString(), data });
    const secret = this.settings.get('outgoingWebhookSecret');
    const headers: Record<string, string> = { 'content-type': 'application/json', 'x-uhq-event': event, 'x-uhq-delivery': randomUUID() };
    if (secret) headers['x-uhq-signature'] = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
    try {
      const res = await request(url, { method: 'POST', headers, body, headersTimeout: 5000, bodyTimeout: 5000 });
      await res.body.dump();
      if (res.statusCode >= 400) this.logger.warn(`Outgoing webhook ${event} → HTTP ${res.statusCode}`);
    } catch (err) {
      this.logger.warn(`Outgoing webhook ${event} failed: ${(err as Error).message}`);
    }
  }

  private sweepProxyDeadCache(): void {
    const cutoff = Date.now() - 60 * 60_000; // au-delà du cooldown, l'entrée ne sert plus à rien
    for (const [url, lastAlert] of this.proxyDeadCache) {
      if (lastAlert < cutoff) this.proxyDeadCache.delete(url);
    }
  }

  /**
   * Alerte connexion depuis une IP jamais vue pour ce compte (in-app +
   * e-mail si SMTP configuré). Appelé par `finishLogin()` uniquement quand
   * aucune session existante de cet utilisateur n'a cette IP — best-effort,
   * jamais bloquant pour le login lui-même.
   */
  async notifyNewLoginLocation(userId: string, email: string, ip: string, userAgent?: string): Promise<void> {
    await this.createInApp({
      userId,
      type: 'warning',
      title: '🌍 Nouvelle IP de connexion',
      message: `Connexion depuis une IP inconnue : ${ip}.`,
      link: '/profile',
    });
    if (this.mail.isConfigured()) {
      void this.mail.sendNewLoginLocationAlert(email, this.settings.get('siteName'), ip, userAgent);
    }
  }

  /** Alerte utilisation d'un code de récupération 2FA (in-app + e-mail). */
  async notifyRecoveryCodeUsed(userId: string, email: string, ip: string): Promise<void> {
    await this.createInApp({
      userId,
      type: 'warning',
      title: '🔑 Code de récupération 2FA utilisé',
      message: `Un code de récupération a été utilisé pour se connecter depuis ${ip}.`,
      link: '/profile',
    });
    if (this.mail.isConfigured()) {
      void this.mail.sendRecoveryCodeUsedAlert(email, this.settings.get('siteName'), ip);
    }
  }

  /**
   * Alerte bannissement automatique d'une IP par le moteur proxy (trop
   * d'échecs d'authentification en peu de temps) — in-app uniquement (admin
   * broadcast, `userId` absent), pas d'e-mail : ça peut arriver plusieurs
   * fois par jour sur un déploiement exposé, l'inbox suffit.
   */
  async notifyProxyAuthAutoBan(ip: string, failCount: number, windowSec: number, durationHours: number): Promise<void> {
    await this.createInApp({
      type: 'warning',
      title: '🚫 IP bannie automatiquement',
      message: `${ip} a été bannie ${durationHours}h après ${failCount} échecs d'authentification proxy en ${windowSec}s.`,
      link: '/banned-ips',
    });
  }

  /**
   * Alerte bannissement automatique d'une IP détectée VPN par l'option
   * "Anti-VPN" d'une pool — in-app uniquement, même raisonnement que
   * `notifyProxyAuthAutoBan` (peut se déclencher souvent, l'inbox suffit).
   */
  async notifyVpnAutoBan(ip: string, poolName: string, durationHours: number): Promise<void> {
    await this.createInApp({
      type: 'warning',
      title: '🛡️ IP bannie automatiquement (VPN)',
      message: `${ip} a été bannie ${durationHours}h — VPN détecté sur la pool "${poolName}" (anti-VPN activé).`,
      link: '/banned-ips',
    });
  }

  /** Purge quotidienne des notifications in-app plus vieilles que notificationRetentionDays. */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanupOldNotifications(): Promise<void> {
    try {
      const days = this.settings.getPositiveNumber('notificationRetentionDays') || 30;
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - days);
      const res = await this.prisma.notification.deleteMany({ where: { createdAt: { lt: cutoff } } });
      if (res.count > 0) {
        this.logger.log(`Purge Notification : ${res.count} ligne(s) de plus de ${days} jours supprimée(s).`);
      }
    } catch (e) {
      this.logger.error(`Échec de la purge Notification : ${e}`);
    }
  }

  /**
   * Crée une notification in-app dans la base de données.
   */
  async createInApp(entry: {
    userId?: string;
    type: 'info' | 'warning' | 'error' | 'success';
    title: string;
    message: string;
    link?: string;
  }) {
    try {
      await this.prisma.notification.create({
        data: {
          userId: entry.userId || null,
          type: entry.type,
          title: entry.title,
          message: entry.message,
          link: entry.link || null,
        },
      });
    } catch (err) {
      this.logger.error(`Failed to save in-app notification: ${err.message}`);
    }
  }

  /**
   * Send a general notification payload to enabled Discord & Slack webhooks.
   */
  private async dispatch(payloads: {
    discord: any;
    slack: any;
  }) {
    // Dispatch to Discord
    if (this.settings.getBool('discordAlertsEnabled')) {
      const url = this.settings.get('discordWebhookUrl');
      if (url) {
        try {
          const res = await request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payloads.discord),
          });
          if (res.statusCode >= 400) {
            this.logger.warn(`Discord webhook returned status ${res.statusCode}: ${await res.body.text()}`);
          } else await res.body.dump();
        } catch (err) {
          this.logger.error(`Failed to send Discord webhook alert: ${err.message}`);
        }
      }
    }

    // Dispatch to Slack
    if (this.settings.getBool('slackAlertsEnabled')) {
      const url = this.settings.get('slackWebhookUrl');
      if (url) {
        try {
          const res = await request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payloads.slack),
          });
          if (res.statusCode >= 400) {
            this.logger.warn(`Slack webhook returned status ${res.statusCode}: ${await res.body.text()}`);
          } else await res.body.dump();
        } catch (err) {
          this.logger.error(`Failed to send Slack webhook alert: ${err.message}`);
        }
      }
    }

    // Dispatch to BloumeChat (format Discord-compatible : content/username/avatar_url)
    if (this.settings.getBool('bloumechatAlertsEnabled')) {
      const url = this.settings.get('bloumechatWebhookUrl');
      if (url) {
        try {
          const res = await request(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ content: payloads.slack?.text ?? 'UHQ Panel OS', username: 'UHQ Panel OS Alerts' }),
          });
          if (res.statusCode >= 400) {
            this.logger.warn(`BloumeChat webhook returned status ${res.statusCode}: ${await res.body.text()}`);
          } else await res.body.dump();
        } catch (err) {
          this.logger.error(`Failed to send BloumeChat webhook alert: ${err.message}`);
        }
      }
    }
  }

  /**
   * Envoie un message de TEST sur le webhook choisi, en ignorant le flag
   * *AlertsEnabled (l'admin teste explicitement la config). Renvoie le statut
   * pour que le contrôleur puisse remonter une erreur claire.
   */
  async sendTestWebhook(target: 'discord' | 'slack' | 'bloumechat'): Promise<{ ok: boolean; status?: number; error?: string }> {
    const urlKey =
      target === 'discord'
        ? 'discordWebhookUrl'
        : target === 'slack'
          ? 'slackWebhookUrl'
          : 'bloumechatWebhookUrl';
    const url = this.settings.get(urlKey);
    if (!url) return { ok: false, error: 'not_configured' };

    const testText =
      'Ceci est un message de test envoyé depuis UHQ Panel OS. Votre webhook est correctement configuré.';
    let payload: any;
    if (target === 'discord') {
      payload = {
        username: 'UHQ Panel OS Alerts',
        embeds: [
          {
            title: '✅ Webhook de test',
            description: testText,
            color: 3066993, // Green
            timestamp: new Date().toISOString(),
          },
        ],
      };
    } else if (target === 'slack') {
      payload = {
        text: 'UHQ Panel OS — webhook de test',
        blocks: [
          {
            type: 'section',
            text: { type: 'mrkdwn', text: `:white_check_mark: ${testText}` },
          },
        ],
      };
    } else {
      // BloumeChat — format Discord-compatible (content / username / avatar_url)
      payload = { content: `✅ ${testText}`, username: 'UHQ Panel OS Alerts' };
    }

    try {
      const res = await request(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.statusCode >= 400) {
        const body = await res.body.text();
        this.logger.warn(`Test ${target} webhook returned status ${res.statusCode}: ${body}`);
        return { ok: false, status: res.statusCode, error: body.slice(0, 200) };
      }
      return { ok: true, status: res.statusCode };
    } catch (err: any) {
      this.logger.error(`Failed to send test ${target} webhook: ${err.message}`);
      return { ok: false, error: err.message };
    }
  }

  /**
   * Alert when a proxy is marked dead.
   * Deduped per URL: maximum once every 1 hour.
   */
  async notifyProxyDead(proxyUrl: string, error?: string): Promise<void> {
    const now = Date.now();
    const lastAlert = this.proxyDeadCache.get(proxyUrl) || 0;
    const cooldown = 60 * 60 * 1000; // 1 hour cooldown

    if (now - lastAlert < cooldown) {
      return; // Skip duplicate alert
    }
    this.proxyDeadCache.set(proxyUrl, now);

    this.logger.warn(`Proxy dead alert triggered for: ${proxyUrl.replace(/\/\/[^@/]*@/, '//***@')}`);

    const title = '🚨 Proxy Offline / Dead';
    const desc = `The backend proxy **${proxyUrl}** has failed health check verification.`;
    const reason = error || 'Connection timed out or returned invalid response';

    // PAS de notification in-app ici (volontaire) : avec un pool de plusieurs
    // dizaines de milliers de proxies gratuits/instables, même dédupliquée à
    // 1/heure/URL, cette alerte à elle seule a fait grossir la table
    // `Notification` à plusieurs Go en quelques semaines sans aucune purge.
    // Les webhooks Discord/Slack (si configurés) restent le canal d'alerte
    // pour cet événement — voir `notifyPoolLow` pour la vue d'ensemble du pool.

    const discordPayload = {
      username: 'UHQ Panel OS Alerts',
      embeds: [
        {
          title,
          description: desc,
          color: 16711680, // Red
          fields: [
            { name: 'Proxy URL', value: `\`${proxyUrl}\``, inline: false },
            { name: 'Failure Reason', value: reason, inline: false },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    };

    const slackPayload = {
      text: `Alert: Proxy offline - ${proxyUrl}`,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: '🚨 Proxy Offline / Dead', emoji: true },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `The proxy *${proxyUrl}* is no longer working.\n*Reason:* _${reason}_`,
          },
        },
      ],
    };

    await this.dispatch({ discord: discordPayload, slack: slackPayload });
  }

  /**
   * Morts d'un lot du checker : au-delà de quelques-uns, UN seul résumé. Avant, chaque proxy écrivait une ligne de journal et envoyait un
   * webhook — des dizaines de milliers en quelques heures (journaux illisibles, Discord/Slack bloquant l'adresse).
   */
  async notifyProxiesDead(urls: string[], reason: string): Promise<void> {
    const now = Date.now();
    const fresh = urls.filter((u) => now - (this.proxyDeadCache.get(u) || 0) >= 60 * 60 * 1000);
    if (fresh.length <= 5) {
      for (const u of fresh) await this.notifyProxyDead(u, reason);
      return;
    }
    for (const u of fresh) this.proxyDeadCache.set(u, now);
    const text = `${fresh.length} proxies hors ligne (${reason})`;
    this.logger.warn(text);
    await this.dispatch({
      discord: { username: 'UHQ Panel OS Alerts', embeds: [{ title: '🚨 Proxies Offline', description: text, color: 16711680, timestamp: new Date().toISOString() }] },
      slack: { text },
    });
  }

  /**
   * Notify that a scraper cycle was manually triggered from the panel.
   */
  async notifyScraperRun(triggeredBy?: string): Promise<void> {
    await this.createInApp({
      type: 'info',
      title: '🔄 Scraper Démarré',
      message: triggeredBy
        ? `Un cycle de scraping a été déclenché manuellement par ${triggeredBy}.`
        : 'Un cycle de scraping a été déclenché manuellement.',
      link: '/scraper',
    });
  }

  /**
   * Alert when the working-proxy percentage of the pool drops below the
   * configured threshold. Deduped: maximum once per hour.
   */
  async notifyPoolLow(healthPct: number, working: number, total: number, thresholdPct: number): Promise<void> {
    const now = Date.now();
    const cooldown = 60 * 60 * 1000;
    if (now - this.lastPoolLowAlert < cooldown) return;
    this.lastPoolLowAlert = now;

    this.logger.warn(`Pool low alert: ${healthPct.toFixed(1)}% (${working}/${total}) < ${thresholdPct}%`);

    await this.createInApp({
      type: 'warning',
      title: '⚠️ Pool de Proxies Faible',
      message: `Le pool de proxies fonctionnels est descendu à ${healthPct.toFixed(1)}% (${working}/${total}), sous le seuil de ${thresholdPct}%.`,
      link: '/pool',
    });

    const discordPayload = {
      username: 'UHQ Panel OS Alerts',
      embeds: [
        {
          title: '⚠️ Proxy Pool Below Threshold',
          description: `The working-proxy pool dropped to **${healthPct.toFixed(1)}%** (${working}/${total}), below the configured **${thresholdPct}%** threshold.`,
          color: 16753920,
          timestamp: new Date().toISOString(),
        },
      ],
    };
    const slackPayload = {
      text: `Pool low: ${healthPct.toFixed(1)}% (${working}/${total}) < ${thresholdPct}%`,
      blocks: [
        {
          type: 'section',
          text: { type: 'mrkdwn', text: `:warning: Pool de proxies faible : *${healthPct.toFixed(1)}%* (${working}/${total}), sous le seuil de *${thresholdPct}%*.` },
        },
      ],
    };
    await this.dispatch({ discord: discordPayload, slack: slackPayload });
  }

  /**
   * Alerte de surveillance (moteur/base/disque/sauvegardes) : cloche + Discord/Slack/BloumeChat + e-mail des admins.
   * La déduplication (2 échecs de suite, rappel 6 h, message « rétabli ») est faite par l'appelant (HealthWatchService).
   */
  async notifySystemAlert(entry: {
    id: string;
    severity: 'critical' | 'warning' | 'recovered';
    title: string;
    message: string;
    link?: string;
  }): Promise<void> {
    this.logger.warn(`[alerte ${entry.id}] ${entry.title} — ${entry.message}`);
    void this.emitWebhook('system.alert', { id: entry.id, severity: entry.severity, title: entry.title, message: entry.message });
    // La cloche est écrite en base : silencieusement ignorée si la base est justement la panne.
    await this.createInApp({
      type: entry.severity === 'critical' ? 'error' : entry.severity === 'warning' ? 'warning' : 'success',
      title: entry.title,
      message: entry.message,
      link: entry.link,
    });
    const color = entry.severity === 'critical' ? 15158332 : entry.severity === 'warning' ? 16753920 : 3066993;
    await this.dispatch({
      discord: {
        username: 'UHQ Panel OS Alerts',
        embeds: [{ title: entry.title, description: entry.message, color, timestamp: new Date().toISOString() }],
      },
      slack: { text: `${entry.title}\n${entry.message}` },
    }).catch(() => undefined);
    try {
      if (this.mail.isConfigured()) {
        const admins = await this.prisma.panelUser.findMany({ where: { role: 'ADMIN', isActive: true }, select: { email: true } });
        const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string);
        for (const a of admins) {
          await this.mail.sendAdminAlert(a.email, entry.title, entry.message);
        }
      }
    } catch {
      /* base indisponible ou SMTP en panne : les autres canaux ont déjà été tentés */
    }
  }

  /**
   * Alert when a new panel user is created.
   */
  async notifyUserCreated(email: string, role: string): Promise<void> {
    const title = '👤 New User Registered';
    const desc = `A new user account has been registered or created on UHQ Panel OS.`;

    // Save in-app notification
    await this.createInApp({
      type: 'info',
      title: '👤 Nouvel Utilisateur',
      message: `L'utilisateur ${email} a créé un compte (${role}).`,
      link: '/users',
    });

    const discordPayload = {
      username: 'UHQ Panel OS Alerts',
      embeds: [
        {
          title,
          description: desc,
          color: 3447003, // Blue
          fields: [
            { name: 'Email Address', value: email, inline: true },
            { name: 'Account Role', value: `\`${role}\``, inline: true },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    };

    const slackPayload = {
      text: `New user created: ${email} (${role})`,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: '👤 New User Created', emoji: true },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `A new account was created:\n*Email:* ${email}\n*Role:* \`${role}\``,
          },
        },
      ],
    };

    await this.dispatch({ discord: discordPayload, slack: slackPayload });
  }

  /**
   * Alert when a proxy client account exceeds its allocated usage quota.
   */
  async notifyQuotaExceeded(username: string, usedGb: number, totalGb: number): Promise<void> {
    void this.emitWebhook('quota.exceeded', { username, usedGb, totalGb });
    const title = '⚠️ Proxy Quota Exceeded';
    const desc = `The user proxy account **${username}** has exceeded its allowed traffic quota.`;

    // Try to find the owner of this proxy account to target them
    let ownerId: string | undefined;
    try {
      const p = await this.prisma.userProxy.findUnique({
        where: { username },
        select: { ownerId: true },
      });
      if (p?.ownerId) ownerId = p.ownerId;
    } catch {}

    // Save user in-app notification if owner exists
    if (ownerId) {
      await this.createInApp({
        userId: ownerId,
        type: 'warning',
        title: '⚠️ Quota Dépassé',
        message: `Votre compte proxy ${username} a dépassé sa limite de trafic (${usedGb.toFixed(3)} Go / ${totalGb.toFixed(3)} Go).`,
        link: '/',
      });
    }

    // Save admin in-app notification
    await this.createInApp({
      type: 'warning',
      title: '⚠️ Quota Dépassé (Admin)',
      message: `Le compte proxy ${username} a dépassé son quota (${usedGb.toFixed(3)} Go / ${totalGb.toFixed(3)} Go).`,
      link: '/subusers',
    });

    const discordPayload = {
      username: 'UHQ Panel OS Alerts',
      embeds: [
        {
          title,
          description: desc,
          color: 16753920, // Orange
          fields: [
            { name: 'Username', value: `\`${username}\``, inline: true },
            { name: 'Traffic Usage', value: `${usedGb.toFixed(3)} GB / ${totalGb.toFixed(3)} GB`, inline: true },
          ],
          timestamp: new Date().toISOString(),
        },
      ],
    };

    const slackPayload = {
      text: `Quota Exceeded: ${username} (${usedGb.toFixed(3)} GB / ${totalGb.toFixed(3)} GB)`,
      blocks: [
        {
          type: 'header',
          text: { type: 'plain_text', text: '⚠️ Traffic Quota Exceeded', emoji: true },
        },
        {
          type: 'section',
          text: {
            type: 'mrkdwn',
            text: `The proxy credentials *${username}* have crossed their traffic limit.\n*Usage:* ${usedGb.toFixed(3)} GB of ${totalGb.toFixed(3)} GB`,
          },
        },
      ],
    };

    await this.dispatch({ discord: discordPayload, slack: slackPayload });
  }
}
