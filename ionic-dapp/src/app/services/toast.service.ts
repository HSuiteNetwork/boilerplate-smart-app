/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { Injectable, inject } from '@angular/core';
import { ToastController } from '@ionic/angular/standalone';
import { addIcons } from 'ionicons';
import {
  checkmarkCircle,
  closeCircle,
  warning,
  informationCircle,
  hourglassOutline,
} from 'ionicons/icons';

/**
 * Compact toast notification service for dApp
 *
 * Design principles:
 * - Compact, snackbar-style messages (single line preferred)
 * - No emojis - uses Ionicons for visual feedback
 * - Theme-sensitive via CSS variables
 * - Short durations to avoid cluttering the UI
 */
@Injectable({
  providedIn: 'root',
})
export class ToastService {
  private readonly toastController = inject(ToastController);

  constructor() {
    addIcons({
      checkmarkCircle,
      closeCircle,
      warning,
      informationCircle,
      hourglassOutline,
    });
  }

  /**
   * Show a success toast
   */
  async success(message: string): Promise<void> {
    await this.show({
      message,
      type: 'success',
      icon: 'checkmark-circle',
      duration: 2500,
    });
  }

  /**
   * Show an error toast
   */
  async error(message: string, error?: unknown): Promise<void> {
    let displayMessage = message;

    // Append error details if provided and short enough
    if (error) {
      const errorText =
        error instanceof Error ? error.message : typeof error === 'string' ? error : '';
      if (errorText && errorText.length < 60) {
        displayMessage = `${message}: ${errorText}`;
      }
    }

    await this.show({
      message: displayMessage,
      type: 'danger',
      icon: 'close-circle',
      duration: 4000,
    });
  }

  /**
   * Show a warning toast
   */
  async warning(message: string): Promise<void> {
    await this.show({
      message,
      type: 'warning',
      icon: 'warning',
      duration: 3000,
    });
  }

  /**
   * Show an info toast
   */
  async info(message: string): Promise<void> {
    await this.show({
      message,
      type: 'primary',
      icon: 'information-circle',
      duration: 2500,
    });
  }

  /**
   * Show a loading toast (dismissible manually)
   */
  async loading(message: string): Promise<HTMLIonToastElement> {
    const toast = await this.toastController.create({
      message,
      icon: 'hourglass-outline',
      position: 'top',
      duration: 0,
      buttons: [{ icon: 'close', role: 'cancel' }],
      cssClass: 'toast-loading toast-compact',
    });

    await toast.present();
    return toast;
  }

  /**
   * Show transaction success
   */
  async transactionSuccess(data: {
    type: 'signed' | 'submitted';
    ledger: string;
    txHash?: string;
    txId?: string;
  }): Promise<void> {
    const { type, ledger, txHash, txId } = data;
    const action = type === 'signed' ? 'signed' : 'submitted';
    const id = txHash ? this.truncate(txHash, 8, 6) : txId ? txId : '';
    const message = id
      ? `Transaction ${action} on ${ledger} (${id})`
      : `Transaction ${action} on ${ledger}`;

    await this.success(message);
  }

  /**
   * Show account selection toast
   */
  async accountSelected(data: {
    label?: string;
    address: string;
    ledger: string;
    network: string;
  }): Promise<void> {
    const { label, address, ledger, network } = data;
    const name = label || this.truncate(address, 6, 4);
    await this.info(`Using ${name} on ${ledger} ${network}`);
  }

  /**
   * Show connection success
   */
  async connectionSuccess(data: { protocol: string; accountCount: number }): Promise<void> {
    const { protocol, accountCount } = data;
    const accounts = accountCount === 1 ? '1 account' : `${accountCount} accounts`;
    await this.success(`Connected via ${protocol} (${accounts})`);
  }

  /**
   * Show disconnection
   */
  async disconnected(protocol?: string): Promise<void> {
    const message = protocol ? `Disconnected from ${protocol}` : 'Wallet disconnected';
    await this.info(message);
  }

  /**
   * Generic show method - compact styling
   */
  private async show(options: {
    message: string;
    type: string;
    icon: string;
    duration: number;
  }): Promise<void> {
    const { message, type, icon, duration } = options;

    const toast = await this.toastController.create({
      message,
      duration,
      position: 'top',
      icon,
      buttons: [{ icon: 'close', role: 'cancel' }],
      cssClass: `toast-${type} toast-compact`,
      animated: true,
    });

    await toast.present();
  }

  /**
   * Truncate string for display
   */
  private truncate(str: string, startChars: number, endChars: number): string {
    if (str.length <= startChars + endChars + 3) return str;
    return `${str.substring(0, startChars)}...${str.substring(str.length - endChars)}`;
  }
}
