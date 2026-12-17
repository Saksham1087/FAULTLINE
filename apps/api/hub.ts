import { WebSocketServer, WebSocket } from 'ws';
import type { Server as HttpServer } from 'node:http';
import type { Response } from 'express';
import type { TelemetryEvent } from '../../packages/shared/index.ts';
import type { FaultlineLedger } from './ledger.ts';

interface WsClient {
  ws: WebSocket;
  runId: string;
}

interface SseClient {
  res: Response;
  runId: string;
}

export class TelemetryHub {
  private wss: WebSocketServer | null = null;
  private wsClients = new Set<WsClient>();
  private sseClients = new Set<SseClient>();
  private readonly ledger: FaultlineLedger;

  constructor(ledger: FaultlineLedger) {
    this.ledger = ledger;
  }

  attach(server: HttpServer): void {
    this.wss = new WebSocketServer({ server, path: '/ws' });
    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url || '/ws', 'http://127.0.0.1');
      const runId = url.searchParams.get('runId') || '*';
      const afterSeq = Number(url.searchParams.get('afterSeq') || '0');
      const client: WsClient = { ws, runId };
      this.wsClients.add(client);

      if (runId !== '*' && afterSeq >= 0) {
        const missed = this.ledger.getEventsSince(runId, afterSeq);
        for (const ev of missed) {
          ws.send(JSON.stringify(ev));
        }
      }

      ws.on('close', () => {
        this.wsClients.delete(client);
      });
    });
  }

  subscribeSse(runId: string, afterSeq: number, res: Response): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const client: SseClient = { res, runId };
    this.sseClients.add(client);

    const missed = this.ledger.getEventsSince(runId, afterSeq);
    for (const ev of missed) {
      res.write(`id: ${ev.seq}\nevent: telemetry\ndata: ${JSON.stringify(ev)}\n\n`);
    }

    const heartbeat = setInterval(() => {
      if (!res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 15000);

    res.on('close', () => {
      clearInterval(heartbeat);
      this.sseClients.delete(client);
    });
  }

  emit(runId: string, type: TelemetryEvent['type'], payload: Record<string, unknown>): TelemetryEvent {
    const event = this.ledger.appendEvent(runId, type, payload);
    const serialized = JSON.stringify(event);

    for (const c of this.wsClients) {
      if ((c.runId === runId || c.runId === '*') && c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(serialized);
      }
    }

    for (const c of this.sseClients) {
      if ((c.runId === runId || c.runId === '*') && !c.res.writableEnded) {
        c.res.write(`id: ${event.seq}\nevent: telemetry\ndata: ${serialized}\n\n`);
      }
    }

    return event;
  }
}
