import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FunctionOwnershipRegistry } from '../function-ownership-registry';

/**
 * Direct coverage for the ownership registry: the in-memory API, the
 * empty-persistPath no-op (tests must never touch disk), and the
 * sibling-file persistence (path derivation + load/save round-trip), mirroring
 * UserAgentRegistry's `.<sibling>.json` semantics.
 */
describe('FunctionOwnershipRegistry', () => {
  describe('in-memory API (empty persistPath → no disk)', () => {
    let reg: FunctionOwnershipRegistry;
    beforeEach(() => {
      reg = new FunctionOwnershipRegistry('');
    });

    it('getOwner is undefined for an unrecorded (app-owned) function', () => {
      expect(reg.getOwner('fn-x')).toBeUndefined();
      expect(reg.getParamSchema('fn-x')).toBeUndefined();
    });

    it('setOwner records the owner', () => {
      reg.setOwner('fn-1', 'rAlice');
      expect(reg.getOwner('fn-1')).toBe('rAlice');
    });

    it('the param schema survives a re-recorded owner, and the owner a new schema', () => {
      const schema = [{ name: 'to', type: 'string' }];
      reg.setOwner('fn-1', 'rAlice');
      reg.setParamSchema('fn-1', schema);
      reg.setOwner('fn-1', 'rAlice');
      expect(reg.getParamSchema('fn-1')).toEqual(schema);
      reg.setParamSchema('fn-1', [{ name: 'amount', type: 'number' }]);
      expect(reg.getOwner('fn-1')).toBe('rAlice');
    });

    it('delete drops the record (reverts to app-owned)', () => {
      reg.setOwner('fn-1', 'rAlice');
      reg.delete('fn-1');
      expect(reg.getOwner('fn-1')).toBeUndefined();
    });

    it('empty persistPath writes no file', () => {
      // An empty persistPath disables persistence: siblingPath() → '' so persist()
      // early-returns before ever touching disk. We assert this registry neither
      // CREATES nor MODIFIES the cwd sibling — snapshotting its state rather than
      // asserting plain absence, because a locally running dev server writes its
      // OWN `.functions-ownership.json` there (gitignored runtime state, invariant
      // #10). That file's mere presence must not fail this test.
      const sibling = join(process.cwd(), '.functions-ownership.json');
      const before = existsSync(sibling) ? statSync(sibling).mtimeMs : null;

      reg.setOwner('fn-1', 'rAlice');
      reg.setParamSchema('fn-1', [{ name: 'to', type: 'string' }]);

      const after = existsSync(sibling) ? statSync(sibling).mtimeMs : null;
      expect(after).toBe(before); // no create (null→null) and no rewrite (mtime unchanged)
    });
  });

  describe('persistence (sibling file beside the resolved persistPath)', () => {
    let dir: string;
    let persistPath: string;
    let siblingPath: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'fn-own-'));
      persistPath = join(dir, '.agent-templates.json');
      siblingPath = join(dir, '.functions-ownership.json');
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    it('writes a .functions-ownership.json sibling on setOwner', () => {
      const reg = new FunctionOwnershipRegistry(persistPath);
      reg.setOwner('fn-1', 'rAlice');
      expect(existsSync(siblingPath)).toBe(true);
      const raw = JSON.parse(readFileSync(siblingPath, 'utf8'));
      expect(raw['fn-1']).toMatchObject({ owner: 'rAlice' });
    });

    it('reloads the persisted map in a fresh instance (cross-restart reuse)', () => {
      const a = new FunctionOwnershipRegistry(persistPath);
      a.setOwner('fn-1', 'rAlice');
      a.setParamSchema('fn-1', [{ name: 'to', type: 'string' }]);

      const b = new FunctionOwnershipRegistry(persistPath);
      expect(b.getOwner('fn-1')).toBe('rAlice');
      expect(b.getParamSchema('fn-1')).toEqual([{ name: 'to', type: 'string' }]);
    });

    it("drops an older file's local `paused` flag: pause is the host's", () => {
      writeFileSync(
        siblingPath,
        JSON.stringify({ 'fn-1': { owner: 'rAlice', paused: true }, 'fn-2': { owner: 'rBob', paused: true } }),
      );
      const reg = new FunctionOwnershipRegistry(persistPath);
      expect(reg.getOwner('fn-1')).toBe('rAlice');
      // A write to ANOTHER record re-persists the whole map as loaded: fn-1 is untouched by it.
      reg.setParamSchema('fn-2', [{ name: 'to', type: 'string' }]);
      const raw = JSON.parse(readFileSync(siblingPath, 'utf8'));
      expect(raw['fn-1']).toEqual({ owner: 'rAlice' });
      expect(raw['fn-2']).not.toHaveProperty('paused');
    });

    it('a corrupt sibling file degrades to empty (no throw)', () => {
      writeFileSync(siblingPath, '{ not json');
      const reg = new FunctionOwnershipRegistry(persistPath);
      expect(reg.getOwner('fn-1')).toBeUndefined();
    });
  });
});
