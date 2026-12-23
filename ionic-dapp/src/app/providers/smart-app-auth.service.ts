/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { Injectable, inject } from '@angular/core';
import { CUSTOMER_SESSION_ACCOUNT, CustomerSessionService } from '@hsuite/native-connect-angular';
import { CustomerSessionError } from '@hsuite/smart-engines-sdk/customer-session';
import { SmartAppTargetService } from './customer-session.providers';

/**
 * The customer-session headers of a smart-app request.
 *
 * @description
 * The session itself is `@hsuite/native-connect-angular`'s
 * `CustomerSessionService` (see `customer-session.providers.ts`): the same
 * challenge → wallet-sign → verify flow the e2e harness drives in node
 * (`smart-app/test/e2e/_harness.ts`), straight against the host. The
 * backend's cluster-mode guard rejects bare calls with "customer-session
 * required"; open mode needs no auth (health says not registered → `{}`
 * headers, requests pass unauthenticated).
 */
@Injectable({ providedIn: 'root' })
export class SmartAppAuthService {
  private readonly targets = inject(SmartAppTargetService);
  private readonly accounts = inject(CUSTOMER_SESSION_ACCOUNT);
  private readonly session = inject(CustomerSessionService);

  /**
   * Headers for a smart-app request: the bearer, signing in first when there
   * is none. `{}` when no auth is needed or possible; a failed sign-in is
   * logged and the request goes out bare, so the backend's guard answers it.
   */
  async headers(): Promise<Record<string, string>> {
    if (!(await this.targets.target())) return {}; // open mode
    if (!this.accounts.activeAccount()) return {}; // no wallet yet: let the guard speak
    try {
      await this.session.ensureSession();
    } catch (error) {
      console.warn(signInFailure(error));
      return {};
    }
    const bearer = this.session.getBearer();
    return bearer ? { Authorization: `Bearer ${bearer}` } : {};
  }

  /**
   * The host refused the bearer: sign out, revoking it, so the next request
   * signs in again.
   */
  async signOut(): Promise<void> {
    await this.session.logout();
  }
}

function signInFailure(error: unknown): string {
  if (error instanceof CustomerSessionError && error.statusCode >= 400 && error.statusCode < 500) {
    return `customer sign-in refused by the host (${error.statusCode}): ${error.message}`;
  }
  return `customer sign-in failed: ${error instanceof Error ? error.message : String(error)}`;
}
