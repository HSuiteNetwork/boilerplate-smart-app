/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: LicenseRef-MITNC-1.0
 */

/**
 * The interceptor attaches the customer bearer to smart-app requests only, and
 * a 401 signs the customer out, revoking the refused bearer on the host
 * (HSTWEBDD-6), before the one retry with a fresh session.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Injector } from '@angular/core';
import { HttpErrorResponse, HttpRequest, HttpResponse, type HttpEvent, type HttpHandler } from '@angular/common/http';
import { firstValueFrom, of, throwError, type Observable } from 'rxjs';
import { environment } from '../../environments/environment';
import { SmartAppAuthInterceptor } from './smart-app-auth.interceptor';
import { SmartAppAuthService } from './smart-app-auth.service';

function setup(bearers: string[]) {
  const auth = {
    headers: vi.fn(async () => ({ Authorization: `Bearer ${bearers.shift() ?? 'none'}` })),
    signOut: vi.fn(async () => undefined),
  };
  const injector = Injector.create({
    providers: [{ provide: SmartAppAuthService, useValue: auth }, SmartAppAuthInterceptor],
  });
  return { auth, interceptor: injector.get(SmartAppAuthInterceptor) };
}

/** A handler that answers each request in turn: a status, or 200. */
function handler(statuses: number[]) {
  const seen: Array<string | null> = [];
  const next: HttpHandler = {
    handle: (req: HttpRequest<unknown>): Observable<HttpEvent<unknown>> => {
      seen.push(req.headers.get('Authorization'));
      const status = statuses.shift() ?? 200;
      return status === 200
        ? of(new HttpResponse({ status: 200 }))
        : throwError(() => new HttpErrorResponse({ status, url: req.url }));
    },
  };
  return { next, seen };
}

const smartAppRequest = () => new HttpRequest('GET', `${environment.smartAppUrl}/entities`);

describe('SmartAppAuthInterceptor', () => {
  afterEach(() => vi.restoreAllMocks());

  it('attaches the bearer to a smart-app request', async () => {
    const { interceptor } = setup(['tok-1']);
    const { next, seen } = handler([200]);

    await firstValueFrom(interceptor.intercept(smartAppRequest(), next));

    expect(seen).toEqual(['Bearer tok-1']);
  });

  it('leaves other requests alone', async () => {
    const { interceptor, auth } = setup(['tok-1']);
    const { next, seen } = handler([200]);

    await firstValueFrom(interceptor.intercept(new HttpRequest('GET', 'https://elsewhere.example/x'), next));

    expect(seen).toEqual([null]);
    expect(auth.headers).not.toHaveBeenCalled();
  });

  it('a 401 signs out (revoking the refused bearer) and retries once with a fresh one', async () => {
    const { interceptor, auth } = setup(['tok-1', 'tok-2']);
    const { next, seen } = handler([401, 200]);

    await firstValueFrom(interceptor.intercept(smartAppRequest(), next));

    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(seen).toEqual(['Bearer tok-1', 'Bearer tok-2']);
  });

  it('a second 401 is returned, not retried again', async () => {
    const { interceptor, auth } = setup(['tok-1', 'tok-2']);
    const { next, seen } = handler([401, 401]);

    await expect(firstValueFrom(interceptor.intercept(smartAppRequest(), next))).rejects.toBeInstanceOf(
      HttpErrorResponse,
    );
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(2);
  });
});
