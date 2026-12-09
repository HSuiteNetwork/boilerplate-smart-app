/** @type {import('jest').Config} */
module.exports = {
  displayName: 'smart-app',
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: '.',
  roots: ['<rootDir>/src'],
  testMatch: ['**/__tests__/**/*.ts', '**/*.spec.ts', '**/*.test.ts'],
  transform: {
    '^.+\\.tsx?$': [
      'ts-jest',
      {
        tsconfig: {
          target: 'ES2022',
          module: 'CommonJS',
          lib: ['ES2022'],
          // Tests intentionally relax `strict` so the app doesn't need
          // every test mock to satisfy production-grade DTO shapes. The real
          // gate is `tsc` against the src tsconfig.
          strict: false,
          esModuleInterop: true,
          skipLibCheck: true,
          forceConsistentCasingInFileNames: true,
          resolveJsonModule: true,
          experimentalDecorators: true,
          emitDecoratorMetadata: true,
          // `bundler` resolution honors the SDK package's `exports` map
          // (so `@hsuite/smart-engines-sdk/nestjs` resolves to its dist
          // entry) without requiring `module: 'node16'` — which would
          // force-ESM in the test transformer and break CJS jest mocks.
          // Plain `node` resolution does NOT honor exports maps, so direct
          // `import from '@hsuite/smart-engines-sdk/nestjs'` in a test
          // file fails TS2307 even though the SDK is installed and the
          // subpath is exported. `bundler` is the simplest fix.
          moduleResolution: 'bundler',
          baseUrl: '.',
          // Pin test-time ambient types to Jest + Node only. Otherwise TS
          // auto-picks up `@types/jasmine` (transitively installed via Angular
          // packages at the workspace root) which collides with `@types/jest`
          // — e.g. jasmine's `Matchers<T>` lacks `.rejects/.resolves`,
          // `toHaveLength`, `.objectContaining`, `it.each`, etc., causing
          // every async/array assertion in the smart-app tests to fail TS
          // compile even though Jest provides them at runtime.
          types: ['jest', 'node', 'multer'],
        },
      },
    ],
    // The SDK root entry transitively loads ESM-only packages (`@noble/*`,
    // `@xrplf/*`, `xrpl`) shipped as `.js`/`.mjs` with `export` syntax. ts-jest
    // only transforms `.tsx?`, so these need babel-jest (with preset-env's CJS
    // transform) to run under the CommonJS jest runtime. Paired with the
    // `transformIgnorePatterns` whitelist below.
    '^.+\\.m?jsx?$': ['babel-jest', { presets: [['@babel/preset-env', { targets: { node: 'current' } }]] }],
  },
  // The real SDK root entry (`@hsuite/smart-engines-sdk`, used by the Rules
  // builder) eagerly `require`s `xrpl`, which pulls in
  // `@xrplf/isomorphic` -> a nested `@noble/hashes` that ships as untranspiled
  // ESM (`type: module`). Jest's default `transformIgnorePatterns` skips all of
  // `node_modules`, so that raw `export` syntax reaches the CJS runtime and
  // throws `SyntaxError: Unexpected token 'export'`. Whitelist these specific
  // packages for ts-jest transformation so specs can build real rules. Specs
  // that only touch the `/nestjs` subpath mock it and never hit this path.
  // Allow the offending packages to be transformed at ANY nesting depth — the
  // ESM `@noble/hashes` that actually throws is nested under
  // `@xrplf/isomorphic/node_modules/@noble/hashes`, so a single leading
  // `/node_modules/` anchor isn't enough. This matches any `node_modules/`
  // boundary that is NOT immediately followed by one of the allowed packages.
  // The SDK itself is NOT on the list: since 11.1 its CJS bundle `require`s
  // `xrpl` statically (11.0.1's `xrplWalletFundWith` used a native
  // `await import('xrpl')`, which Jest's VM refuses).
  transformIgnorePatterns: ['node_modules/(?!(.*/)?(xrpl|ripple-binary-codec|ripple-address-codec|ripple-keypairs|@xrplf|@noble|@scure)/)'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts', '!src/**/index.ts'],
  coverageDirectory: 'coverage',
  testTimeout: 30000,
  verbose: true,
};
