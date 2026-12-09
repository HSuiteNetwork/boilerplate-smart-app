#!/usr/bin/env node
/**
 * Single-instance guard for the de-vendored @hsuite/native-connect-* packages.
 *
 * WHY: StandaloneWalletAdapter (wallet-adapters) injects TransactionService/WalletContextService
 * from native-connect-angular. If npm resolves TWO copies of native-connect-angular (one for the
 * app, one nested under adapters/shell/app-host as a bundled dep), the adapter observes a different
 * wallet session than the app → double-connect + DI drift + a meaningless assertPortVersion. The
 * published adapters/shell/app-host MUST declare angular + ui as PEER deps so one instance is shared.
 *
 * This fails if any @hsuite/native-connect-* resolves to >1 distinct version in the install tree.
 * Run AFTER de-vendoring (`pnpm install`); before that the vendored packages aren't in node_modules
 * and the check reports only the already-npm packages (client/sdk/types) — still a valid smoke test.
 *
 * pnpm-first (this repo): reads the flattened `node_modules/.pnpm` store, whose dir names encode
 * `@hsuite+native-connect-<x>@<version>`. Falls back to a recursive node_modules scan for npm/yarn.
 */
import { readdirSync, existsSync, readFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RED = (s) => `\x1b[31m${s}\x1b[0m`;
const GREEN = (s) => `\x1b[32m${s}\x1b[0m`;
const YELLOW = (s) => `\x1b[33m${s}\x1b[0m`;

const SCOPE = '@hsuite/native-connect-';
/** package name → Set<version> */
const found = new Map();
const add = (name, version) => {
  if (!name.startsWith(SCOPE)) return;
  if (!found.has(name)) found.set(name, new Set());
  found.get(name).add(version);
};

/** Locate the nearest node_modules (app-local, then workspace root). */
function nodeModulesDirs() {
  const dirs = [];
  let dir = appDir;
  for (let i = 0; i < 6; i++) {
    const nm = join(dir, 'node_modules');
    if (existsSync(nm)) dirs.push(nm);
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs;
}

// pnpm store: node_modules/.pnpm/@hsuite+native-connect-angular@2.1.1_<peers>/node_modules/...
function scanPnpmStore(nm) {
  const store = join(nm, '.pnpm');
  if (!existsSync(store)) return;
  for (const entry of readdirSync(store)) {
    // decode `@hsuite+native-connect-angular@2.1.1_<peerhash>`
    const m = entry.match(/^@hsuite\+native-connect-([a-z-]+)@([0-9][^_]*)/);
    if (m) add(`${SCOPE}${m[1]}`, m[2]);
  }
}

// generic recursive scan (npm/yarn, and app-local direct deps)
function scanTree(nm, depth = 0) {
  if (depth > 6 || !existsSync(nm)) return;
  const scope = join(nm, '@hsuite');
  if (existsSync(scope)) {
    for (const pkgDir of readdirSync(scope)) {
      const pj = join(scope, pkgDir, 'package.json');
      if (existsSync(pj)) {
        try {
          const { name, version } = JSON.parse(readFileSync(pj, 'utf8'));
          add(name, version);
        } catch {
          /* ignore */
        }
      }
      // nested node_modules (bundled deps — the thing we're hunting)
      scanTree(join(scope, pkgDir, 'node_modules'), depth + 1);
    }
  }
}

for (const nm of nodeModulesDirs()) {
  scanPnpmStore(nm);
  scanTree(nm);
}

if (found.size === 0) {
  console.log(YELLOW('⚠ No @hsuite/native-connect-* found in node_modules — run after `pnpm install` (post de-vendor).'));
  process.exit(0);
}

let dup = false;
for (const [name, versions] of [...found].sort()) {
  const list = [...versions].sort();
  if (list.length > 1) {
    dup = true;
    console.log(RED(`✗ ${name} → ${list.length} versions: ${list.join(', ')}  (bundled-dep drift — must be a PEER dep)`));
  } else {
    console.log(GREEN(`✓ ${name} → ${list[0]}`));
  }
}

if (dup) {
  console.log(RED('\nMultiple instances detected. The coexistence (adapter shares the app session) is broken.'));
  console.log(YELLOW('Fix: ensure adapters/widget-shell/app-host declare native-connect-angular + ui as peerDependencies, then re-install.'));
  process.exit(1);
}
console.log(GREEN('\n● Single instance of every @hsuite/native-connect-* — coexistence safe.'));
process.exit(0);
