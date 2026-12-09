import { Test, TestingModule } from '@nestjs/testing';
import { SmartEngineService } from '@hsuite/smart-engines-sdk/nestjs';
import { HealthController } from '../../modules/health/health.controller';
import { BaasService } from '../../services/baas.service';
import { MetricsStoreService } from '../../services/metrics-store.service';

describe('HealthController', () => {
  let controller: HealthController;

  const smartEngine = {
    isConnected: jest.fn().mockReturnValue(true),
    getClient: jest.fn().mockReturnValue({
      getHealth: jest.fn().mockResolvedValue({ status: 'ok', gatewayId: 'gateway-1' }),
    }),
  };

  const baas = {
    isRegistered: jest.fn().mockReturnValue(false),
    getAppId: jest.fn().mockReturnValue(null),
    getHostUrl: jest.fn().mockReturnValue('https://host.example'),
  };

  const perf = {
    getHealthStatus: jest.fn().mockReturnValue({ status: 'healthy' }),
    getAnalytics: jest.fn().mockReturnValue({ requestsPerMinute: 0, errorRate: '0%', performance: { avgDuration: '1ms' } }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: SmartEngineService, useValue: smartEngine },
        { provide: BaasService, useValue: baas },
        { provide: MetricsStoreService, useValue: perf },
      ],
    }).compile();
    controller = module.get(HealthController);
  });

  it('GET /api/health returns status ok + connection summary', () => {
    const out = controller.getHealth();
    expect(out.status).toBe('ok');
    expect(out.sdk).toBe('connected');
    expect(out.baas.registered).toBe(false);
    expect(out.baas.hostUrl).toBe('https://host.example');
    expect(out.timestamp).toBeDefined();
  });

  it('GET /api/health/sdk hits the SDK client', async () => {
    const out = await controller.getSdkHealth();
    expect(out.status).toBe('ok');
    const v = out.validator as unknown as { gatewayId: string };
    expect(v.gatewayId).toBe('gateway-1');
  });

  it('GET /api/health/metrics returns connection + perf info', () => {
    const out = controller.getMetrics();
    expect(out.connections.sdk).toBe(true);
    expect(out.connections.baas).toBe(false);
    expect(out.uptime).toBeGreaterThanOrEqual(0);
  });

  it('GET /api/health/detailed returns combined health + healthScore', async () => {
    const out = await controller.getDetailedHealth();
    expect(out.healthScore).toBeGreaterThan(0);
    expect(out.healthScore).toBeLessThanOrEqual(100);
    expect(out.performance.status).toBe('healthy');
  });

  it('GET /api/health/analytics passes timeRange through (seconds → ms)', () => {
    controller.getAnalytics('60');
    expect(perf.getAnalytics).toHaveBeenLastCalledWith(60_000);
    controller.getAnalytics();
    expect(perf.getAnalytics).toHaveBeenLastCalledWith(3_600_000);
  });
});
