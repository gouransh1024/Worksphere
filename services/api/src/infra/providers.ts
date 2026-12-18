import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { ValidationError } from '../domain/errors.js';
import { logInfo } from '../middleware/logger.js';

export interface EmailMessage {
  to: string;
  subject: string;
  body: string;
  metadata?: Record<string, unknown>;
}

export interface EmailProvider {
  readonly mode: 'sandbox' | 'smtp';
  send(message: EmailMessage): Promise<{ messageId: string }>;
}

export class SandboxEmailProvider implements EmailProvider {
  public readonly mode = 'sandbox' as const;
  public readonly outbox: Array<EmailMessage & { messageId: string; sentAt: string }> = [];

  public async send(message: EmailMessage): Promise<{ messageId: string }> {
    const messageId = `sandbox-${Date.now()}-${this.outbox.length + 1}`;
    this.outbox.push({
      ...message,
      messageId,
      sentAt: new Date().toISOString(),
    });
    logInfo('sandbox_email_sent', { messageId, to: '[REDACTED_EMAIL]', subject: message.subject });
    return { messageId };
  }
}

export interface StorageProvider {
  readonly mode: 'local' | 's3';
  putObject(params: {
    orgId: string;
    fileName: string;
    content: Buffer;
  }): Promise<{ storageKey: string; checksumSha256: string; sizeBytes: number }>;
  getObject(storageKey: string): Promise<Buffer>;
}

export class LocalDiskStorageProvider implements StorageProvider {
  public readonly mode = 'local' as const;
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = resolve(baseDir);
  }

  public async putObject(params: {
    orgId: string;
    fileName: string;
    content: Buffer;
  }): Promise<{ storageKey: string; checksumSha256: string; sizeBytes: number }> {
    const safeFileName = basename(params.fileName).replace(/[^a-zA-Z0-9._-]/g, '_');
    const checksumSha256 = createHash('sha256').update(params.content).digest('hex');
    const storageKey = `${params.orgId}/${Date.now()}-${checksumSha256.slice(0, 12)}-${safeFileName}`;
    const targetPath = resolve(this.baseDir, storageKey);

    if (!targetPath.startsWith(this.baseDir)) {
      throw new ValidationError('Invalid storage path');
    }

    await mkdir(resolve(this.baseDir, params.orgId), { recursive: true });
    await writeFile(targetPath, params.content);
    return { storageKey, checksumSha256, sizeBytes: params.content.byteLength };
  }

  public async getObject(storageKey: string): Promise<Buffer> {
    const targetPath = resolve(this.baseDir, storageKey);
    if (!targetPath.startsWith(this.baseDir)) {
      throw new ValidationError('Invalid storage key');
    }
    return readFile(join(this.baseDir, storageKey));
  }
}

export interface BillingProvider {
  readonly mode: 'sandbox';
  changePlan(params: {
    orgId: string;
    plan: 'free' | 'pro' | 'enterprise';
  }): Promise<{ subscriptionId: string; status: 'active' }>;
}

export class SandboxBillingProvider implements BillingProvider {
  public readonly mode = 'sandbox' as const;

  public async changePlan(params: {
    orgId: string;
    plan: 'free' | 'pro' | 'enterprise';
  }): Promise<{ subscriptionId: string; status: 'active' }> {
    return {
      subscriptionId: `sub_sandbox_${params.orgId.slice(0, 8)}_${params.plan}`,
      status: 'active',
    };
  }
}

/**
 * Computes and verifies HMAC-SHA256 webhook signatures in constant time.
 */
export function signWebhookPayload(payload: string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
}

export function verifyWebhookSignature(
  payload: string,
  signatureHeader: string | undefined,
  secret: string,
): boolean {
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected = signWebhookPayload(payload, secret);
  const actualBuf = Buffer.from(signatureHeader, 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}
