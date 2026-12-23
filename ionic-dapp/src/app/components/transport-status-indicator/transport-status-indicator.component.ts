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
 * @file transport-status-indicator.component.ts
 * @description Transport status indicator component that shows the current
 * transport layer state (Nostr relay vs P2P) to users.
 *
 * This component addresses Issue #16: "Transport State Not Visible in dApp UI"
 * from the PRODUCTION_READINESS_PLAN.md
 *
 * Features:
 * - Shows current transport type (Nostr/P2P/Hybrid)
 * - Connection quality indicator
 * - Relay name or P2P status
 * - Tooltip with additional details
 */

import { Component, inject, computed, input, Signal } from '@angular/core';
import { CommonModule } from '@angular/common';
import { IonicModule } from '@ionic/angular';
import { UnifiedWalletService } from '@hsuite/native-connect-angular';

/**
 * Transport state configuration for display
 */
interface TransportDisplayConfig {
  /** Icon to show for this state */
  icon: string;
  /** Label text */
  label: string;
  /** CSS color class */
  colorClass: string;
  /** Detailed description */
  description: string;
  /** Quality indicator (0-3) */
  quality: number;
}

/**
 * Transport state display configurations
 */
const TRANSPORT_DISPLAY_CONFIG: Record<string, TransportDisplayConfig> = {
  idle: {
    icon: 'cloud-offline-outline',
    label: 'Disconnected',
    colorClass: 'status-disconnected',
    description: 'No wallet connected',
    quality: 0,
  },
  'nostr-only': {
    icon: 'globe-outline',
    label: 'Relay',
    colorClass: 'status-relay',
    description: 'Connected via Nostr relay',
    quality: 2,
  },
  upgrading: {
    icon: 'sync-outline',
    label: 'Upgrading',
    colorClass: 'status-upgrading',
    description: 'Establishing P2P connection...',
    quality: 2,
  },
  'p2p-partial': {
    icon: 'git-branch-outline',
    label: 'Hybrid',
    colorClass: 'status-hybrid',
    description: 'Partial P2P with relay fallback',
    quality: 2,
  },
  'p2p-connected': {
    icon: 'flash-outline',
    label: 'P2P',
    colorClass: 'status-p2p',
    description: 'Direct P2P connection (fastest)',
    quality: 3,
  },
  'p2p-failed': {
    icon: 'globe-outline',
    label: 'Relay',
    colorClass: 'status-relay',
    description: 'P2P failed, using relay fallback',
    quality: 1,
  },
};

@Component({
  selector: 'app-transport-status-indicator',
  standalone: true,
  imports: [CommonModule, IonicModule],
  templateUrl: './transport-status-indicator.component.html',
  styleUrls: ['./transport-status-indicator.component.scss'],
})
export class TransportStatusIndicatorComponent {
  private readonly wallet = inject(UnifiedWalletService);

  /** Whether to show in compact mode (icon only) */
  compact = input<boolean>(false);

  /** Whether to show the tooltip on hover */
  showTooltip = input<boolean>(true);

  /** Current transport state from the wallet service */
  readonly transportState: Signal<string> = this.wallet.transportState;

  /** Whether the wallet is connected */
  readonly isConnected = computed(() => this.wallet.isConnected());

  /** Display configuration based on current state */
  readonly displayConfig = computed<TransportDisplayConfig>(() => {
    const state = this.transportState();
    return TRANSPORT_DISPLAY_CONFIG[state] || TRANSPORT_DISPLAY_CONFIG['idle'];
  });

  /** Quality bars to display (array of bar states) */
  readonly qualityBars = computed(() => {
    const quality = this.displayConfig().quality;
    return [
      { active: quality >= 1, class: quality >= 1 ? 'bar-active' : 'bar-inactive' },
      { active: quality >= 2, class: quality >= 2 ? 'bar-active' : 'bar-inactive' },
      { active: quality >= 3, class: quality >= 3 ? 'bar-active' : 'bar-inactive' },
    ];
  });

  /** CSS classes for the status indicator container */
  readonly containerClasses = computed(() => {
    const config = this.displayConfig();
    return {
      'transport-status': true,
      compact: this.compact(),
      [config.colorClass]: true,
      connected: this.isConnected(),
    };
  });
}
