/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

/**
 * Vitest setup for the hsuite-wallet app.
 *
 * Why this file exists:
 *   Some wallet providers transitively import Ionic + Angular tokens whose
 *   factory closures were partially compiled for the Angular linker. When we
 *   construct services in a Vitest node environment (not Karma), the linker
 *   isn't present, so these factories fall back to the JIT compiler path.
 *   Importing `@angular/compiler` for side effects wires JIT in before any
 *   declaration runs, matching what `@angular/platform-browser-dynamic`
 *   normally does at app bootstrap.
 */
import '@angular/compiler';

/**
 * Polyfill IndexedDB in the Node test environment.
 *
 * Several wallet services (BiometricService, SecureWalletEncryptionService, …)
 * call `getSharedStorage()` in a field initializer, which eagerly kicks off an
 * `EncryptedIndexedDbStorage.initialize()` as a floating promise. In a Node env
 * with no `globalThis.indexedDB`, that promise rejects unhandled and Vitest
 * reports it as an error — failing the run even when every assertion passes.
 * `fake-indexeddb/auto` assigns the global so the eager init resolves cleanly.
 */
import 'fake-indexeddb/auto';
