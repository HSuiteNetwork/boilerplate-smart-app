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
 * Bare network names accepted by the connection modal's `network` input.
 */
export type PinnedNetwork = 'mainnet' | 'testnet';

/**
 * Derives the bare network name to pin the connection modal to from a
 * ledger-qualified network identifier (e.g. `'hedera:testnet'` → `'testnet'`).
 *
 * The dApp pins its network from `environment.networkId`, so the user
 * is never shown — and cannot change — the network-selection step. Anything
 * that is not explicitly mainnet falls back to `'testnet'` so a malformed or
 * unexpected id can never silently route a user onto a real-asset network.
 *
 * @param networkId - Ledger-qualified network id, e.g. `'hedera:mainnet'`.
 * @returns The bare network name to pass to the connection modal.
 */
export function pinnedNetworkFrom(networkId: string): PinnedNetwork {
  return networkId.includes('mainnet') ? 'mainnet' : 'testnet';
}
