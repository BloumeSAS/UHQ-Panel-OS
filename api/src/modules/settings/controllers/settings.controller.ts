import { BadRequestException, Body, Controller, Get, Post, Put, UnauthorizedException, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import * as bcrypt from 'bcryptjs';
import { request } from 'undici';
import { anyColorToHslTriplet } from '../../../common/utils/color-convert';
import { THEME_VAR_KEYS } from '../../../common/utils/theme-vars';
import { JwtAuthGuard } from '../../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { extractSettings } from '../../../common/utils/settings-import';
import { Roles } from '../../../common/decorators/roles.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { JwtUser } from '../../../common/guards/jwt-auth.guard';
import { SettingsService, SETTING_DEFS, SECRET_MASK } from '../../../config/settings.service';
import { PrismaService } from '../../../database/prisma.service';
import { UpdateSettingsDto, SmtpTestDto, WebhookTestDto, RevealSettingDto, REVEALABLE_SECRETS } from '../../../common/dto/panel.dto';
import { MailService } from '../../mail/mail.service';
import { NotificationService } from '../../notifications/notification.service';
import { t } from '../../../common/utils/i18n';
import { AuditService } from '../../audit/audit.service';
import { BackupService } from '../../backup/backup.service';

@ApiTags('panel-settings')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/panel/settings')
export class PanelSettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly notifications: NotificationService,
    private readonly auditService: AuditService,
    private readonly backupService: BackupService,
  ) {}

  /** Toutes les clés résolues, secrets masqués. */
  @Get()
  get() {
    return { status: 'success', data: this.settings.getAllMasked() };
  }

  /**
   * Met à jour les clés fournies. Pour les secrets, une valeur vide / le masque
   * est ignorée (on ne réécrase jamais un secret par accident).
   */
  @Put()
  async update(@Body() dto: UpdateSettingsDto, @CurrentUser() me: JwtUser) {
    // Construit sans écriture dynamique de propriété (Object.fromEntries crée des propriétés PROPRES, même pour « __proto__ »).
    const patch: Record<string, string> = Object.fromEntries(
      Object.entries(dto)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, typeof v === 'boolean' ? (v ? 'true' : 'false') : String(v)]),
    );
    // La clé API n'est jamais modifiée via cet endpoint (cf. /api-key/*).
    delete (patch as any).apiKey;
    // L'URL de mise à jour ne peut pas être modifiée depuis le panel.
    delete (patch as any).updateCheckUrl;
    // Ne pas écraser un secret avec une valeur vide ou le masque.
    for (const secret of REVEALABLE_SECRETS) {
      const val = patch[secret];
      if (val !== undefined && (val.trim() === '' || /^•+$/.test(val))) {
        delete patch[secret];
      }
    }
    // Diff avant/après par clé pour l'historique (Audit). Les secrets ne sont
    // jamais consignés en clair — seul un marqueur "modifié" est gardé.
    const changes = Object.keys(patch).map((key) => {
      const isSecret = (SETTING_DEFS as any)[key]?.secret;
      const from = isSecret ? (this.settings.get(key as any) ? SECRET_MASK : '') : this.settings.get(key as any);
      const to = isSecret ? SECRET_MASK : patch[key];
      return { key, from, to };
    });

    await this.settings.setMany(patch as any);
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'settings.update', details: { keys: Object.keys(patch), changes } })
      .catch(() => undefined);

    // Le cron de sauvegarde BDD est planifié une seule fois au boot — sans ce
    // reschedule, activer "Sauvegarde auto BDD" (ou changer l'expression cron
    // / le stockage) depuis le panel n'avait jamais d'effet avant un redémarrage
    // complet du conteneur.
    if (Object.keys(patch).some((k) => k.startsWith('backup'))) {
      this.backupService.reschedule();
    }

    return { status: 'success', data: this.settings.getAllMasked() };
  }

  /**
   * Révèle la valeur en clair d'un secret masqué (proxy de secours, clé Groq,
   * mot de passe SMTP…), après confirmation du mot de passe du compte panel
   * courant. Les secrets ne sont JAMAIS renvoyés en clair par GET /settings —
   * c'est la seule voie pour les consulter une fois saisis.
   */
  @Post('reveal')
  async reveal(@CurrentUser() me: JwtUser, @Body() dto: RevealSettingDto) {
    const user = await this.prisma.panelUser.findUnique({ where: { id: me.id } });
    if (!user || !(await bcrypt.compare(dto.password, user.passwordHash))) {
      throw new UnauthorizedException(t('errors.invalidPassword'));
    }
    return { status: 'success', value: this.settings.get(dto.key as any) };
  }

  /** Révèle la clé API courante (admin) — pour copie/usage. La génère si absente. */
  @Get('api-key')
  async getApiKey() {
    return { status: 'success', apiKey: await this.settings.ensureApiKey() };
  }

  /** Régénère la clé API (invalide l'ancienne) et renvoie la nouvelle. */
  @Post('api-key/regenerate')
  async regenerateApiKey(@CurrentUser() me: JwtUser) {
    const apiKey = await this.settings.regenerateApiKey();
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'apikey.regenerate' })
      .catch(() => undefined);
    return { status: 'success', apiKey };
  }

  /** Envoie un e-mail de test à l'adresse fournie pour vérifier la config SMTP. */
  @Post('smtp/test')
  async testSmtp(@Body() body: SmtpTestDto) {
    if (!body.email) return { status: 'error', message: t('info.emailRequired') };
    const ok = await this.mail.sendTest(body.email, this.settings.get('siteName'));
    return ok
      ? { status: 'success', message: t('info.smtpTestSent') }
      : { status: 'error', message: t('info.smtpTestFailed') };
  }

  /** Envoie un message de test sur le webhook Discord, Slack ou BloumeChat configuré. */
  @Post('webhook/test')
  async testWebhook(@Body() body: WebhookTestDto) {
    const target = body.target as 'discord' | 'slack' | 'bloumechat';
    const res = await this.notifications.sendTestWebhook(target);
    if (res.ok) return { status: 'success', message: t('info.webhookTestSent') };
    if (res.error === 'not_configured') {
      return { status: 'error', message: t('info.webhookNotConfigured') };
    }
    return { status: 'error', message: `${t('info.webhookTestFailed')} (${res.status ?? res.error ?? 'erreur'}).` };
  }

  /** Thème custom (tweakcn) : { light: {...}, dark: {...} } ou null si défaut. */
  @Get('theme')
  getTheme() {
    const raw = this.settings.get('themeColors');
    return { status: 'success', data: raw ? JSON.parse(raw) : null };
  }

  /** Enregistre le thème custom (color pickers du panel). */
  @Put('theme')
  async setTheme(@Body() body: { light: Record<string, string>; dark: Record<string, string> }, @CurrentUser() me: JwtUser) {
    await this.settings.set('themeColors', JSON.stringify(body));
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'settings.theme.update' })
      .catch(() => undefined);
    return { status: 'success', data: body };
  }

  /**
   * Importe un thème depuis un JSON tweakcn.com (format registry shadcn,
   * couleurs en oklch()). Fetch fait côté serveur (évite le CORS navigateur,
   * et permet de restreindre le domaine autorisé — pas de SSRF vers une
   * URL interne arbitraire). Ne sauvegarde PAS : renvoie le thème converti
   * pour prévisualisation, à confirmer via PUT /settings/theme.
   */
  @Post('theme/import-url')
  async importThemeFromUrl(@Body() body: { url: string }) {
    let parsed: URL;
    try {
      parsed = new URL(body.url);
    } catch {
      throw new BadRequestException('URL invalide.');
    }
    if (!/(^|\.)tweakcn\.com$/i.test(parsed.hostname) || parsed.protocol !== 'https:') {
      throw new BadRequestException('Seules les URLs https://tweakcn.com sont acceptées.');
    }

    let json: any;
    try {
      const res = await request(parsed.toString(), { method: 'GET' });
      if (res.statusCode >= 400) throw new Error(`HTTP ${res.statusCode}`);
      json = await res.body.json();
    } catch (e: any) {
      throw new BadRequestException(`Impossible de récupérer le thème : ${e.message}`);
    }

    const cssVars = json?.cssVars;
    if (!cssVars?.light && !cssVars?.dark) {
      throw new BadRequestException('Format de thème non reconnu (cssVars manquant).');
    }

    const convert = (vars: Record<string, string> | undefined) => {
      const out: Record<string, string> = {};
      if (!vars) return out;
      for (const key of THEME_VAR_KEYS) {
        const raw = vars[key];
        if (!raw) continue;
        const hsl = anyColorToHslTriplet(raw);
        if (hsl) out[key] = hsl;
      }
      return out;
    };

    return {
      status: 'success',
      data: {
        name: json.name || parsed.pathname.split('/').pop()?.replace('.json', ''),
        light: convert(cssVars.light),
        dark: convert(cssVars.dark),
      },
    };
  }

  /** Réinitialise au thème par défaut (supprime le custom). */
  @Post('theme/reset')
  async resetTheme(@CurrentUser() me: JwtUser) {
    await this.settings.set('themeColors', '');
    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'settings.theme.reset' })
      .catch(() => undefined);
    return { status: 'success' };
  }

  /**
   * Export de la config complète (settings non-secrets + sources scraper),
   * pour migration entre instances. Les secrets (mots de passe SMTP, clés API,
   * webhooks...) sont volontairement exclus — à ressaisir manuellement sur la
   * nouvelle instance (règle #3 CLAUDE.md : jamais de secret en clair exporté).
   */
  @Get('export')
  async exportConfig() {
    const all = this.settings.getAllMasked();
    const settings: Record<string, string> = {};
    for (const [k, v] of Object.entries(all)) {
      if (k.endsWith('Set') || typeof v !== 'string') continue;
      if (v === SECRET_MASK) continue; // secret non renseigné en clair : on saute
      settings[k] = v;
    }
    const scraperSources = await this.prisma.scraperSource.findMany({
      select: { name: true, url: true, protocol: true, pattern: true, enabled: true, pool: true },
    });
    return {
      status: 'success',
      exportedAt: new Date().toISOString(),
      data: { settings, scraperSources },
    };
  }

  /**
   * Import d'une config exportée : applique les settings connus (ignore les
   * clés secrètes/inconnues) et upsert les sources scraper par nom.
   */
  @Post('import')
  async importConfig(
    @Body() body: { settings?: Record<string, string>; scraperSources?: any[] },
    @CurrentUser() me: JwtUser,
  ) {
    // TOUS les réglages connus (secrets et clé API compris) : import volontaire d'un admin.
    const patch = extractSettings(body);
    await this.settings.setMany(patch as any);

    let importedSources = 0;
    for (const s of body.scraperSources || []) {
      if (!s?.name || !s?.url) continue;
      await this.prisma.scraperSource.upsert({
        where: { id: (await this.prisma.scraperSource.findFirst({ where: { name: s.name } }))?.id || '__none__' },
        create: { name: s.name, url: s.url, protocol: s.protocol || 'http', pattern: s.pattern || null, enabled: s.enabled !== false, pool: s.pool || null },
        update: { url: s.url, protocol: s.protocol || 'http', pattern: s.pattern || null, enabled: s.enabled !== false, pool: s.pool || null },
      });
      importedSources++;
    }

    void this.auditService
      .log({ userId: me.id, userEmail: me.email, action: 'settings.import', details: { settings: Object.keys(patch).length, scraperSources: importedSources } })
      .catch(() => undefined);

    return { status: 'success', importedSettings: Object.keys(patch).length, importedSources };
  }
}
