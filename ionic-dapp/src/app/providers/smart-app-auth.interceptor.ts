/**
 * HSuite Native Connect
 * Copyright 2024-2025 HSuite (https://hsuite.finance)
 *
 * SPDX-License-Identifier: MIT
 */

import { HttpErrorResponse, HttpEvent, HttpHandler, HttpInterceptor, HttpRequest } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { from, Observable, throwError } from 'rxjs';
import { catchError, switchMap } from 'rxjs/operators';
import { environment } from '../../environments/environment';
import { SmartAppAuthService } from './smart-app-auth.service';

/**
 * Attaches the customer-session bearer to every smart-app request (the
 * cluster-mode guard rejects bare calls with "customer-session required" —
 * the symptom is widgets silently rendering empty). A 401 clears the cached
 * session and retries exactly once with a fresh one.
 */
@Injectable()
export class SmartAppAuthInterceptor implements HttpInterceptor {
  private readonly auth = inject(SmartAppAuthService);

  intercept(req: HttpRequest<unknown>, next: HttpHandler): Observable<HttpEvent<unknown>> {
    if (!req.url.startsWith(environment.smartAppUrl)) return next.handle(req);
    return this.send(req, next, true);
  }

  private send(req: HttpRequest<unknown>, next: HttpHandler, allowRetry: boolean): Observable<HttpEvent<unknown>> {
    return from(this.auth.headers()).pipe(
      switchMap((headers: Record<string, string>) =>
        next.handle(headers['Authorization'] ? req.clone({ setHeaders: headers }) : req),
      ),
      catchError((err: unknown) => {
        if (allowRetry && err instanceof HttpErrorResponse && err.status === 401) {
          this.auth.clear();
          return this.send(req, next, false);
        }
        return throwError(() => err);
      }),
    );
  }
}
