import { BaasStoreService } from '../../services/baas-store.service';

describe('BaasStoreService', () => {
  let store: BaasStoreService;

  beforeEach(() => {
    store = new BaasStoreService();
  });

  describe('db', () => {
    it('insert + findOne + findAll + update + remove round-trip', () => {
      // The store stamps createdAt/updatedAt from the wall clock; insert+update
      // in the same millisecond made the `updatedAt !== createdAt` assertion
      // flaky. Pin the clock and advance it 1ms so the comparison is
      // deterministic (and assert createdAt is preserved across the update).
      jest.useFakeTimers();
      try {
        jest.setSystemTime(new Date('2024-01-01T00:00:00.000Z'));
        const rec = store.insert('users', { name: 'a' });
        expect(rec.id).toBeDefined();
        expect(store.findOne('users', rec.id)).toEqual(rec);
        expect(store.findAll('users')).toHaveLength(1);

        jest.setSystemTime(new Date('2024-01-01T00:00:00.001Z'));
        const updated = store.update('users', rec.id, { name: 'b' });
        expect(updated?.data).toEqual({ name: 'b' });
        expect(updated?.createdAt).toBe(rec.createdAt);
        expect(new Date(updated!.updatedAt).getTime()).toBeGreaterThan(
          new Date(rec.createdAt).getTime(),
        );

        expect(store.remove('users', rec.id)).toBe(true);
        expect(store.findOne('users', rec.id)).toBeUndefined();
        expect(store.remove('users', rec.id)).toBe(false);
      } finally {
        jest.useRealTimers();
      }
    });

    it('update on missing id returns undefined', () => {
      expect(store.update('users', 'nope', {})).toBeUndefined();
    });

    it('findAll on empty collection returns []', () => {
      expect(store.findAll('empty')).toEqual([]);
    });
  });

  describe('storage', () => {
    it('storeFile + listFiles round-trip', () => {
      const f = { originalname: 'a.txt', mimetype: 'text/plain', size: 3, buffer: Buffer.from('abc') };
      const rec = store.storeFile(f);
      expect(rec.fileId).toBeDefined();
      expect(rec.cid.startsWith('bafy')).toBe(true);
      expect(store.listFiles()).toHaveLength(1);
    });

    it('deleteFile removes by fileId and reports presence', () => {
      const f = { originalname: 'a.txt', mimetype: 'text/plain', size: 3, buffer: Buffer.from('abc') };
      const rec = store.storeFile(f);
      expect(store.listFiles()).toHaveLength(1);
      expect(store.deleteFile(rec.fileId)).toBe(true);
      expect(store.listFiles()).toHaveLength(0);
      // Second delete returns false — distinct semantics from "already gone"
      expect(store.deleteFile(rec.fileId)).toBe(false);
    });

    it('deleteFile by cid is rejected (in-memory key is fileId, cid is shared)', () => {
      const f = { originalname: 'a.txt', mimetype: 'text/plain', size: 3, buffer: Buffer.from('abc') };
      const rec = store.storeFile(f);
      expect(store.deleteFile(rec.cid)).toBe(false);
      expect(store.listFiles()).toHaveLength(1);
    });

    it('deleteFile of unknown id returns false (no throw)', () => {
      expect(store.deleteFile('does-not-exist')).toBe(false);
    });

    it('two uploads of same buffer share cid but have distinct fileIds (delete is per-upload)', () => {
      const f = { originalname: 'a.txt', mimetype: 'text/plain', size: 3, buffer: Buffer.from('abc') };
      const a = store.storeFile(f);
      const b = store.storeFile(f);
      expect(a.cid).toBe(b.cid);
      expect(a.fileId).not.toBe(b.fileId);
      expect(store.deleteFile(a.fileId)).toBe(true);
      expect(store.listFiles()).toHaveLength(1);
      expect(store.listFiles()[0].fileId).toBe(b.fileId);
    });
  });

  describe('messaging', () => {
    it('publish + history + subscribe', () => {
      store.publish('topic', 'hello');
      store.publish('topic', 'world');
      const hist = store.history('topic');
      expect(hist).toHaveLength(2);
      expect(hist[0].payload).toBe('hello');
      expect(hist[1].payload).toBe('world');

      const sub = store.subscribe('topic');
      expect(sub.subscriptionId).toBeDefined();
    });

    it('history caps at 200 messages (ring buffer)', () => {
      for (let i = 0; i < 250; i++) store.publish('topic', `m${i}`);
      const hist = store.history('topic');
      expect(hist).toHaveLength(200);
      // After 50 shifts, oldest message is m50
      expect(hist[0].payload).toBe('m50');
      expect(hist[199].payload).toBe('m249');
    });

    it('history for unknown topic is []', () => {
      expect(store.history('nope')).toEqual([]);
    });
  });
});
