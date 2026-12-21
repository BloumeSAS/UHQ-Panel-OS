import { ArgumentsHost, CanActivate, Catch, ExceptionFilter, ExecutionContext, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { Request, Response } from 'express';

/** La v2 n'accepte que la clé API (`X-API-Key` ou `Authorization: Bearer`) : plus de couple utilisateur / mot de passe (Basic). */
@Injectable()
export class NoBasicAuthGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const auth = context.switchToHttp().getRequest<Request>().headers.authorization;
    if (auth?.startsWith('Basic ')) throw new UnauthorizedException('Basic auth is not supported in API v2: send your API key in X-API-Key or Authorization: Bearer.');
    return true;
  }
}

/** Compte panel d'une clé à portée réduite ; `null` pour la clé maître (accès à tout). Refuse par défaut : la clé maître est la seule sans `req.apiKey`. */
export function ownerOf(req: any): string | null {
  if (!req.apiKey) return null;
  const id = req.user?.id;
  if (!id) throw new ForbiddenException('This API key has no owner.');
  return id;
}

export function requireMaster(req: any): void {
  if (req.apiKey) throw new ForbiddenException('This route requires the master API key.');
}

export function paging(page?: string, limit?: string, max = 500, def = 100) {
  const lim = Math.max(1, Math.min(max, parseInt(limit ?? '', 10) || def));
  const pg = Math.max(1, parseInt(page ?? '', 10) || 1);
  return { take: lim, skip: (pg - 1) * lim, page: pg, limit: lim };
}

export function pageMeta(p: { page: number; limit: number }, total: number) {
  return { page: p.page, limit: p.limit, total, pages: Math.ceil(total / p.limit) };
}

/** Toutes les erreurs de la v2 ont la même forme : `{ status: 'error', error: { code, message } }`. */
@Catch()
export class V2ExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiV2');

  catch(exception: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    const http = exception instanceof HttpException ? exception : null;
    const status = http?.getStatus() ?? HttpStatus.INTERNAL_SERVER_ERROR;
    const body: any = http?.getResponse();
    const raw = typeof body === 'string' ? body : body?.message;
    if (!http) this.logger.error(exception instanceof Error ? (exception.stack ?? exception.message) : String(exception));
    res.status(status).json({
      status: 'error',
      error: {
        code: (HttpStatus[status] ?? 'ERROR').toLowerCase(),
        message: http ? (Array.isArray(raw) ? raw.join(' ; ') : (raw ?? http.message)) : 'Internal error',
      },
    });
  }
}
