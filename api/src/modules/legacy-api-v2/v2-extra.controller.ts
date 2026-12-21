import { Controller, Get, UseFilters, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiSecurity, ApiTags } from '@nestjs/swagger';
import { NodesController } from '../legacy-api/nodes.controller';
import { VitrineController } from '../legacy-api/vitrine.controller';
import { NoBasicAuthGuard, V2ExceptionFilter } from './v2.common';

/* Nodes et vitrine : mêmes routes et mêmes contrôles d'accès qu'en v1 (hérités), sans authentification Basic. */

@ApiTags('v2-nodes')
@ApiSecurity('x-api-key')
@ApiBearerAuth()
@Controller('api/v2/nodes')
@UseGuards(NoBasicAuthGuard)
@UseFilters(V2ExceptionFilter)
export class V2NodesController extends NodesController {}

@ApiTags('v2-vitrine')
@ApiSecurity('x-api-key')
@ApiBearerAuth()
@Controller('api/v2/vitrine')
@UseGuards(NoBasicAuthGuard)
@UseFilters(V2ExceptionFilter)
export class V2VitrineController extends VitrineController {}

/** Spécification OpenAPI de la seule v2. Publique : elle ne contient aucune donnée du panel. */
@ApiTags('v2')
@Controller('api/v2')
export class V2OpenApiController {
  @Get('openapi.json')
  openapi() {
    const spec = JSON.parse(JSON.stringify((global as any).swaggerDocument ?? {}));
    const paths: Record<string, any> = {};
    const used = new Set<string>();
    for (const [path, ops] of Object.entries<any>(spec.paths ?? {})) {
      if (!path.startsWith('/api/v2/')) continue;
      for (const op of Object.values<any>(ops)) op.security = path.endsWith('/openapi.json') ? [] : [{ 'x-api-key': [] }, { bearer: [] }];
      paths[path] = ops;
    }
    // Seuls les schémas réellement référencés par la v2 (les autres appartiennent au panel).
    const visit = (node: unknown) => {
      for (const m of JSON.stringify(node).matchAll(/#\/components\/schemas\/([A-Za-z0-9_]+)/g)) {
        if (used.has(m[1])) continue;
        used.add(m[1]);
        visit(spec.components?.schemas?.[m[1]] ?? {});
      }
    };
    visit(paths);
    return {
      openapi: spec.openapi ?? '3.0.0',
      info: {
        title: 'UHQ Panel OS — API v2',
        version: '2.0',
        description: 'API key only: send it in the `X-API-Key` header or as `Authorization: Bearer <key>`. The master key sees everything; a scoped key only its owner\'s accounts. Errors: `{ "status": "error", "error": { "code", "message" } }`.',
      },
      servers: [{ url: 'https://your-panel.example.com' }],
      paths,
      components: {
        securitySchemes: { 'x-api-key': { type: 'apiKey', in: 'header', name: 'X-API-Key' }, bearer: { type: 'http', scheme: 'bearer' } },
        schemas: Object.fromEntries([...used].sort().map((n) => [n, spec.components?.schemas?.[n] ?? {}])),
      },
    };
  }
}
