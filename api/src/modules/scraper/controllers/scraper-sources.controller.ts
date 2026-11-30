import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  NotFoundException,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { request } from 'undici';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { JwtAuthGuard, JwtUser } from '../../../common/guards/jwt-auth.guard';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { Roles } from '../../../common/decorators/roles.decorator';
import { PrismaService } from '../../../database/prisma.service';
import { SettingsService } from '../../../config/settings.service';
import { ScraperService } from '../scraper.service';
import { NotificationService } from '../../notifications/notification.service';
import { DynamicProvider } from '../providers/dynamic.provider';
import { CreateScraperSourceDto, UpdateScraperSourceDto } from '../dto/scraper-source.dto';
import { t } from '../../../common/utils/i18n';
import { Audited } from '../../audit/audited.decorator';
import { stripScriptBlocks } from '../../../common/utils/safe-text';

/**
 * Gestion des sources de scraping (table ScraperSource), admin/JWT.
 * Le provider IA (Groq) est intégré et activé par sa clé — il n'apparaît pas ici.
 */
@ApiTags('panel-scraper')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN')
@Controller('api/panel/scraper-sources')
export class ScraperSourcesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly scraper: ScraperService,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationService,
  ) {}

  @Get()
  async list() {
    const data = await this.prisma.scraperSource.findMany({ orderBy: { createdAt: 'desc' } });
    return { status: 'success', data };
  }

  @Audited('scraper-source.create')
  @Post()
  async create(@Body() dto: CreateScraperSourceDto) {
    const data = await this.prisma.scraperSource.create({
      data: {
        name: dto.name,
        url: dto.url,
        protocol: dto.protocol ?? 'http',
        pattern: dto.pattern || null,
        enabled: dto.enabled ?? true,
        pool: dto.pool || null,
      },
    });
    return { status: 'success', data };
  }

  /** Réinitialise toutes les sources mortes (failCount > 0 ou désactivées). */
  @Audited('scraper-source.reset-failed')
  @Post('reset-all-failed')
  async resetAllFailed() {
    const res = await this.prisma.scraperSource.updateMany({
      where: { OR: [{ failCount: { gt: 0 } }, { enabled: false }] },
      data: { failCount: 0, lastError: null, enabled: true },
    });
    return { status: 'success', reset: res.count };
  }

  /** Supprime TOUTES les sources de scraping. */
  @Audited('scraper-source.delete-all')
  @Delete()
  async removeAll() {
    const res = await this.prisma.scraperSource.deleteMany({});
    return { status: 'success', deleted: res.count };
  }

  /** Supprime les sources dont les IDs sont fournis. */
  @Audited('scraper-source.delete-many')
  @Post('bulk-delete')
  async bulkRemove(@Body() body: { ids: string[] }) {
    if (!Array.isArray(body?.ids) || body.ids.length === 0) {
      throw new BadRequestException('ids manquants');
    }
    const res = await this.prisma.scraperSource.deleteMany({
      where: { id: { in: body.ids } },
    });
    return { status: 'success', deleted: res.count };
  }

  /**
   * Récupère un échantillon de l'URL et demande à Groq de déduire le pattern regex
   * (2 groupes capturants : IP/host, port). Requiert groqApiKey configurée.
   */
  @Post('detect-pattern')
  async detectPattern(@Body() body: { url: string }) {
    if (!body?.url) throw new BadRequestException('url manquante');

    // settings.get() est synchrone (cache in-memory)
    const apiKey = this.settings.get('groqApiKey').trim();
    if (!apiKey) return { status: 'error', message: 'Clé API Groq non configurée' };

    // ── Fetch sample ──────────────────────────────────────────────────────────
    let sample: string;
    try {
      const res = await request(body.url, {
        headersTimeout: 15_000,
        bodyTimeout: 15_000,
        maxRedirections: 5,
      });
      const raw = await res.body.text();
      // Garde le texte brut en priorité (listes plain-text), supprime le HTML si présent
      const stripped = raw.includes('<html') || raw.includes('<body')
        ? raw
            .replace(/[\s\S]*/, (t) => stripScriptBlocks(t))
            .replace(/<style[\s\S]*?<\/style>/gi, ' ')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, '\n')
        : raw;
      sample = stripped.slice(0, 3_000);
    } catch (e) {
      return { status: 'error', message: `Impossible de récupérer l'URL : ${String((e as Error).message ?? e)}` };
    }

    if (!sample.trim()) {
      return { status: 'error', message: 'Contenu vide — impossible de détecter le pattern' };
    }

    // ── Groq ──────────────────────────────────────────────────────────────────
    // Modèles Groq actifs (du plus capable au plus rapide) — `gemma2-9b-it`
    // a été décommissionné par Groq (HTTP 400 "no longer supported"), retiré
    // au profit de `openai/gpt-oss-20b`. Vérifier
    // https://console.groq.com/docs/deprecations en cas de nouvelle panne
    // similaire — Groq retire des modèles sans préavis long.
    const MODELS = ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-20b'];
    let lastError = '';

    for (const model of MODELS) {
      try {
        // Les modèles `openai/gpt-oss-*` de Groq consomment des tokens de
        // "raisonnement" caché AVANT de produire la réponse visible — avec un
        // budget trop juste, tout `max_tokens` peut être englouti par ce
        // raisonnement et ne rien laisser pour le contenu réel (`content`
        // vide, mais réponse HTTP 200 normale). `reasoning_effort: 'low'`
        // réduit ce raisonnement au minimum ; les modèles llama l'ignorent
        // silencieusement (paramètre non reconnu par leur implémentation).
        const isReasoningModel = model.startsWith('openai/gpt-oss');
        const payload: Record<string, unknown> = {
          model,
          messages: [
            {
              role: 'system',
              content:
                'You are a regex expert. Return ONLY a single raw regex pattern with exactly 2 capture groups: group 1 for the IP address or hostname, group 2 for the port number. No explanation, no code block, no quotes — just the regex pattern itself.',
            },
            {
              role: 'user',
              content: `Detect the proxy format in this content and return the regex.\nFormats: ip:port | ip:port:user:pass | user:pass@ip:port | protocol://user:pass@host:port\n\n${sample}`,
            },
          ],
          temperature: 0,
          max_tokens: 300,
        };
        if (isReasoningModel) payload.reasoning_effort = 'low';

        const res = await request('https://api.groq.com/openai/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
          body: JSON.stringify(payload),
          headersTimeout: 30_000,
          bodyTimeout: 30_000,
        });

        if (res.statusCode >= 400) {
          let detail = '';
          try { detail = JSON.stringify((await res.body.json() as any)?.error ?? ''); } catch {}
          lastError = `[${model}] HTTP ${res.statusCode}${detail ? ` — ${detail.slice(0, 200)}` : ''}`;
          continue; // essaie le prochain modèle
        }

        const json = (await res.body.json()) as any;
        const choice = json?.choices?.[0];
        const raw = (choice?.message?.content ?? '').trim();
        const pattern = raw
          .replace(/^```[\w]*\n?/, '').replace(/\n?```$/, '')
          .replace(/^["'`]|["'`]$/g, '')
          .trim();

        // Une chaîne vide est un regex JS VALIDE (`new RegExp('')` ne lève
        // jamais) — sans ce garde-fou, une réponse vide/mal formée du modèle
        // passait le check try/catch et renvoyait un faux succès avec un
        // pattern vide, silencieusement inutilisable.
        if (!pattern) {
          lastError = `[${model}] réponse vide (finish_reason: ${choice?.finish_reason ?? 'inconnu'})`;
          continue;
        }

        let groupCount: number;
        try {
          // Astuce pour compter les groupes de capture réels : l'alternative
          // vide "|" matche toujours, et le résultat contient une entrée par
          // groupe (undefined si non capturé) — évite d'avoir à parser la regex à la main.
          groupCount = new RegExp(`${pattern}|`).exec('')!.length - 1;
        } catch {
          lastError = `[${model}] pattern retourné invalide : ${pattern.slice(0, 100)}`;
          continue;
        }
        if (groupCount < 2) {
          lastError = `[${model}] pattern sans les 2 groupes de capture requis (IP/host + port) : ${pattern.slice(0, 100)}`;
          continue;
        }
        return { status: 'success', pattern };
      } catch (e) {
        lastError = `[${model}] ${String((e as Error).message ?? e)}`;
      }
    }

    return { status: 'error', message: `Groq : ${lastError}` };
  }

  /** Réinitialise le compteur d'échecs et réactive la source. */
  @Post(':id/reset-fail')
  async resetFail(@Param('id') id: string) {
    try {
      const data = await this.prisma.scraperSource.update({
        where: { id },
        data: { failCount: 0, lastError: null, enabled: true },
      });
      return { status: 'success', data };
    } catch {
      throw new NotFoundException(t('errors.sourceNotFound'));
    }
  }

  @Audited('scraper-source.update')
  @Patch(':id')
  async update(@Param('id') id: string, @Body() dto: UpdateScraperSourceDto) {
    try {
      const data = await this.prisma.scraperSource.update({
        where: { id },
        data: {
          name: dto.name,
          url: dto.url,
          protocol: dto.protocol,
          pattern: dto.pattern === undefined ? undefined : dto.pattern || null,
          enabled: dto.enabled,
          pool: dto.pool === undefined ? undefined : dto.pool || null,
        },
      });
      return { status: 'success', data };
    } catch {
      throw new NotFoundException(t('errors.sourceNotFound'));
    }
  }

  @Audited('scraper-source.delete')
  @Delete(':id')
  async remove(@Param('id') id: string) {
    try {
      await this.prisma.scraperSource.delete({ where: { id } });
      return { status: 'success' };
    } catch {
      throw new NotFoundException(t('errors.sourceNotFound'));
    }
  }

  /** Teste une source : récupère l'URL et compte les proxies extraits (échantillon). */
  @Post(':id/test')
  async test(@Param('id') id: string) {
    const s = await this.prisma.scraperSource.findUnique({ where: { id } });
    if (!s) throw new NotFoundException(t('errors.sourceNotFound'));
    const provider = new DynamicProvider(s.name, s.url, s.protocol, s.pattern);
    try {
      const items = await provider.fetch();
      return {
        status: 'success',
        count: items.length,
        sample: items.slice(0, 5).map((p) => `${p.ip}:${p.port}`),
      };
    } catch (e) {
      return { status: 'error', message: String((e as Error)?.message ?? e), count: 0 };
    }
  }

  /** Déclenche immédiatement un cycle de scraping (toutes sources). */
  @Audited('scraper.run')
  @Post('run')
  async run(@CurrentUser() user: JwtUser) {
    // Fire & forget — le cycle peut être long.
    this.scraper.runOnce().catch(() => undefined);
    void this.notifications.notifyScraperRun(user?.email);
    return { status: 'success', message: 'Cycle de scraping déclenché' };
  }

  /** État en direct (pour la page Scraper : bouton stop + stats en temps réel). */
  @Get('status')
  status() {
    return { status: 'success', data: this.scraper.getStatus() };
  }

  /** Démarre la boucle automatique de scraping. */
  @Audited('scraper.start')
  @Post('start')
  start() {
    this.scraper.start();
    return { status: 'success' };
  }

  /** Arrête la boucle automatique — le cycle en cours va à son terme, mais aucun autre n'est planifié. */
  @Audited('scraper.stop')
  @Post('stop')
  stop() {
    this.scraper.stop();
    return { status: 'success' };
  }
}
