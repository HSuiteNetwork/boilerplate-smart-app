/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { pinnedNetworkFrom } from './connection-network';

describe('pinnedNetworkFrom', () => {
  it('maps a ledger-qualified Hedera mainnet id to "mainnet"', () => {
    expect(pinnedNetworkFrom('hedera:mainnet')).toBe('mainnet');
  });

  it('maps a ledger-qualified Hedera testnet id to "testnet"', () => {
    expect(pinnedNetworkFrom('hedera:testnet')).toBe('testnet');
  });

  it('maps a ledger-qualified XRPL mainnet id to "mainnet"', () => {
    expect(pinnedNetworkFrom('xrpl:mainnet')).toBe('mainnet');
  });

  it('defaults unknown or non-mainnet networks to "testnet" for safety', () => {
    expect(pinnedNetworkFrom('hedera:devnet')).toBe('testnet');
    expect(pinnedNetworkFrom('')).toBe('testnet');
  });
});
