import { Test, TestingModule } from '@nestjs/testing';
import { SmartEngineService, SMART_ENGINE_CONFIG } from '@hsuite/smart-engines-sdk/nestjs';

// Mock the SmartEngineClient
jest.mock('@hsuite/smart-engines-sdk/nestjs', () => {
  const actual = jest.requireActual('@hsuite/smart-engines-sdk/nestjs');
  return {
    ...actual,
    SmartEngineClient: jest.fn().mockImplementation(() => ({
      getHealth: jest.fn().mockResolvedValue({ status: 'ok' }),
      getBaseUrl: jest.fn().mockReturnValue('https://validator.example.com'),
      isAuthenticated: jest.fn().mockReturnValue(true),
    })),
  };
});

describe('SmartEngineService', () => {
  let service: SmartEngineService;

  const mockConfig = {
    validatorBaseUrl: 'https://validator.example.com',
    apiKey: 'test-api-key',
    timeout: 30000,
    allowInsecure: false,
    testConnection: false,
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SmartEngineService,
        {
          provide: SMART_ENGINE_CONFIG,
          useValue: mockConfig,
        },
      ],
    }).compile();

    service = module.get<SmartEngineService>(SmartEngineService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should return false for isConnected when not initialized', () => {
    expect(service.isConnected()).toBe(false);
  });

  it('should throw when getClient called before initialization', () => {
    expect(() => service.getClient()).toThrow();
  });

  it('should initialize client on module init', async () => {
    await service.onModuleInit();
    expect(service.isConnected()).toBe(true);
    expect(service.getClient()).toBeDefined();
  });

  it('should return status information', async () => {
    await service.onModuleInit();
    const status = service.getStatus();
    expect(status.connected).toBe(true);
    expect(status.baseUrl).toBe('https://validator.example.com');
  });

  it('should provide BaaS client', async () => {
    await service.onModuleInit();
    const baasClient = service.getBaasClient();
    expect(baasClient).toBeDefined();
    expect(baasClient.getBaseUrl()).toBe('https://validator.example.com');
  });

  it('should shutdown cleanly', async () => {
    await service.onModuleInit();
    expect(service.isConnected()).toBe(true);

    await service.onModuleDestroy();
    expect(service.isConnected()).toBe(false);
  });
});
