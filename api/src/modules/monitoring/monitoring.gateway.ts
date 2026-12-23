import {
  WebSocketGateway,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { WebSocket } from 'ws';
import { IncomingMessage } from 'http';
import { JwtService } from '@nestjs/jwt';
import { Logger } from '@nestjs/common';
import { LiveSnapshotService } from './live-snapshot.service';
import { PrismaService } from '../../database/prisma.service';
import { isStaffSession } from '../../common/utils/sessions';

/** Flux « en direct » du tableau de bord : un instantané COMPLET et cohérent toutes les 2 s (voir LiveSnapshotService). */
@WebSocketGateway({
  path: '/api/panel/ws',
})
export class MonitoringGateway implements OnGatewayConnection, OnGatewayDisconnect {
  private readonly logger = new Logger(MonitoringGateway.name);
  private readonly clients = new Map<WebSocket, string>(); // connexion → jeton, revérifié en cours de route
  private interval: NodeJS.Timeout | null = null;
  private ticks = 0;

  constructor(
    private readonly jwt: JwtService,
    private readonly snapshots: LiveSnapshotService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(client: WebSocket, req: IncomingMessage) {
    // Authenticate via query param token
    const url = new URL(req.url || '', 'http://localhost');
    const token = url.searchParams.get('token');

    if (!token) {
      this.logger.warn('WS Connection rejected: Missing token');
      client.close(4001, 'Unauthorized: Missing token');
      return;
    }

    try {
      this.jwt.verify(token);
      // Le flux contient la liste des comptes actifs et des statistiques internes : réservé ADMIN / SUPPORT. Session et rôle
      // sont lus EN BASE (le rôle écrit dans le jeton date de la connexion ; un jeton « 2FA en attente » n'a pas de session).
      if (!(await isStaffSession(this.prisma, token))) {
        this.logger.warn('WS Connection rejected: no valid staff session');
        client.close(4003, 'Forbidden');
        return;
      }
      if (client.readyState !== WebSocket.OPEN) return; // parti pendant la vérification
      this.clients.set(client, token);
      this.logger.log(`WS Client connected (${this.clients.size} active)`);

      // Send initial data immediately
      await this.sendToClient(client);

      // Start interval if it's the first client
      if (!this.interval) {
        this.startBroadcasting();
      }
    } catch (err) {
      this.logger.warn(`WS Connection rejected: Invalid token (${err.message})`);
      client.close(4001, 'Unauthorized: Invalid token');
    }
  }

  handleDisconnect(client: WebSocket) {
    this.clients.delete(client);
    this.logger.log(`WS Client disconnected (${this.clients.size} active)`);

    // Stop interval if no clients left
    if (this.clients.size === 0 && this.interval) {
      clearInterval(this.interval);
      this.interval = null;
    }
  }

  private startBroadcasting() {
    this.interval = setInterval(async () => {
      try {
        if (++this.ticks % 15 === 0) await this.dropRevoked(); // toutes les 30 s
        const payload = JSON.stringify({ event: 'stats', data: await this.snapshots.get() });
        for (const client of this.clients.keys()) {
          if (client.readyState === WebSocket.OPEN) client.send(payload);
        }
      } catch (err) {
        this.logger.error(`Broadcasting stats failed: ${err.message}`);
      }
    }, 2000); // every 2 seconds
  }

  /** Ferme les flux dont la session a été coupée (ou les droits retirés) depuis l'ouverture. */
  private async dropRevoked() {
    for (const [client, token] of this.clients) {
      if (await isStaffSession(this.prisma, token)) continue;
      this.clients.delete(client);
      client.close(4001, 'Unauthorized: session revoked');
    }
  }

  private async sendToClient(client: WebSocket) {
    try {
      const snap = await this.snapshots.get();
      if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify({ event: 'stats', data: snap }));
    } catch (err) {
      this.logger.error(`Failed to send initial stats: ${err.message}`);
    }
  }
}
