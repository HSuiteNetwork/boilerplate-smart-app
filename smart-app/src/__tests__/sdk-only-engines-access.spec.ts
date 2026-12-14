/**
 * SDK-ONLY guard: no source file reaches a Smart Engines route by hand.
 *
 * Every call to the engines (smart-host / gateway) goes through
 * `@hsuite/smart-engines-sdk`, which owns the route table, the auth headers,
 * the customer-identity tier per route and the platform-paid sponsorship
 * policy. A hand-built `/api/v3/...` request skips all of that: it is how the
 * old `ownerHttp` passthrough sent an `?owner=` filter the host never read, a
 * withdraw body naming a `source` the host ignores, and a token prepare whose
 * name/symbol the host dropped (it reads them from `metadata` only).
 *
 * This spec parses every non-test `.ts` file in `smart-app/src` AND
 * `ionic-dapp/src` with the TypeScript compiler and fails on:
 *
 *  1. any string or template literal naming an engines route
 *     (`/api/v3/...`, `/api/functions/...`, `/api/auth/...`, ...). Comments are
 *     not literals, so prose may still name a route;
 *  2. any reach into the SDK client's private transport
 *     (`(client as unknown as { http: HttpClient }).http`), or an import of
 *     the SDK's raw `HttpClient` type, which only that reach needs;
 *  3. the backend customer-session relay (`/api/customer-session/challenge|verify`)
 *     the dapp used before SDK 11.1. The dapp now signs its customer in against
 *     the host directly with the SDK's `CustomerSessionClient.login`; a literal
 *     naming the relay (a controller path, or a dapp URL) means it came back;
 *  4. an `ionic-dapp` import of any SDK entry other than the light
 *     `@hsuite/smart-engines-sdk/customer-session` subpath. The root entry is
 *     one CommonJS bundle (`xrpl`, `zod`, ML-DSA) webpack cannot tree-shake.
 *
 * The smart-app's OWN routes (`/api/health`, `/api/docs`, ...) are not engines
 * routes and are not matched.
 *
 * If this fails, call the SDK method for that route. If the SDK has no method
 * for it, that is an SDK gap: raise it upstream instead of adding a bypass.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import * as ts from 'typescript';

const REPO_ROOT = join(__dirname, '..', '..', '..');
const SCANNED_ROOTS = ['smart-app/src', 'ionic-dapp/src'];

/** Engines route prefixes. The smart-app's own `/api/health` etc. are not here. */
const ENGINES_ROUTE = /\/api\/(?:v3|functions|auth|entities|agents|receipts|transactions|baas|discovery|rules)(?:\/|\b)/;

/** The backend sign-in relay removed with SDK 11.1 (both legs, and the controller path). */
const REMOVED_RELAY_ROUTE = /(?:^|\/)api\/customer-session(?:\/|$)/;

/** The only SDK entry the browser bundle may load. */
const DAPP_SDK_ENTRY = '@hsuite/smart-engines-sdk/customer-session';

/** Reaching past the SDK's typed sub-clients into its raw transport. */
const TRANSPORT_REACH = /as\s+unknown\s+as\s*\{\s*http\s*:/;

/** True for test-only files, which may hit routes to prove the SDK's behaviour. */
function isTestFile(rel: string): boolean {
  const parts = rel.split(sep);
  return (
    /\.(spec|test)\.ts$/.test(rel) ||
    parts.includes('__tests__') ||
    parts.includes('testing') ||
    // smart-app's in-process test harnesses (fake host, app harness).
    rel.startsWith(join('smart-app', 'src', 'test') + sep)
  );
}

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listTsFiles(full));
    else if (name.endsWith('.ts') && !name.endsWith('.d.ts')) out.push(full);
  }
  return out;
}

export type Violation = {
  file: string;
  line: number;
  text: string;
  rule: 'engines-route' | 'transport-reach' | 'removed-relay' | 'dapp-heavy-sdk-entry';
};

/** Every violation in one source text. Exported shape kept local; used by the self-test below. */
function scanSource(file: string, source: string): Violation[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.ES2022, true);
  const found: Violation[] = [];
  const at = (node: ts.Node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;

  const visit = (node: ts.Node): void => {
    const literalText =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
        ? node.text
        : undefined;
    if (literalText !== undefined && ENGINES_ROUTE.test(literalText)) {
      found.push({ file, line: at(node), text: literalText.slice(0, 120), rule: 'engines-route' });
    }
    if (literalText !== undefined && REMOVED_RELAY_ROUTE.test(literalText)) {
      found.push({ file, line: at(node), text: literalText.slice(0, 120), rule: 'removed-relay' });
    }
    const specifier =
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : ts.isCallExpression(node) &&
            (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
              (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
            node.arguments[0] &&
            ts.isStringLiteral(node.arguments[0])
          ? node.arguments[0].text
          : undefined;
    if (
      specifier !== undefined &&
      file.startsWith('ionic-dapp' + sep) &&
      specifier.startsWith('@hsuite/smart-engines-sdk') &&
      specifier !== DAPP_SDK_ENTRY
    ) {
      found.push({ file, line: at(node), text: specifier, rule: 'dapp-heavy-sdk-entry' });
    }
    if (ts.isAsExpression(node) && TRANSPORT_REACH.test(node.getText(sf))) {
      found.push({ file, line: at(node), text: node.getText(sf).slice(0, 120), rule: 'transport-reach' });
    }
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.startsWith('@hsuite/smart-engines-sdk') &&
      node.importClause?.namedBindings &&
      ts.isNamedImports(node.importClause.namedBindings) &&
      node.importClause.namedBindings.elements.some((e) => (e.propertyName ?? e.name).text === 'HttpClient')
    ) {
      found.push({ file, line: at(node), text: 'import { HttpClient } from the SDK', rule: 'transport-reach' });
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('SDK-only engines access (no raw HTTP to an engines route)', () => {
  const files = SCANNED_ROOTS.flatMap((root) =>
    listTsFiles(join(REPO_ROOT, root))
      .map((full) => relative(REPO_ROOT, full))
      .filter((rel) => !isTestFile(rel)),
  );

  it('scans both apps (a guard that reads nothing passes everything)', () => {
    // Floors well under today's counts, so removing the chain-ops plane (docs/ai/slim-down.md) keeps it green.
    expect(files.filter((f) => f.startsWith('smart-app' + sep)).length).toBeGreaterThan(40);
    expect(files.filter((f) => f.startsWith('ionic-dapp' + sep)).length).toBeGreaterThan(30);
    // The three files that used to hold the bypasses are in scope.
    expect(files).toEqual(
      expect.arrayContaining([
        join('smart-app', 'src', 'services', 'baas.service.ts'),
        join('smart-app', 'src', 'modules', 'entities', 'entities.service.ts'),
        join('ionic-dapp', 'src', 'app', 'providers', 'smart-app-auth.service.ts'),
      ]),
    );
    // The relay's controller is deleted, not merely unregistered.
    expect(files).not.toContain(join('smart-app', 'src', 'modules', 'customer-session', 'customer-session.controller.ts'));
  });

  it('the dapp signs its customer in, and out, through the SDK customer-session subpath', () => {
    const rel = join('ionic-dapp', 'src', 'app', 'providers', 'customer-session.providers.ts');
    const source = readFileSync(join(REPO_ROOT, rel), 'utf8');
    expect(source).toContain(`from '${DAPP_SDK_ENTRY}'`);
    expect(source).toMatch(/\.login\(/);
    expect(source).toMatch(/\.end\(/);
  });

  it('flags the bypass shapes it exists to catch (self-test)', () => {
    const bad = [
      "this.ownerHttp().post(`/api/v3/baas/entities/${id}/withdraw/prepare`, body);",
      "http.post(`${hostUrl}/api/v3/baas/customer-session/challenge`, {});",
      "fetch(host + '/api/functions/' + appId);",
      'const t = (this.client as unknown as { http: HttpClient }).http;',
      "import { BaasClient, type HttpClient } from '@hsuite/smart-engines-sdk';",
    ].join('\n');
    const hits = scanSource('sample.ts', bad);
    expect(hits.map((h) => h.line).sort()).toEqual([1, 2, 3, 4, 5]);

    const relay = [
      "@Controller('api/customer-session')",
      'fetch(`${environment.smartAppUrl}/api/customer-session/challenge`, {});',
      "this.post(base + '/api/customer-session/verify', body);",
    ].join('\n');
    expect(scanSource('relay.ts', relay).map((h) => [h.line, h.rule])).toEqual([
      [1, 'removed-relay'],
      [2, 'removed-relay'],
      [3, 'removed-relay'],
    ]);

    const dappFile = join('ionic-dapp', 'src', 'x.ts');
    const heavy = [
      "import { BaasClient } from '@hsuite/smart-engines-sdk';",
      "export { Rules } from '@hsuite/smart-engines-sdk';",
      "const m = await import('@hsuite/smart-engines-sdk/nestjs');",
      "import { CustomerSessionClient } from '@hsuite/smart-engines-sdk/customer-session';",
    ].join('\n');
    expect(scanSource(dappFile, heavy).map((h) => [h.line, h.rule])).toEqual([
      [1, 'dapp-heavy-sdk-entry'],
      [2, 'dapp-heavy-sdk-entry'],
      [3, 'dapp-heavy-sdk-entry'],
    ]);
    // The backend may load the root entry.
    expect(scanSource(join('smart-app', 'src', 'x.ts'), heavy)).toEqual([]);

    const fine = [
      '// prose may name /api/v3/baas/entities in a comment',
      "this.http.get(`${this.baseUrl}/api/health`);",
      "exclude: ['/api/(.*)'],",
      'await baas.entities.prepareWithdraw(id, body, { onBehalfOf: token });',
      '// prose may name the old /api/customer-session/verify relay in a comment',
      "@Controller('api/customers')",
    ].join('\n');
    expect(scanSource('fine.ts', fine)).toEqual([]);
  });

  it('no non-test source calls an engines route without the SDK', () => {
    const violations = files.flatMap((rel) => scanSource(rel, readFileSync(join(REPO_ROOT, rel), 'utf8')));
    expect(violations.map((v) => `${v.file}:${v.line} [${v.rule}] ${v.text}`)).toEqual([]);
  });
});
