/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: MIT
 */

import { Injectable, inject } from '@angular/core';
import { WALLET_PORT, type PortAccount } from '@hsuite/native-connect-wallet-adapters';
// The light subpath (~7 KB, no xrpl / zod / ML-DSA): the SDK root entry is one
// CommonJS bundle webpack cannot tree-shake. `sdk-only-engines-access.spec.ts`
// refuses any other SDK entry in this app.
import { CustomerSessionClient, CustomerSessionError } from '@hsuite/smart-engines-sdk/customer-session';
import { environment } from '../../environments/environment';

/**
 * Browser-side customer session for smart-app calls — the same
 * challenge → wallet-sign → verify flow the e2e harness drives in node
 * (`smart-app/test/e2e/_harness.ts`), run by the SDK's
 * `CustomerSessionClient.login` straight against the host the backend reports
 * in `/api/health`, scoped to the appId it reports there. The wallet signs
 * through WALLET_PORT, so the key never leaves it; the browser holds no app
 * credential, only the customer's own short-lived bearer. The backend's
 * cluster-mode guard rejects bare calls with "customer-session required";
 * open mode needs no auth at all (health says not registered → `{}` headers,
 * requests pass unauthenticated).
 */
@Injectable({ providedIn: 'root' })
export class SmartAppAuthService {
  private readonly port = inject(WALLET_PORT);
  private token: string | null = null;
  private inflight: Promise<Record<string, string>> | null = null;

  /** Drop the cached session (401 path) so the next call re-authenticates. */
  clear(): void {
    this.token = null;
  }

  /** Headers for a smart-app request; `{}` when no auth is needed or possible. */
  headers(): Promise<Record<string, string>> {
    if (this.token) return Promise.resolve({ Authorization: `Bearer ${this.token}` });
    this.inflight ??= this.acquire().finally(() => (this.inflight = null));
    return this.inflight;
  }

  private async acquire(): Promise<Record<string, string>> {
    // Discovery uses fetch, NOT HttpClient — the interceptor would recurse.
    const health = (await fetch(`${environment.smartAppUrl}/api/health`)
      .then((r) => r.json())
      .catch(() => null)) as { baas?: { registered?: boolean; appId?: string | null; hostUrl?: string | null } } | null;
    const appId = health?.baas?.appId;
    const hostUrl = health?.baas?.hostUrl;
    if (!health?.baas?.registered || !appId || !hostUrl) return {}; // open mode

    const account = this.signingAccount();
    if (!account) return {}; // no connected account yet — let the guard speak

    const client = new CustomerSessionClient(hostUrl, undefined, isLocalDevHost(hostUrl));
    try {
      const session = await client.login(
        {
          appId,
          chain: account.ledgerId,
          address: account.address,
          signFn: async (challenge) => {
            const signed = await this.port.signMessage({ account, message: challenge, encoding: 'utf-8' });
            return { signature: signed.signature, publicKey: signed.publicKey, caipChainId: signed.caipChainId };
          },
        },
        // Each attempt is a wallet prompt: one retry, and only on the host's
        // cross-cluster "challenge not found" 401 (the SDK retries nothing else).
        2,
      );
      // Only the bearer is kept, in memory; the rest of the host's answer is dropped.
      this.token = session.token;
      return { Authorization: `Bearer ${this.token}` };
    } catch (error) {
      // No session: the request goes out bare and the backend's guard answers it.
      if (error instanceof CustomerSessionError && error.statusCode >= 400 && error.statusCode < 500) {
        console.warn(`customer sign-in refused by the host (${error.statusCode}): ${error.message}`);
      } else {
        console.warn(`customer sign-in failed: ${(error as Error)?.message ?? String(error)}`);
      }
      return {};
    }
  }

  /** XRPL is the smart-app's canonical dev-auth chain — prefer the xrpl account, else the first connected one. */
  private signingAccount(): PortAccount | null {
    const accounts = this.port.accounts();
    return accounts.find((a) => a.ledgerId === 'xrpl') ?? accounts[0] ?? null;
  }
}

/**
 * The SDK refuses plain `http://` unless told otherwise; allow it only toward a
 * local development host (the open-mode / e2e stack), never a remote one.
 */
function isLocalDevHost(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]');
  } catch {
    return false;
  }
}
