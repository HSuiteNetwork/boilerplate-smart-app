import { FunctionsStoreService } from '../functions-store.service';

/**
 * Unit coverage for the in-memory (open-mode) store's source surface: `getCode`
 * backs the "view source" feature for functions deployed into the store.
 */
describe('FunctionsStoreService (open-mode source)', () => {
  let store: FunctionsStoreService;

  beforeEach(() => {
    store = new FunctionsStoreService();
  });

  describe('getCode', () => {
    it('returns undefined for an unknown function', () => {
      expect(store.getCode('nope')).toBeUndefined();
    });

    it('returns the code captured at deploy time', () => {
      const deployed = store.deploy({ name: 'x', code: 'DEPLOY_CODE' });
      expect(store.getCode(deployed.functionId)).toBe('DEPLOY_CODE');
    });

    it('returns undefined after the function is removed', () => {
      const deployed = store.deploy({ name: 'x', code: 'BODY' });
      expect(store.getCode(deployed.functionId)).toBe('BODY');
      store.remove(deployed.functionId);
      expect(store.getCode(deployed.functionId)).toBeUndefined();
    });
  });
});
