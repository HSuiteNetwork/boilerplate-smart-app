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
 * Shared base64 encoder for `port.submit` payloads (`port.submit` takes a
 * base64 STRING). There is exactly ONE base64 implementation in this app: the
 * audited `bytesToBase64` from `@hsuite/native-connect-wallet-adapters`
 * (chunk-safe, used by every adapter). This module re-exports it under the
 * local name `uint8ToBase64` so the wallet submit path reads naturally while
 * staying DRY — no forked encoder, no inline `btoa` loop to drift from the canonical one.
 */
export { bytesToBase64 as uint8ToBase64 } from '@hsuite/native-connect-wallet-adapters';
