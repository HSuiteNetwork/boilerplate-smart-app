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
 * Task 0 smoke test: proves the Vitest runner is wired for the dapp.
 * No Angular, no DOM, no DI — just a trivial assertion the runner must pass.
 */

import { describe, it, expect } from 'vitest';

describe('vitest runner', () => {
  it('runs a trivial assertion', () => {
    expect(1 + 1).toBe(2);
  });
});
