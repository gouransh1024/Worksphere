import type { Response } from 'express';

export interface TenantEvent {
  event: string;
  orgId: string;
  data: Record<string, unknown>;
  timestamp: string;
}

interface Subscriber {
  id: string;
  res: Response;
}

/**
 * Tenant-scoped Server-Sent Events (SSE) broker.
 * Subscribers are strictly isolated inside per-orgId rooms.
 */
export class TenantRealtimeBroker {
  private readonly rooms = new Map<string, Map<string, Subscriber>>();
  private counter = 0;

  public subscribe(orgId: string, res: Response): string {
    this.counter += 1;
    const subId = `sub-${this.counter}`;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let orgSubs = this.rooms.get(orgId);
    if (!orgSubs) {
      orgSubs = new Map();
      this.rooms.set(orgId, orgSubs);
    }
    orgSubs.set(subId, { id: subId, res });

    res.write(`event: connected\ndata: ${JSON.stringify({ orgId, subscriberId: subId })}\n\n`);
    return subId;
  }

  public unsubscribe(orgId: string, subscriberId: string): void {
    const orgSubs = this.rooms.get(orgId);
    if (!orgSubs) return;
    orgSubs.delete(subscriberId);
    if (orgSubs.size === 0) {
      this.rooms.delete(orgId);
    }
  }

  public publish(orgId: string, event: string, data: Record<string, unknown>): void {
    const orgSubs = this.rooms.get(orgId);
    if (!orgSubs || orgSubs.size === 0) return;

    const payload: TenantEvent = {
      event,
      orgId,
      data,
      timestamp: new Date().toISOString(),
    };

    const serialized = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const [subId, subscriber] of orgSubs.entries()) {
      if (subscriber.res.writableEnded) {
        orgSubs.delete(subId);
        continue;
      }
      subscriber.res.write(serialized);
    }
  }

  public subscriberCount(orgId?: string): number {
    if (orgId) {
      return this.rooms.get(orgId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  public closeAll(): void {
    for (const room of this.rooms.values()) {
      for (const subscriber of room.values()) {
        if (!subscriber.res.writableEnded) {
          subscriber.res.end();
        }
      }
    }
    this.rooms.clear();
  }
}
