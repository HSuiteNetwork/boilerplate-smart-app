/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

import { Injectable, inject, type Provider } from '@angular/core';
import type { CustomerSessionHost } from '@hsuite/native-connect-angular';
import { provideWidgetCustomerSession } from '@hsuite/native-connect-widget-shell';
// The light subpath (~7 KB, no xrpl / zod / ML-DSA): the SDK root entry is one
// CommonJS bundle webpack cannot tree-shake. `sdk-only-engines-access.spec.ts`
// refuses any other SDK entry in this app.
import { CustomerSessionClient } from '@hsuite/smart-engines-sdk/customer-session';
import { environment } from '../../environments/environment';

/** Where the customer signs in: the appId and host the backend reports in `/api/health`. */
export type SmartAppTarget = {
  readonly appId: string;
  readonly hostUrl: string;
};

type Health = {
  baas?: {
    registered?: boolean;
    appId?: string | null;
    hostUrl?: string | null;
  };
};

/**
 * The smart-app's sign-in target, from the backend's `/api/health`.
 *
 * @description
 * Open mode (not registered) has no target: requests go out bare and need no
 * session. A registered target is kept, so a bearer is always revoked on the
 * host that minted it; open mode is asked again on the next call. Discovery
 * uses fetch, not HttpClient: the auth interceptor would recurse.
 */
@Injectable({ providedIn: 'root' })
export class SmartAppTargetService {
  private known: Promise<SmartAppTarget | null> | null = null;

  /** @returns The registered target, or null in open mode or when the backend can't be read */
  target(): Promise<SmartAppTarget | null> {
    this.known ??= readTarget().then((target) => {
      if (!target) this.known = null;
      return target;
    });
    return this.known;
  }

  /**
   * @returns The registered target
   * @throws Error in open mode
   */
  async require(): Promise<SmartAppTarget> {
    const target = await this.target();
    if (!target) throw new Error('The smart-app is not registered: there is no customer session to sign in to.');
    return target;
  }
}

async function readTarget(): Promise<SmartAppTarget | null> {
  const health: Health | null = await fetch(`${environment.smartAppUrl}/api/health`)
    .then((response) => response.json())
    .catch(() => null);
  const appId = health?.baas?.appId;
  const hostUrl = health?.baas?.hostUrl;
  return health?.baas?.registered && appId && hostUrl ? { appId, hostUrl } : null;
}

/**
 * The SDK's `CustomerSessionClient` on the reported host. Plain `http://` is
 * allowed only toward a local development host (the open-mode / e2e stack).
 */
function smartAppHost(targets: SmartAppTargetService): CustomerSessionHost {
  let current: { hostUrl: string; client: CustomerSessionClient } | null = null;
  const client = async (): Promise<CustomerSessionClient> => {
    const { hostUrl } = await targets.require();
    if (current?.hostUrl !== hostUrl) {
      current = {
        hostUrl,
        client: new CustomerSessionClient(hostUrl, undefined, isLocalDevHost(hostUrl)),
      };
    }
    return current.client;
  };
  return {
    login: async (request, attempts) => (await client()).login(request, attempts),
    end: async (bearer) => (await client()).end(bearer),
  };
}

function isLocalDevHost(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]');
  } catch {
    return false;
  }
}

/**
 * The dapp's customer session (HSTWEBDD-6): widget-shell's WALLET_PORT
 * customer session, on the host and appId the backend reports. The wallet
 * signs the challenge through WALLET_PORT with the account the app shows, so
 * the key never leaves it; the browser holds only the customer's short-lived
 * bearer, and a disconnect or an account switch revokes it on the host.
 * Inject `CustomerSessionCoordinator` once so that happens.
 */
export function provideSmartAppCustomerSession(): Provider[] {
  return provideWidgetCustomerSession({
    host: () => smartAppHost(inject(SmartAppTargetService)),
    appId: () => {
      const targets = inject(SmartAppTargetService);
      return async () => (await targets.require()).appId;
    },
    network: environment.networkId.split(':')[1] || 'testnet',
  });
}
