import {
  Injectable,
  NestInterceptor,
  ExecutionContext,
  CallHandler,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import { tap, catchError } from 'rxjs/operators';
import { Request, Response } from 'express';
import { MetricsStoreService } from '../../services/metrics-store.service';

/**
 * Performance Monitoring Interceptor
 *
 * Measures each request and records it into the shared `MetricsStoreService`
 * singleton. It no longer owns the ring buffer or the analytics aggregation:
 * the interceptor (the writer) and the health controller (the reader) MUST share
 * one store instance, otherwise `/api/health/analytics` reads from an empty
 * buffer the interceptor never wrote to.
 */
@Injectable()
export class PerformanceInterceptor implements NestInterceptor {
  constructor(private readonly metricsStore: MetricsStoreService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest<Request>();
    const response = context.switchToHttp().getResponse<Response>();
    const startTime = Date.now();

    const { method, originalUrl, headers } = request;
    const apiKey = headers['x-api-key'] as string;
    const userAgent = headers['user-agent'];

    return next.handle().pipe(
      tap(() => {
        this.metricsStore.record({
          endpoint: originalUrl,
          method,
          statusCode: response.statusCode,
          duration: Date.now() - startTime,
          timestamp: startTime,
          apiKey: apiKey ? this.hashApiKey(apiKey) : undefined,
          userAgent,
          contentLength: response.get('content-length') ?
            parseInt(response.get('content-length')!) : undefined,
          success: true,
        });
      }),
      catchError((error) => {
        this.metricsStore.record({
          endpoint: originalUrl,
          method,
          statusCode: response.statusCode || 500,
          duration: Date.now() - startTime,
          timestamp: startTime,
          apiKey: apiKey ? this.hashApiKey(apiKey) : undefined,
          userAgent,
          success: false,
        });
        throw error;
      }),
    );
  }

  private hashApiKey(apiKey: string): string {
    // Simple hash for logging (first 8 chars + hash of rest)
    return apiKey.substring(0, 8) + '***';
  }
}
