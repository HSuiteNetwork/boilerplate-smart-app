import { Injectable, Logger } from '@nestjs/common';

/**
 * Performance Metrics Interface
 */
export interface PerformanceMetrics {
  endpoint: string;
  method: string;
  statusCode: number;
  duration: number;
  timestamp: number;
  apiKey?: string;
  userAgent?: string;
  contentLength?: number;
  success: boolean;
}

/**
 * Metrics Store
 *
 * Single source of truth for request-performance metrics. Owns the ring buffer
 * and the analytics aggregation that both `PerformanceInterceptor` (the writer,
 * wired as an `APP_INTERCEPTOR`) and `HealthController` (the reader) share.
 *
 * This MUST be a root singleton: registering it (or the interceptor) per-module
 * gives Nest one instance per provider, so the interceptor recording into one
 * ring buffer while the health controller reads from another always-empty one —
 * the split-brain bug that made `/api/health/analytics` perpetually empty.
 */
@Injectable()
export class MetricsStoreService {
  private readonly logger = new Logger(MetricsStoreService.name);
  private readonly metrics: PerformanceMetrics[] = [];
  private readonly maxMetricsHistory = 1000;

  /**
   * Record a single request's metrics into the shared ring buffer.
   */
  record(metrics: PerformanceMetrics): void {
    this.metrics.push(metrics);

    // Keep only recent metrics
    if (this.metrics.length > this.maxMetricsHistory) {
      this.metrics.splice(0, this.metrics.length - this.maxMetricsHistory);
    }

    // Log slow requests
    if (metrics.duration > 5000) {
      this.logger.warn(
        `Slow request detected: ${metrics.method} ${metrics.endpoint} took ${metrics.duration}ms`,
        { metrics }
      );
    }

    // Log errors
    if (!metrics.success) {
      this.logger.error(
        `Failed request: ${metrics.method} ${metrics.endpoint} [${metrics.statusCode}] in ${metrics.duration}ms`
      );
    }
  }

  /**
   * Get Performance Analytics
   */
  getAnalytics(timeRangeMs?: number) {
    const now = Date.now();
    const cutoff = timeRangeMs ? now - timeRangeMs : 0;
    const recentMetrics = this.metrics.filter(m => m.timestamp >= cutoff);

    if (recentMetrics.length === 0) {
      return { message: 'No metrics available for the specified time range' };
    }

    // Calculate statistics
    const durations = recentMetrics.map(m => m.duration);
    const successCount = recentMetrics.filter(m => m.success).length;
    const errorCount = recentMetrics.length - successCount;

    const avgDuration = durations.reduce((a, b) => a + b, 0) / durations.length;
    const maxDuration = Math.max(...durations);
    const minDuration = Math.min(...durations);

    // Calculate percentiles
    const sortedDurations = durations.sort((a, b) => a - b);
    const p50 = sortedDurations[Math.floor(sortedDurations.length * 0.5)];
    const p95 = sortedDurations[Math.floor(sortedDurations.length * 0.95)];
    const p99 = sortedDurations[Math.floor(sortedDurations.length * 0.99)];

    // Top endpoints by frequency
    const endpointCounts = recentMetrics.reduce((acc, m) => {
      const key = `${m.method} ${m.endpoint}`;
      acc[key] = (acc[key] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    const topEndpoints = Object.entries(endpointCounts)
      .sort(([,a], [,b]) => b - a)
      .slice(0, 10);

    // Error breakdown
    const errorsByStatus = recentMetrics
      .filter(m => !m.success)
      .reduce((acc, m) => {
        acc[m.statusCode] = (acc[m.statusCode] || 0) + 1;
        return acc;
      }, {} as Record<number, number>);

    return {
      timeRange: timeRangeMs ? `Last ${timeRangeMs / 1000}s` : 'All time',
      totalRequests: recentMetrics.length,
      successRate: `${((successCount / recentMetrics.length) * 100).toFixed(2)}%`,
      errorRate: `${((errorCount / recentMetrics.length) * 100).toFixed(2)}%`,
      performance: {
        avgDuration: `${avgDuration.toFixed(2)}ms`,
        minDuration: `${minDuration}ms`,
        maxDuration: `${maxDuration}ms`,
        percentiles: {
          p50: `${p50}ms`,
          p95: `${p95}ms`,
          p99: `${p99}ms`,
        },
      },
      topEndpoints: topEndpoints.map(([endpoint, count]) => ({ endpoint, count })),
      errorsByStatus,
      requestsPerMinute: this.calculateRPM(recentMetrics),
    };
  }

  private calculateRPM(metrics: PerformanceMetrics[]): number {
    if (metrics.length === 0) return 0;

    const timeSpanMs = Date.now() - metrics[0].timestamp;
    const minutes = timeSpanMs / (1000 * 60);
    return minutes > 0 ? metrics.length / minutes : 0;
  }

  /**
   * Get Health Status based on performance metrics
   */
  getHealthStatus() {
    const recentMetrics = this.metrics.filter(m =>
      m.timestamp > Date.now() - 5 * 60 * 1000 // Last 5 minutes
    );

    if (recentMetrics.length === 0) {
      return { status: 'unknown', reason: 'No recent metrics' };
    }

    const errorRate = recentMetrics.filter(m => !m.success).length / recentMetrics.length;
    const avgDuration = recentMetrics.reduce((sum, m) => sum + m.duration, 0) / recentMetrics.length;

    if (errorRate > 0.1) { // >10% error rate
      return { status: 'unhealthy', reason: `High error rate: ${(errorRate * 100).toFixed(1)}%` };
    }

    if (avgDuration > 10000) { // >10s average response time
      return { status: 'degraded', reason: `Slow response time: ${avgDuration.toFixed(0)}ms` };
    }

    return { status: 'healthy', reason: 'All metrics within normal range' };
  }
}
