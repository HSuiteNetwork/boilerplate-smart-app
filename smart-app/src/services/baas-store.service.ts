import { Injectable, Logger } from '@nestjs/common';
import { randomUUID, createHash } from 'crypto';

export type BaasRecord = {
  id: string;
  collection: string;
  data: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type BaasFile = {
  fileId: string;
  url: string;
  size: number;
  mimeType: string;
  filename: string;
  cid: string;
  uploadedAt: string;
};

export type BaasMessage = {
  topic: string;
  payload: string;
  timestamp: string;
};

/**
 * In-memory BaaS store for the local boilerplate.
 *
 * This is open mode: with no credentials configured, the db / storage /
 * messaging routes round-trip against a real HTTP backend without a cluster.
 * Cluster mode needs an XRPL wallet plus a paid subscription
 * (`SUBSCRIPTION_APP_ID`, see docs/ai/cli.md); the same routes then go to the
 * cluster through the SDK, chosen per call by `BaasService.isRegistered()`.
 */
@Injectable()
export class BaasStoreService {
  private readonly logger = new Logger(BaasStoreService.name);

  private readonly records = new Map<string, Map<string, BaasRecord>>();
  private readonly files = new Map<string, BaasFile>();
  private readonly subscriptions = new Map<string, string>();
  private readonly messages = new Map<string, BaasMessage[]>();

  // ── DB ───────────────────────────────────────────────────────────────────

  insert(collection: string, data: Record<string, unknown>): BaasRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    const record: BaasRecord = { id, collection, data, createdAt: now, updatedAt: now };
    if (!this.records.has(collection)) this.records.set(collection, new Map());
    this.records.get(collection)!.set(id, record);
    this.logger.debug(`db.insert ${collection}/${id}`);
    return record;
  }

  findOne(collection: string, id: string): BaasRecord | undefined {
    return this.records.get(collection)?.get(id);
  }

  findAll(collection: string): BaasRecord[] {
    return Array.from(this.records.get(collection)?.values() ?? []);
  }

  update(collection: string, id: string, data: Record<string, unknown>): BaasRecord | undefined {
    const existing = this.records.get(collection)?.get(id);
    if (!existing) return undefined;
    const updated: BaasRecord = { ...existing, data, updatedAt: new Date().toISOString() };
    this.records.get(collection)!.set(id, updated);
    return updated;
  }

  remove(collection: string, id: string): boolean {
    return this.records.get(collection)?.delete(id) ?? false;
  }

  // ── Storage ──────────────────────────────────────────────────────────────

  storeFile(file: { originalname: string; mimetype: string; size: number; buffer: Buffer }): BaasFile {
    const fileId = randomUUID();
    const cid = 'bafy' + createHash('sha256').update(file.buffer).digest('hex').slice(0, 56);
    const record: BaasFile = {
      fileId,
      url: `ipfs://${cid}`,
      size: file.size,
      mimeType: file.mimetype,
      filename: file.originalname,
      cid,
      uploadedAt: new Date().toISOString(),
    };
    this.files.set(fileId, record);
    this.logger.debug(`storage.upload ${file.originalname} → ${cid}`);
    return record;
  }

  listFiles(): BaasFile[] {
    return Array.from(this.files.values());
  }

  /**
   * Remove a file from the in-memory store.
   *
   * The primary key for in-memory storage is `fileId` (a UUID assigned at
   * upload time). Two distinct uploads of the same byte sequence get two
   * different `fileId`s but share a `cid`, so deleting by `cid` would be
   * ambiguous — `fileId` it is. Cluster mode uses `cid` (content-addressed,
   * globally unique), which is a separate code path on `BaasService`.
   *
   * Returns `true` if a record was removed, `false` if the id was unknown.
   */
  deleteFile(fileId: string): boolean {
    return this.files.delete(fileId);
  }

  // ── Messaging ────────────────────────────────────────────────────────────

  publish(topic: string, payload: string): BaasMessage {
    const message: BaasMessage = { topic, payload, timestamp: new Date().toISOString() };
    const list = this.messages.get(topic) ?? [];
    list.push(message);
    if (list.length > 200) list.shift();
    this.messages.set(topic, list);
    this.logger.debug(`messaging.publish ${topic} (${payload.length}b)`);
    return message;
  }

  history(topic: string): BaasMessage[] {
    return this.messages.get(topic) ?? [];
  }

  subscribe(topic: string): { subscriptionId: string } {
    const subscriptionId = randomUUID();
    this.subscriptions.set(subscriptionId, topic);
    return { subscriptionId };
  }
}
