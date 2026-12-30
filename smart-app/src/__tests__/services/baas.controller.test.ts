import { NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { BaasController } from '../../services/baas.controller';
import { BaasService } from '../../services/baas.service';
import { BaasStoreService } from '../../services/baas-store.service';

/**
 * Dual-path tests for BaasController. The pattern is:
 *   - `baas.isRegistered() === true` → SDK proxy via BaasService.* methods,
 *     forwarding the caller's bearer; a cluster failure propagates — the
 *     in-memory store is one namespace shared by every caller, so it never
 *     serves a cluster-mode customer.
 *   - `baas.isRegistered() === false` → in-memory BaasStoreService.
 *
 * Storage-delete coverage (the `DELETE /baas/storage/:id` endpoint) is the
 * last describe at
 * the bottom — same dual-path pattern as the DB endpoints.
 */
describe('BaasController', () => {
  let controller: BaasController;
  let baasMock: jest.Mocked<Partial<BaasService>>;
  let store: BaasStoreService;

  beforeEach(async () => {
    baasMock = {
      isRegistered: jest.fn().mockReturnValue(false),
      dbInsert: jest.fn(),
      dbUpdate: jest.fn(),
      dbDelete: jest.fn(),
      dbFind: jest.fn(),
      dbFindOne: jest.fn(),
      storageUpload: jest.fn(),
      storageList: jest.fn(),
      storageDelete: jest.fn(),
      publish: jest.fn(),
      messagingHistory: jest.fn(),
      getAppId: jest.fn().mockReturnValue(null),
    };
    const module: TestingModule = await Test.createTestingModule({
      controllers: [BaasController],
      providers: [
        BaasStoreService,
        { provide: BaasService, useValue: baasMock },
      ],
    }).compile();
    controller = module.get(BaasController);
    store = module.get(BaasStoreService);
  });

  // ── DB ───────────────────────────────────────────────────────────────────

  describe('dbCreate', () => {
    it('in-memory mode: writes to BaasStoreService and returns anchored:false', async () => {
      const result = await controller.dbCreate('users', { name: 'alice' });
      expect(result.anchored).toBe(false);
      expect(result.data).toEqual({ name: 'alice' });
      expect(baasMock.dbInsert).not.toHaveBeenCalled();
    });

    it('cluster mode: proxies to BaasService.dbInsert and returns anchored:false (async per-epoch anchoring)', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbInsert as jest.Mock).mockResolvedValue({
        document: {
          _id: 'doc-1',
          data: { name: 'alice' },
          createdAt: 1700000000000,
          updatedAt: 1700000000000,
          version: 1,
        },
        stateTransition: { transitionId: 't1', proof: {} },
      });
      const result = await controller.dbCreate('users', { name: 'alice' }, 'Bearer cust-jwt');
      expect(baasMock.dbInsert).toHaveBeenCalledWith('users', { name: 'alice' }, 'cust-jwt');
      // `anchored` is ALWAYS false at write time — anchoring is per-epoch and
      // asynchronous (see EnrichedBaasRecord.anchored in baas.controller.ts).
      // The id + full stateTransition still ride through from the SDK result.
      expect(result.anchored).toBe(false);
      expect(result.id).toBe('doc-1');
      expect(result.stateTransition).toBeDefined();
    });

    it('cluster mode: a cluster failure propagates — never written to the shared in-memory store', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbInsert as jest.Mock).mockRejectedValue(new ServiceUnavailableException('cluster down'));
      await expect(controller.dbCreate('users', { name: 'alice' }, 'Bearer cust-jwt')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
      expect(store.findAll('users')).toHaveLength(0);
    });
  });

  describe('dbReadAll', () => {
    it('in-memory mode: returns in-memory list', async () => {
      const inserted = store.insert('users', { name: 'a' });
      const result = await controller.dbReadAll('users');
      expect(result).toHaveLength(1);
      expect((result[0] as { id: string }).id).toBe(inserted.id);
    });

    it('cluster mode: returns SDK find when documents exist', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbFind as jest.Mock).mockResolvedValue([{ _id: 'cluster-1', data: {} }]);
      const result = await controller.dbReadAll('users', 'Bearer cust-jwt');
      expect(baasMock.dbFind).toHaveBeenCalledWith('users', 'cust-jwt');
      expect(result).toEqual([{ _id: 'cluster-1', data: {} }]);
    });
  });

  describe('dbReadOne (cluster path fix)', () => {
    it('in-memory mode: 404s when missing', async () => {
      await expect(controller.dbReadOne('users', 'missing-id')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('in-memory mode: returns the record when present', async () => {
      const rec = store.insert('users', { name: 'a' });
      const result = await controller.dbReadOne('users', rec.id);
      expect((result as { id: string }).id).toBe(rec.id);
    });

    it('cluster mode (hit): proxies via BaasService.dbFindOne and returns anchored:false', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbFindOne as jest.Mock).mockResolvedValue({
        _id: 'doc-cluster',
        data: { name: 'alice' },
        createdAt: 1700000000000,
        updatedAt: 1700000000000,
        version: 1,
      });
      const result = await controller.dbReadOne('users', 'doc-cluster', 'Bearer cust-jwt');
      expect(baasMock.dbFindOne).toHaveBeenCalledWith('users', 'doc-cluster', 'cust-jwt');
      // A read carries no anchoring proof of its own → always false (live mode).
      expect((result as { anchored: boolean }).anchored).toBe(false);
      expect((result as { id: string }).id).toBe('doc-cluster');
    });

    it('cluster mode (genuine not-found): SDK returns null → 404, no in-memory fallback', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbFindOne as jest.Mock).mockResolvedValue(null);
      // Pre-populate in-memory to prove we do NOT fall back when cluster says "absent"
      store.insert('users', { name: 'a' });
      await expect(controller.dbReadOne('users', 'absent-id')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('cluster mode (cluster error): propagates — an in-memory record is never served to a cluster customer', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbFindOne as jest.Mock).mockRejectedValue(new ServiceUnavailableException('cluster down'));
      const rec = store.insert('users', { name: 'someone-elses' });
      await expect(controller.dbReadOne('users', rec.id, 'Bearer cust-jwt')).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    });
  });

  describe('dbUpdate', () => {
    it('cluster mode: proxies to dbUpdate', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbUpdate as jest.Mock).mockResolvedValue({
        document: { _id: 'd1', data: { x: 1 }, createdAt: 1, updatedAt: 2, version: 2 },
        stateTransition: { transitionId: 't2' },
      });
      const result = await controller.dbUpdate('users', 'd1', { x: 1 }, 'Bearer cust-jwt');
      expect(baasMock.dbUpdate).toHaveBeenCalledWith('users', 'd1', { x: 1 }, 'cust-jwt');
      // `anchored` is always false at write time (async per-epoch anchoring).
      expect(result.anchored).toBe(false);
    });

    it('in-memory mode: 404 when missing', async () => {
      await expect(controller.dbUpdate('users', 'missing', { x: 1 })).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe('dbDelete', () => {
    it('cluster mode: proxies and returns anchored:false + stateTransition', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.dbDelete as jest.Mock).mockResolvedValue({
        deleted: true,
        stateTransition: { transitionId: 't3' },
      });
      const result = await controller.dbDelete('users', 'd1', 'Bearer cust-jwt');
      expect(baasMock.dbDelete).toHaveBeenCalledWith('users', 'd1', 'cust-jwt');
      expect(result.deleted).toBe(true);
      // `anchored` is always false at write time; the stateTransition still rides through.
      expect(result.anchored).toBe(false);
      expect(result.stateTransition).toBeDefined();
    });

    it('in-memory mode: 404 when missing', async () => {
      await expect(controller.dbDelete('users', 'missing')).rejects.toBeInstanceOf(NotFoundException);
    });

    it('in-memory mode: returns anchored:false when present', async () => {
      const rec = store.insert('users', {});
      const result = await controller.dbDelete('users', rec.id);
      expect(result.deleted).toBe(true);
      expect(result.anchored).toBe(false);
    });
  });

  // ── Storage ──────────────────────────────────────────────────────────────

  describe('storageUpload', () => {
    const fakeFile = {
      originalname: 'a.txt',
      mimetype: 'text/plain',
      size: 3,
      buffer: Buffer.from('abc'),
    } as Express.Multer.File;

    it('throws 404 when no file uploaded', async () => {
      await expect(controller.storageUpload(undefined as unknown as Express.Multer.File)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('cluster mode: proxies to BaasService.storageUpload', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.storageUpload as jest.Mock).mockResolvedValue({ cid: 'bafy-cluster' });
      const out = await controller.storageUpload(fakeFile);
      // 4th arg = the forwarded end-user session token (undefined here: the test
      // passes no Authorization header, so extractBearer() yields undefined).
      expect(baasMock.storageUpload).toHaveBeenCalledWith(fakeFile.buffer, 'a.txt', { mimeType: 'text/plain' }, undefined);
      expect(out).toEqual({ cid: 'bafy-cluster' });
    });

    it('in-memory mode: stores in BaasStoreService', async () => {
      const out = await controller.storageUpload(fakeFile);
      expect((out as { cid: string }).cid).toMatch(/^bafy/);
    });
  });

  describe('storageList', () => {
    it('cluster mode: proxies', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.storageList as jest.Mock).mockResolvedValue([{ cid: 'cluster' }]);
      const out = await controller.storageList();
      expect(out).toEqual([{ cid: 'cluster' }]);
    });

    it('in-memory mode: returns in-memory list', async () => {
      const out = await controller.storageList();
      expect(Array.isArray(out)).toBe(true);
    });
  });

  // ── Messaging ────────────────────────────────────────────────────────────

  describe('messagingPublish', () => {
    it('cluster mode: proxies', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.publish as jest.Mock).mockResolvedValue({ id: 'msg-cluster' });
      const out = await controller.messagingPublish({ topic: 't', payload: 'hi' });
      // 3rd arg = forwarded end-user session token (undefined: no auth header).
      expect(baasMock.publish).toHaveBeenCalledWith('t', { payload: 'hi' }, undefined);
      expect(out).toEqual({ id: 'msg-cluster' });
    });

    it('in-memory mode: writes to BaasStoreService', async () => {
      const out = await controller.messagingPublish({ topic: 't', payload: 'hi' });
      expect((out as { topic: string }).topic).toBe('t');
    });
  });

  describe('messagingHistory', () => {
    it('cluster mode: proxies', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.messagingHistory as jest.Mock).mockResolvedValue([{ payload: 'hi' }]);
      const out = await controller.messagingHistory('t');
      // 3rd arg = forwarded end-user session token (undefined: no auth header).
      expect(baasMock.messagingHistory).toHaveBeenCalledWith('t', 50, undefined);
      expect(out).toEqual([{ payload: 'hi' }]);
    });

    it('in-memory mode: returns in-memory history', async () => {
      store.publish('t', 'a');
      const out = await controller.messagingHistory('t');
      expect(out).toHaveLength(1);
    });
  });

  describe('messagingSubscribe', () => {
    it('always uses in-memory store (SDK is pub/poll)', () => {
      const out = controller.messagingSubscribe({ topic: 't' });
      expect(out.subscriptionId).toBeDefined();
      // Even in cluster mode, subscribe stays in-memory by design
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      const out2 = controller.messagingSubscribe({ topic: 't' });
      expect(out2.subscriptionId).toBeDefined();
    });
  });

  // ── Status ───────────────────────────────────────────────────────────────

  describe('status', () => {
    it('reports memory mode when not registered', () => {
      const out = controller.status();
      expect(out.mode).toBe('memory');
      expect(out.appId).toBeNull();
    });

    it('reports cluster mode when registered', () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      (baasMock.getAppId as jest.Mock).mockReturnValue('app-x');
      const out = controller.status();
      expect(out.mode).toBe('cluster');
      expect(out.appId).toBe('app-x');
    });
  });

  // ── Storage delete (DELETE /baas/storage/:id) ────────────────────────────

  describe('storageDownload', () => {
    it('is never cached and never rendered on the app origin, whatever type the uploader chose', async () => {
      (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      baasMock.storageDownload = jest
        .fn()
        .mockResolvedValue({ buffer: Buffer.from('<script>1</script>'), contentType: 'text/html' });
      const headers: Record<string, string> = {};
      const res = {
        setHeader: (name: string, value: string) => void (headers[name.toLowerCase()] = value),
        status: () => res,
        send: jest.fn(),
      };
      await controller.storageDownload('Qm1', res as never, 'Bearer cust-jwt');
      expect(headers).toMatchObject({
        'cache-control': 'private, no-store',
        'content-disposition': 'attachment',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'; sandbox",
      });
      expect(res.send).toHaveBeenCalledWith(Buffer.from('<script>1</script>'));
    });
  });

  describe('storageDelete', () => {
    describe('in-memory mode', () => {
      it('removes a stored file by fileId (204, no body)', async () => {
        const rec = store.storeFile({
          originalname: 'a.txt',
          mimetype: 'text/plain',
          size: 3,
          buffer: Buffer.from('abc'),
        });
        await expect(controller.storageDelete(rec.fileId)).resolves.toBeUndefined();
        expect(store.listFiles()).toHaveLength(0);
        expect(baasMock.storageDelete).not.toHaveBeenCalled();
      });

      it('404s on unknown fileId', async () => {
        await expect(controller.storageDelete('missing-id')).rejects.toBeInstanceOf(NotFoundException);
      });

      it('does not accept cid as a delete key in fallback mode', async () => {
        const rec = store.storeFile({
          originalname: 'a.txt',
          mimetype: 'text/plain',
          size: 3,
          buffer: Buffer.from('abc'),
        });
        await expect(controller.storageDelete(rec.cid)).rejects.toBeInstanceOf(NotFoundException);
        expect(store.listFiles()).toHaveLength(1);
      });
    });

    describe('cluster mode', () => {
      beforeEach(() => {
        (baasMock.isRegistered as jest.Mock).mockReturnValue(true);
      });

      it('proxies to BaasService.storageDelete with the cid path param', async () => {
        (baasMock.storageDelete as jest.Mock).mockResolvedValue({ success: true });
        await expect(controller.storageDelete('bafy-cluster')).resolves.toBeUndefined();
        // 2nd arg = forwarded end-user session token (undefined: no auth header).
        expect(baasMock.storageDelete).toHaveBeenCalledWith('bafy-cluster', undefined);
      });

      it('throws 404 when the SDK reports success:false', async () => {
        (baasMock.storageDelete as jest.Mock).mockResolvedValue({ success: false });
        await expect(controller.storageDelete('bafy-missing')).rejects.toBeInstanceOf(NotFoundException);
      });

      it('a cluster failure propagates — the shared in-memory store is never touched in cluster mode', async () => {
        (baasMock.storageDelete as jest.Mock).mockRejectedValue(new ServiceUnavailableException('cluster down'));
        const rec = store.storeFile({
          originalname: 'a.txt',
          mimetype: 'text/plain',
          size: 3,
          buffer: Buffer.from('abc'),
        });
        await expect(controller.storageDelete(rec.fileId, 'Bearer cust-jwt')).rejects.toBeInstanceOf(
          ServiceUnavailableException,
        );
        expect(store.listFiles()).toHaveLength(1);
      });
    });
  });
});
