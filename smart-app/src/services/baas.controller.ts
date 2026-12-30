import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  NotFoundException,
  Param,
  Post,
  Put,
  Res,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import type { Response } from 'express';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import type {
  BaasInsertResult,
  BaasUpdateResult,
  BaasStateTransition,
  BaasMerkleProof,
} from '@hsuite/smart-engines-sdk';
import { extractBearer } from '../common/extract-bearer';
import { ZodValidationPipe } from '../validators/zod-validation.pipe';
import {
  MessagingPublishSchema,
  MessagingSubscribeSchema,
} from './baas.schemas';
import { BaasService } from './baas.service';
import { BaasStoreService, BaasFile, BaasMessage, BaasRecord } from './baas-store.service';

/**
 * Unified DB response shape that BOTH the cluster path AND the in-memory
 * fallback emit. The frontend's behind-the-curtain panel reads the optional
 * `stateTransition` (Merkle proof + leaf/root hashes) when `anchored` is
 * true; when false it falls back to a locally-derived SHA-256 of the
 * document so the curtain isn't blank in fallback mode.
 */
export type EnrichedBaasRecord = BaasRecord & {
  /**
   * HONEST on-chain anchoring status. Always `false` at operation time:
   * anchoring is per-EPOCH and asynchronous (the cluster closes an epoch,
   * PQC-signs its Merkle root, and anchors it on HCS later). The live
   * status for the surrounding epoch is served by the cluster's receipts
   * API (`GET /api/receipts/:appId/epochs/latest`) — the frontend reads it
   * from there instead of trusting a per-write boolean.
   */
  anchored: boolean;
  /** Which implementation served the op: the real cluster or the in-memory fallback. */
  clusterMode: 'live' | 'fallback';
  stateTransition?: BaasStateTransition;
};

/**
 * Map an SDK `BaasInsertResult` / `BaasUpdateResult` to this app's
 * EnrichedBaasRecord. The SDK uses `_id` + numeric timestamps; we keep
 * `id` + ISO strings on the wire so the frontend stays simple. The full
 * stateTransition (with its Merkle proof) rides alongside.
 */
function fromSdkResult(
  collection: string,
  result: BaasInsertResult | BaasUpdateResult,
): EnrichedBaasRecord {
  const doc = result.document;
  return {
    id: doc._id,
    collection,
    data: doc.data,
    createdAt: new Date(doc.createdAt).toISOString(),
    updatedAt: new Date(doc.updatedAt).toISOString(),
    anchored: false,
    clusterMode: 'live',
    stateTransition: result.stateTransition,
  };
}

/**
 * BaaS demo controller.
 *
 * Cluster mode (BaasService registered with a smart-app appId): every db,
 * storage and messaging route acts FOR the calling customer — the bearer the
 * global `CustomerSessionGuard` validated is forwarded on the call
 * (`BaasService.forCustomer`), so the host scopes it to that customer's own
 * records, files and messages. The cluster's answer is the
 * only answer: a cluster failure is an honest error, never the in-memory store,
 * which is one namespace shared by every caller.
 *
 * Open mode (no cluster credentials): the routes are served by the in-memory
 * BaasStoreService so this app can fork-and-run with zero credentials.
 */
@ApiTags('baas')
@Controller('baas')
export class BaasController {
  constructor(
    private readonly store: BaasStoreService,
    private readonly baas: BaasService,
  ) {}

  // ── DB ───────────────────────────────────────────────────────────────────

  @Post('db/:collection')
  async dbCreate(
    @Param('collection') collection: string,
    @Body() data: Record<string, unknown>,
    @Headers('authorization') authorization?: string,
  ): Promise<EnrichedBaasRecord> {
    if (this.baas.isRegistered()) {
      const result = await this.baas.dbInsert(collection, data ?? {}, extractBearer(authorization));
      return fromSdkResult(collection, result);
    }
    return { ...this.store.insert(collection, data ?? {}), anchored: false, clusterMode: 'fallback' as const };
  }

  @Get('db/:collection')
  async dbReadAll(
    @Param('collection') collection: string,
    @Headers('authorization') authorization?: string,
  ): Promise<BaasRecord[] | unknown[]> {
    if (this.baas.isRegistered()) {
      return this.baas.dbFind(collection, extractBearer(authorization));
    }
    return this.store.findAll(collection);
  }

  @Get('db/:collection/:id')
  async dbReadOne(
    @Param('collection') collection: string,
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
  ): Promise<BaasRecord | EnrichedBaasRecord> {
    if (this.baas.isRegistered()) {
      const doc = await this.baas.dbFindOne(collection, id, extractBearer(authorization));
      // `null` = the cluster answered: absent, or not the caller's → 404.
      if (!doc) throw new NotFoundException(`record ${collection}/${id} not found`);
      return {
        id: doc._id,
        collection,
        data: doc.data,
        createdAt: new Date(doc.createdAt).toISOString(),
        updatedAt: new Date(doc.updatedAt).toISOString(),
        anchored: false,
        clusterMode: 'live' as const,
      };
    }
    const record = this.store.findOne(collection, id);
    if (!record) throw new NotFoundException(`record ${collection}/${id} not found`);
    return { ...record, anchored: false, clusterMode: 'fallback' as const };
  }

  /**
   * Real Merkle inclusion proof for an existing record — the read's "verify"
   * affordance (the frontend's `dbProof` proxy hits this exact route).
   *
   * A read carries no proof of its own (only writes mint a StateTransition),
   * but the cluster proves an existing doc's membership in the current Merkle
   * tree via the SDK's `db.getDocumentProof`. Returns the genuine
   * `{ root, leaf, siblings, path }` — verifiable by walking leaf+siblings to
   * root — so the read's inclusion proof is real, not a synthesized SHA-256.
   * 404 when no real proof is available (in-memory mode, or the document isn't
   * the caller's on the cluster) so the frontend degrades to its honest local
   * hash rather than presenting a fabricated cluster proof.
   */
  @Get('db/:collection/:id/proof')
  async dbReadProof(
    @Param('collection') collection: string,
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
  ): Promise<BaasMerkleProof> {
    if (this.baas.isRegistered()) {
      const proof = await this.baas.dbGetProof(collection, id, extractBearer(authorization));
      if (proof) return proof;
    }
    throw new NotFoundException(`no cluster inclusion proof available for ${collection}/${id}`);
  }

  @Put('db/:collection/:id')
  async dbUpdate(
    @Param('collection') collection: string,
    @Param('id') id: string,
    @Body() data: Record<string, unknown>,
    @Headers('authorization') authorization?: string,
  ): Promise<EnrichedBaasRecord> {
    if (this.baas.isRegistered()) {
      const result = await this.baas.dbUpdate(collection, id, data ?? {}, extractBearer(authorization));
      return fromSdkResult(collection, result);
    }
    const updated = this.store.update(collection, id, data ?? {});
    if (!updated) throw new NotFoundException(`record ${collection}/${id} not found`);
    return { ...updated, anchored: false, clusterMode: 'fallback' as const };
  }

  @Delete('db/:collection/:id')
  async dbDelete(
    @Param('collection') collection: string,
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
  ): Promise<{
    deleted: true;
    anchored: boolean;
    clusterMode: 'live' | 'fallback';
    stateTransition?: BaasStateTransition;
  }> {
    if (this.baas.isRegistered()) {
      const result = await this.baas.dbDelete(collection, id, extractBearer(authorization));
      return {
        deleted: true,
        anchored: false,
        clusterMode: 'live',
        stateTransition: result.stateTransition,
      };
    }
    if (!this.store.remove(collection, id)) {
      throw new NotFoundException(`record ${collection}/${id} not found`);
    }
    return { deleted: true, anchored: false, clusterMode: 'fallback' };
  }

  // ── Storage ──────────────────────────────────────────────────────────────

  @Post('storage/upload')
  @UseInterceptors(FileInterceptor('file'))
  async storageUpload(
    @UploadedFile() file: Express.Multer.File,
    @Headers('authorization') authorization?: string,
  ): Promise<BaasFile | unknown> {
    if (!file) throw new NotFoundException('no file uploaded');
    if (this.baas.isRegistered()) {
      return this.baas.storageUpload(
        file.buffer,
        file.originalname,
        { mimeType: file.mimetype },
        extractBearer(authorization),
      );
    }
    return this.store.storeFile(file);
  }

  @Get('storage')
  async storageList(
    @Headers('authorization') authorization?: string,
  ): Promise<BaasFile[] | unknown[]> {
    if (this.baas.isRegistered()) {
      return this.baas.storageList(extractBearer(authorization));
    }
    return this.store.listFiles();
  }

  /**
   * Stream a stored file's bytes through the platform (smart-app → cluster
   * passthrough). This is the PRIMARY view path for stored files: the
   * cluster's IPFS nodes serve pinned content immediately, while public
   * gateways may lag (or 502) until the CID propagates.
   *
   * Cluster-only, deliberately: the in-memory fallback store keeps metadata
   * but this endpoint never fabricates content — if the cluster doesn't have
   * the bytes, it answers 404 (absent) or 503 (cluster unreachable) honestly.
   */
  @Get('storage/download/:cid')
  async storageDownload(
    @Param('cid') cid: string,
    @Res() res: Response,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    if (!this.baas.isRegistered()) {
      throw new NotFoundException(
        `file ${cid} not available: smart-app is not connected to a cluster (in-memory mode keeps no retrievable bytes)`,
      );
    }
    // Throws NotFoundException on an honest cluster 404, 503 when it does not answer.
    const result = await this.baas.storageDownload(cid, extractBearer(authorization));
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', String(result.buffer.length));
    // One customer's file, served on the dapp's own origin with a type its uploader
    // chose: never stored by a cache, never rendered as a page of this origin.
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Disposition', 'attachment');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.status(HttpStatus.OK).send(result.buffer);
  }

  /**
   * Delete a stored file.
   *
   * The `:id` path parameter is whichever identifier the corresponding `GET
   * /baas/storage` payload returned for this row:
   *   - **cluster mode**:    `cid` (content-addressed, the SDK's primary key)
   *   - **in-memory mode**:  `fileId` (the UUID assigned at upload time)
   *
   * 204 on success; 404 when the file is absent in the active mode (in
   * cluster mode: absent, or not the caller's).
   */
  @Delete('storage/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async storageDelete(
    @Param('id') id: string,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    if (this.baas.isRegistered()) {
      const result = await this.baas.storageDelete(id, extractBearer(authorization));
      if (!result.success) {
        throw new NotFoundException(`file ${id} not found`);
      }
      return;
    }
    if (!this.store.deleteFile(id)) {
      throw new NotFoundException(`file ${id} not found`);
    }
  }

  // ── Messaging ────────────────────────────────────────────────────────────

  @Post('messaging/publish')
  async messagingPublish(
    @Body(new ZodValidationPipe(MessagingPublishSchema)) body: { topic: string; payload: string },
    @Headers('authorization') authorization?: string,
  ): Promise<BaasMessage | unknown> {
    if (this.baas.isRegistered()) {
      return this.baas.publish(body.topic, { payload: body.payload }, extractBearer(authorization));
    }
    return this.store.publish(body.topic, body.payload);
  }

  @Get('messaging/:topic/history')
  async messagingHistory(
    @Param('topic') topic: string,
    @Headers('authorization') authorization?: string,
  ): Promise<unknown[]> {
    if (this.baas.isRegistered()) {
      return this.baas.messagingHistory(topic, 50, extractBearer(authorization));
    }
    return this.store.history(topic);
  }

  // ── Messaging subscribe ──────────────────────────────────────────────────
  // The SDK's MessagingClient is pub/poll, not pub/sub-over-HTTP. The cluster
  // streams events via SSE/WebSocket on a different surface, not here. So this
  // endpoint always returns an in-memory subscription handle that the frontend
  // can poll /messaging/:topic/history against.
  @Post('messaging/subscribe')
  messagingSubscribe(
    @Body(new ZodValidationPipe(MessagingSubscribeSchema))
    body: { topic: string },
  ): { subscriptionId: string } {
    return this.store.subscribe(body.topic);
  }

  // ── Status ───────────────────────────────────────────────────────────────

  @Get('status')
  status(): { mode: 'cluster' | 'memory'; appId: string | null } {
    return {
      mode: this.baas.isRegistered() ? 'cluster' : 'memory',
      appId: this.baas.getAppId(),
    };
  }
}
