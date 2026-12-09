import { Test, TestingModule } from '@nestjs/testing';
import { TokensController } from '../../modules/tokens/tokens.controller';
import { TokensService } from '../../modules/tokens/tokens.service';
import { BaasService } from '../../services/baas.service';

describe('TokensController', () => {
  let controller: TokensController;

  const mockTokensService = {
    create: jest.fn().mockResolvedValue({ tokenId: '0.0.55555', chain: 'hedera' }),
    getInfo: jest.fn().mockResolvedValue({
      tokenId: '0.0.55555',
      name: 'Test Token',
      symbol: 'TT',
      decimals: 8,
    }),
    mint: jest.fn().mockResolvedValue({ status: 'SUCCESS', tokenId: '0.0.55555' }),
    burn: jest.fn().mockResolvedValue({ status: 'SUCCESS', tokenId: '0.0.55555' }),
    pause: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    unpause: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    freeze: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    unfreeze: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    enableKyc: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    disableKyc: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
    wipe: jest.fn().mockResolvedValue({ status: 'SUCCESS' }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TokensController],
      // Open mode: the @AppOwnerOnly() guard on POST /api/tokens passes (see app-owner-only.spec.ts).
      providers: [
        { provide: TokensService, useValue: mockTokensService },
        { provide: BaasService, useValue: { isRegistered: () => false } },
      ],
    }).compile();

    controller = module.get<TokensController>(TokensController);
  });

  describe('create', () => {
    it('should create a token', async () => {
      const dto = {
        chain: 'hedera' as const,
        name: 'Test Token',
        symbol: 'TT',
        decimals: 8,
        initialSupply: '1000',
        type: 'fungible' as const,
        validatorTimestamp: '1706000000',
        validatorTopicId: '0.0.111',
        immutable: true,
      };
      const result = (await controller.create(dto)) as any;
      expect(result.tokenId).toBe('0.0.55555');
      expect(mockTokensService.create).toHaveBeenCalledWith(dto);
    });
  });

  describe('getInfo', () => {
    it('should get token info', async () => {
      const result = (await controller.getInfo('hedera', '0.0.55555')) as any;
      expect(result.tokenId).toBe('0.0.55555');
      expect(result.name).toBe('Test Token');
      expect(mockTokensService.getInfo).toHaveBeenCalledWith('hedera', '0.0.55555');
    });
  });

  describe('mint', () => {
    it('should mint tokens', async () => {
      const dto = { amount: '500' };
      const result = (await controller.mint('hedera', '0.0.55555', dto)) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.mint).toHaveBeenCalledWith('hedera', '0.0.55555', dto);
    });
  });

  describe('burn', () => {
    it('should burn tokens', async () => {
      const dto = { amount: '100' };
      const result = (await controller.burn('hedera', '0.0.55555', dto)) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.burn).toHaveBeenCalledWith('hedera', '0.0.55555', dto);
    });
  });

  describe('pause', () => {
    it('should pause a token', async () => {
      const result = (await controller.pause('hedera', '0.0.55555')) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.pause).toHaveBeenCalledWith('hedera', '0.0.55555');
    });
  });

  describe('unpause', () => {
    it('should unpause a token', async () => {
      const result = (await controller.unpause('hedera', '0.0.55555')) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.unpause).toHaveBeenCalledWith('hedera', '0.0.55555');
    });
  });

  describe('freeze', () => {
    it('should freeze an account for a token', async () => {
      const result = (await controller.freeze('hedera', '0.0.55555', {
        accountId: '0.0.12345',
      })) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.freeze).toHaveBeenCalledWith('hedera', '0.0.55555', '0.0.12345');
    });
  });

  describe('unfreeze', () => {
    it('should unfreeze an account for a token', async () => {
      const result = (await controller.unfreeze('hedera', '0.0.55555', {
        accountId: '0.0.12345',
      })) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.unfreeze).toHaveBeenCalledWith('hedera', '0.0.55555', '0.0.12345');
    });
  });

  describe('enableKyc', () => {
    it('should enable KYC for an account', async () => {
      const result = (await controller.enableKyc('hedera', '0.0.55555', {
        accountId: '0.0.12345',
      })) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.enableKyc).toHaveBeenCalledWith('hedera', '0.0.55555', '0.0.12345');
    });
  });

  describe('disableKyc', () => {
    it('should disable KYC for an account', async () => {
      const result = (await controller.disableKyc('hedera', '0.0.55555', {
        accountId: '0.0.12345',
      })) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.disableKyc).toHaveBeenCalledWith('hedera', '0.0.55555', '0.0.12345');
    });
  });

  describe('wipe', () => {
    it('should wipe tokens from an account', async () => {
      const result = (await controller.wipe('hedera', '0.0.55555', {
        accountId: '0.0.12345',
        amount: '500',
      })) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTokensService.wipe).toHaveBeenCalledWith(
        'hedera',
        '0.0.55555',
        '0.0.12345',
        '500'
      );
    });
  });
});
