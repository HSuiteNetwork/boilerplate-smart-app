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
 * Vitest setup for the xrpl-dex ionic-dapp.
 *
 * Mirrors the `@hsuite/native-connect-widget-shell` house test-setup
 * pattern: the JIT compiler is
 * loaded so that the partially-compiled @Injectable/@Component declarations
 * shipped by `@hsuite/native-connect-angular` (fesm2022 partial output) and
 * by the moved standalone DEX components can be lowered at runtime without a
 * full AOT step.
 *
 * The moved DEX widget specs are all DOM-free: services and components are
 * instantiated via `new` or `runInInjectionContext(Injector.create(...), …)`,
 * never through `TestBed.createComponent`. They need only the JIT compiler to
 * lower the partial-compiled declarations. zone.js is loaded too (harmless,
 * and ready for any future fakeAsync/async spec) but no DOM and no Angular
 * testing environment bootstrap is required for the current suite.
 */

// JIT compiler — must load before any partial-compiled declaration is imported.
import '@angular/compiler';

// Zone.js (and the testing zone patch) for any future async/fakeAsync spec.
import 'zone.js';
import 'zone.js/testing';
