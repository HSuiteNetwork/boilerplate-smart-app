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
 * Prevents Angular change detection from
 * running with certain Web Component callbacks
 */
(window as unknown as { __Zone_disable_customElements?: boolean }).__Zone_disable_customElements =
  true;
