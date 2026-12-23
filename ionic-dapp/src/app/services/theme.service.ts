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
 * @file theme.service.ts
 * @description Simplified theme service for HSuite Wallet DApp demo
 *
 * Minimal theme management supporting light/dark modes.
 * For production apps, use the full theme system from @hsuite/native-connect-ui.
 */

import { Injectable, signal, computed, effect } from '@angular/core';

/**
 * @service ThemeService
 * Simplified theme management for the dApp demo.
 * Supports only light/dark mode toggle with system preference detection.
 */
@Injectable({ providedIn: 'root' })
export class ThemeService {
  private readonly STORAGE_KEY = 'hsuite-dapp.theme';
  private readonly themeSignal = signal<'light' | 'dark'>('dark');

  /** Current theme ID */
  readonly currentThemeId = computed(() => this.themeSignal());

  /** Whether current theme is dark mode */
  readonly isDark = computed(() => this.themeSignal() === 'dark');

  constructor() {
    this.initialize();

    // Auto-apply theme changes to DOM
    effect(() => {
      const theme = this.themeSignal();
      this.applyTheme(theme);
    });
  }

  /**
   * Initialize theme from localStorage or system preference
   */
  private initialize(): void {
    const storedTheme = this.loadThemeFromStorage();

    if (storedTheme === 'light' || storedTheme === 'dark') {
      this.themeSignal.set(storedTheme);
    } else {
      // Use system preference
      const prefersDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      this.themeSignal.set(prefersDark ? 'dark' : 'light');
    }

    // Listen for system theme changes
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
      if (!this.loadThemeFromStorage()) {
        this.themeSignal.set(e.matches ? 'dark' : 'light');
      }
    });
  }

  /**
   * Toggle between dark and light themes
   */
  toggleTheme(): void {
    const newTheme = this.isDark() ? 'light' : 'dark';
    this.setTheme(newTheme);
  }

  /**
   * Set a specific theme
   * @param theme - 'light' or 'dark'
   */
  setTheme(theme: 'light' | 'dark'): void {
    this.themeSignal.set(theme);
    this.saveThemeToStorage(theme);
  }

  /**
   * Set theme by ID string
   */
  setThemeById(themeId: string): void {
    const theme = themeId === 'light' ? 'light' : 'dark';
    this.setTheme(theme);
  }

  /**
   * Apply theme to DOM
   */
  private applyTheme(theme: 'light' | 'dark'): void {
    const html = document.documentElement;
    const body = document.body;

    if (theme === 'dark') {
      html.classList.remove('ion-palette-light');
      html.classList.add('ion-palette-dark');
      body.classList.add('dark');
    } else {
      html.classList.remove('ion-palette-dark');
      html.classList.add('ion-palette-light');
      body.classList.remove('dark');
    }

    // Set color scheme meta
    document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', theme);
  }

  /**
   * Load theme preference from localStorage
   */
  private loadThemeFromStorage(): string | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      return localStorage.getItem(this.STORAGE_KEY);
    } catch {
      return null;
    }
  }

  /**
   * Save theme preference to localStorage
   */
  private saveThemeToStorage(theme: string): void {
    try {
      if (typeof localStorage === 'undefined') return;
      localStorage.setItem(this.STORAGE_KEY, theme);
    } catch {
      // Ignore storage errors
    }
  }

  /**
   * Get the effective theme
   */
  getEffectiveTheme(): 'light' | 'dark' {
    return this.themeSignal();
  }
}
