/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 *
 * This file is part of HSuite Native Connect. For commercial licensing,
 * visit https://hsuite.finance/licensing
 */

import { CommonModule } from '@angular/common';
import { Component, inject, OnInit, OnDestroy } from '@angular/core';
import { IonicModule } from '@ionic/angular';
import { Router, NavigationEnd } from '@angular/router';
import { addIcons } from 'ionicons';
import {
  homeOutline,
  gridOutline,
  sunnyOutline,
  moonOutline,
  checkmarkCircle,
  cloudOfflineOutline,
  globeOutline,
  syncOutline,
  gitBranchOutline,
  flashOutline,
} from 'ionicons/icons';
import { ThemeService } from '../services';
import { BreakpointObserver } from '@angular/cdk/layout';
import { Subject, takeUntil, filter } from 'rxjs';
import {
  CustomerSessionCoordinator,
  CustomerSignOutBannerComponent,
  WalletButtonComponent,
} from '@hsuite/native-connect-angular';
import { TransportStatusIndicatorComponent } from '../components/transport-status-indicator/transport-status-indicator.component';
import { AppNavbarComponent, type NavItem } from '@hsuite/native-connect-widget-shell';

/**
 * Metadata describing a single tab entry in the XRPL DEX dApp shell.
 */
type TabRoute = {
  /** Router path for the tab outlet. */
  path: string;
  /** Tab identifier consumed by IonTabs. */
  id: string;
  /** Display label surfaced in the tab bar. */
  label: string;
  /** Ionicon name used for the tab button. */
  icon: string;
};

@Component({
  selector: 'app-tabs',
  standalone: true,
  imports: [
    CommonModule,
    IonicModule,
    AppNavbarComponent,
    TransportStatusIndicatorComponent,
    WalletButtonComponent,
    CustomerSignOutBannerComponent,
  ],
  templateUrl: 'tabs.page.html',
  styleUrls: ['tabs.page.scss'],
})
export class TabsPage implements OnInit, OnDestroy {
  protected readonly themeService = inject(ThemeService);
  private readonly router = inject(Router);
  private readonly breakpointObserver = inject(BreakpointObserver);
  /**
   * Keeps the smart-app customer session on the wallet's active account: a
   * disconnect or an account switch revokes the bearer on the host (HSTWEBDD-6).
   */
  private readonly customerSession = inject(CustomerSessionCoordinator);
  private readonly destroy$ = new Subject<void>();

  /**
   * Tabs surfaced in the primary navigation. Add one entry per hosted app; the
   * `path` must match a child route in tabs-routing.module.ts.
   */
  readonly tabs: TabRoute[] = [
    { id: 'home', path: '/tabs/home', label: 'Home', icon: 'home-outline' },
    { id: 'example', path: '/tabs/example', label: 'Example', icon: 'grid-outline' },
  ];

  /**
   * Mobile view state — drives the compact density of the transport indicator
   * and the wallet chip only.
   * The navbar's own layout collapse is space-driven (ResizeObserver in
   * AppNavbarComponent), independent of this flag.
   */
  isMobile = false;

  /** The active tab id, derived from the router URL (deep links + back button). */
  activeId = 'home';

  constructor() {
    addIcons({
      homeOutline,
      gridOutline,
      sunnyOutline,
      moonOutline,
      checkmarkCircle,
      cloudOfflineOutline,
      globeOutline,
      syncOutline,
      gitBranchOutline,
      flashOutline,
    });
  }

  ngOnInit(): void {
    this.setupBreakpointObserver();
    this.syncActiveId(this.router.url);
    this.router.events
      .pipe(
        filter((e): e is NavigationEnd => e instanceof NavigationEnd),
        takeUntil(this.destroy$),
      )
      .subscribe((e) => this.syncActiveId(e.urlAfterRedirects));
  }

  /** Highlight the tab whose path the current URL is under. */
  private syncActiveId(url: string): void {
    const match = this.tabs.find((t) => url.startsWith(t.path));
    this.activeId = match ? match.id : this.tabs[0].id;
  }

  /** Navbar item chosen → drive the router (the standalone host's nav engine). */
  onSelectTab(item: NavItem): void {
    const tab = this.tabs.find((t) => t.id === item.id);
    if (tab) {
      this.router.navigateByUrl(tab.path);
    }
  }

  /** Logo pressed → home. */
  goHome(): void {
    this.router.navigateByUrl('/tabs/home');
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  /**
   * Setup responsive breakpoint observer
   */
  private setupBreakpointObserver(): void {
    this.breakpointObserver
      .observe(['(max-width: 991px)'])
      .pipe(takeUntil(this.destroy$))
      .subscribe((result) => {
        this.isMobile = result.matches;
      });
  }

  /**
   * Toggle between dark and light themes
   * Called when the theme toggle button is clicked
   */
  toggleTheme(): void {
    this.themeService.toggleTheme();
  }
}
