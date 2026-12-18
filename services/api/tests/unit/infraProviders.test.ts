import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Response } from 'express';
import { describe, expect, it } from 'vitest';
import type { DbQueryable } from '../../src/db/pool.js';
import { LocalDiskStorageProvider, SandboxEmailProvider } from '../../src/infra/providers.js';
import { InMemoryNotificationQueue } from '../../src/infra/queue.js';
import { TenantRealtimeBroker } from '../../src/infra/realtime.js';

describe('Real-time SSE, Queue DLQ, Storage & Email Providers', () => {
  it('isolates SSE events strictly to matching orgId room', () => {
    const broker = new TenantRealtimeBroker();
    const orgAEvents: string[] = [];
    const orgBEvents: string[] = [];

    const makeRes = (sink: string[]) =>
      ({
        writableEnded: false,
        setHeader: () => {},
        flushHeaders: () => {},
        write: (chunk: string) => {
          sink.push(chunk);
          return true;
        },
        end: () => {},
      }) as unknown as Response;

    const subA = broker.subscribe('org-a', makeRes(orgAEvents));
    const subB = broker.subscribe('org-b', makeRes(orgBEvents));

    broker.publish('org-a', 'task.updated', { taskId: 't-1', version: 2 });

    expect(orgAEvents.some((msg) => msg.includes('task.updated') && msg.includes('t-1'))).toBe(
      true,
    );
    expect(orgBEvents.some((msg) => msg.includes('t-1'))).toBe(false);

    broker.unsubscribe('org-a', subA);
    broker.unsubscribe('org-b', subB);
  });

  it('persists failed notification jobs into job_dead_letters (DLQ) and deduplicates repeats', async () => {
    const recordedSql: string[] = [];
    const failingDb: DbQueryable = {
      async query(text: string) {
        recordedSql.push(text);
        if (text.includes('INSERT INTO notifications')) {
          throw new Error('Simulated DB transient failure');
        }
        return { rows: [], command: 'INSERT', rowCount: 1, oid: 0, fields: [] };
      },
    };

    const queue = new InMemoryNotificationQueue(failingDb);
    const payload = {
      orgId: 'org-1',
      recipientId: 'user-1',
      type: 'task.updated',
      title: 'Test',
      body: 'Body',
      entityType: 'task',
      entityId: 'task-1',
      idempotencyKey: 'notify:task:task-1:v1:user-1',
    };

    const first = await queue.enqueueNotification(payload);
    expect(first.deduplicated).toBe(false);
    expect(recordedSql.some((s) => s.includes('INSERT INTO job_dead_letters'))).toBe(true);

    const second = await queue.enqueueNotification(payload);
    expect(second.deduplicated).toBe(true);
  });

  it('blocks storage path traversal and captures sandbox emails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'worksphere-storage-'));
    try {
      const storage = new LocalDiskStorageProvider(dir);
      const saved = await storage.putObject({
        orgId: 'org-1',
        fileName: 'report.txt',
        content: Buffer.from('hello worksphere'),
      });
      const loaded = await storage.getObject(saved.storageKey);
      expect(loaded.toString('utf8')).toBe('hello worksphere');
      await expect(storage.getObject('../../etc/passwd')).rejects.toThrow(/invalid storage key/i);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }

    const email = new SandboxEmailProvider();
    const sent = await email.send({
      to: 'member@acme.example',
      subject: 'Invite',
      body: 'Welcome',
    });
    expect(sent.messageId).toMatch(/^sandbox-/);
    expect(email.outbox).toHaveLength(1);
  });
});
