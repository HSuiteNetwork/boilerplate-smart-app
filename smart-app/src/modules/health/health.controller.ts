import { Controller, Get, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse, ApiBearerAuth, ApiQuery } from '@nestjs/swagger';
import { SmartEngineService } from '@hsuite/smart-engines-sdk/nestjs';
import { Public } from '../../auth/public.decorator';
import { BaasService } from '../../services/baas.service';
import { MetricsStoreService } from '../../services/metrics-store.service';

@Controller('api/health')
@ApiTags('health')
export class HealthController {
  constructor(
    private readonly smartEngine: SmartEngineService,
    private readonly baas: BaasService,
    private readonly metricsStore: MetricsStoreService,
  ) {}

  @Get()
  @Public()
  @ApiOperation({ summary: 'Basic health check' })
  @ApiResponse({ status: 200, description: 'Service is healthy' })
  getHealth() {
    return {
      status: 'ok',
      timestamp: new Date().toISOString(),
      sdk: this.smartEngine.isConnected() ? 'connected' : 'disconnected',
      baas: {
        registered: this.baas.isRegistered(),
        appId: this.baas.getAppId(),
        hostUrl: this.baas.getHostUrl(),
        // `endpoints` was removed from the SDK response in 3.1 (DeploymentClient.init
        // returns only { appId, registry }). Endpoints are implicit on hostUrl now.
      },
    };
  }

  @Get('sdk')
  @ApiBearerAuth('jwt')
  @ApiOperation({ summary: 'SDK health check (includes validator status)' })
  @ApiResponse({ status: 200, description: 'SDK and validator health' })
  async getSdkHealth() {
    // The upstream validator/host health surface being unreachable must NOT fail
    // this app's own health proxy. A host predating the SDK getHealth contract
    // (which calls GET <hostUrl>/api/v3/health) 404s, and any transient upstream
    // error would otherwise surface as a 500. Mirror getDetailedHealth: report
    // degraded with the upstream error instead of throwing.
    try {
      const client = this.smartEngine.getClient();
      const health = await client.getHealth();
      return {
        status: 'ok',
        timestamp: new Date().toISOString(),
        validator: health,
      };
    } catch (error) {
      return {
        status: 'degraded',
        timestamp: new Date().toISOString(),
        validator: { status: 'error', message: (error as Error).message },
      };
    }
  }

  @Get('detailed')
  @ApiBearerAuth('jwt')
  @ApiOperation({ summary: 'Detailed health check with performance metrics' })
  @ApiResponse({ status: 200, description: 'Comprehensive system health' })
  async getDetailedHealth() {
    const perfHealth = this.metricsStore.getHealthStatus();
    const basicHealth = await this.getHealth();
    
    let validatorHealth;
    try {
      const client = this.smartEngine.getClient();
      validatorHealth = await client.getHealth();
    } catch (error) {
      validatorHealth = { status: 'error', message: (error as Error).message };
    }

    // System metrics
    const systemMetrics = {
      uptime: process.uptime(),
      memory: process.memoryUsage(),
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
    };

    return {
      ...basicHealth,
      performance: perfHealth,
      validator: validatorHealth,
      system: systemMetrics,
      healthScore: this.calculateHealthScore(basicHealth, perfHealth, validatorHealth),
    };
  }

  @Get('analytics')
  @ApiBearerAuth('jwt')
  @ApiOperation({ summary: 'API analytics and performance metrics' })
  @ApiQuery({ 
    name: 'timeRange', 
    required: false, 
    description: 'Time range in seconds (default: 3600 = 1 hour)',
    example: 3600 
  })
  @ApiResponse({ status: 200, description: 'API performance analytics' })
  getAnalytics(@Query('timeRange') timeRange?: string) {
    const timeRangeMs = timeRange ? parseInt(timeRange) * 1000 : 3600000; // Default 1 hour
    return this.metricsStore.getAnalytics(timeRangeMs);
  }

  @Get('metrics')
  @ApiBearerAuth('jwt')
  @ApiOperation({ summary: 'System metrics for monitoring' })
  @ApiResponse({ status: 200, description: 'System monitoring metrics' })
  getMetrics() {
    const performanceHealth = this.metricsStore.getHealthStatus();
    const analytics = this.metricsStore.getAnalytics(300000); // Last 5 minutes
    
    return {
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      memory: {
        used: Math.round(process.memoryUsage().heapUsed / 1024 / 1024),
        total: Math.round(process.memoryUsage().heapTotal / 1024 / 1024),
        external: Math.round(process.memoryUsage().external / 1024 / 1024),
      },
      performance: performanceHealth,
      api: {
        requestsPerMinute: (analytics as any).requestsPerMinute || 0,
        errorRate: (analytics as any).errorRate || '0%',
        avgResponseTime: (analytics as any).performance?.avgDuration || '0ms',
      },
      connections: {
        sdk: this.smartEngine.isConnected(),
        baas: this.baas.isRegistered(),
      },
    };
  }

  private calculateHealthScore(basicHealth: any, perfHealth: any, validatorHealth: any): number {
    let score = 100;

    // Deduct for disconnected services
    if (!basicHealth.sdk || basicHealth.sdk !== 'connected') score -= 20;
    if (!basicHealth.baas?.registered) score -= 15;

    // Deduct for performance issues
    switch (perfHealth.status) {
      case 'unhealthy':
        score -= 30;
        break;
      case 'degraded':
        score -= 15;
        break;
    }

    // Deduct for validator issues
    if (validatorHealth?.status === 'error') score -= 25;

    return Math.max(0, score);
  }
}
