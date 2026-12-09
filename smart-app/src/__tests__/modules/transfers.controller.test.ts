import { Test, TestingModule } from '@nestjs/testing';
import { TransfersController } from '../../modules/transfers/transfers.controller';
import { TransfersService } from '../../modules/transfers/transfers.service';
import { BaasService } from '../../services/baas.service';

describe('TransfersController', () => {
  let controller: TransfersController;

  const mockTransfersService = {
    execute: jest.fn().mockResolvedValue({
      transactionId: 'tx-001',
      status: 'SUCCESS',
      chain: 'hedera',
    }),
    getTransaction: jest.fn().mockResolvedValue({
      transactionId: 'tx-001',
      chain: 'hedera',
      from: '0.0.12345',
      to: '0.0.67890',
      amount: '50',
      status: 'SUCCESS',
    }),
    getReceipt: jest.fn().mockResolvedValue({
      transactionId: 'tx-001',
      status: 'SUCCESS',
      chain: 'hedera',
    }),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      controllers: [TransfersController],
      // Open mode: the @AppOwnerOnly() guard on POST /api/transfers passes (see app-owner-only.test.ts).
      providers: [
        { provide: TransfersService, useValue: mockTransfersService },
        { provide: BaasService, useValue: { isRegistered: () => false } },
      ],
    }).compile();

    controller = module.get<TransfersController>(TransfersController);
  });

  describe('execute', () => {
    it('should execute a transfer', async () => {
      const dto = {
        chain: 'hedera' as const,
        from: '0.0.12345',
        to: '0.0.67890',
        amount: '50',
        memo: 'test transfer',
      };
      const result = (await controller.execute(dto)) as any;
      expect(result.transactionId).toBe('tx-001');
      expect(result.status).toBe('SUCCESS');
      expect(mockTransfersService.execute).toHaveBeenCalledWith(dto);
    });

    it('should execute a transfer with tokenId', async () => {
      const dto = {
        chain: 'hedera' as const,
        from: '0.0.12345',
        to: '0.0.67890',
        amount: '100',
        tokenId: '0.0.55555',
      };
      const result = (await controller.execute(dto)) as any;
      expect(result.status).toBe('SUCCESS');
      expect(mockTransfersService.execute).toHaveBeenCalledWith(dto);
    });
  });

  describe('getTransaction', () => {
    it('should get transaction details', async () => {
      const result = (await controller.getTransaction('hedera', 'tx-001')) as any;
      expect(result.transactionId).toBe('tx-001');
      expect(result.chain).toBe('hedera');
      expect(result.from).toBe('0.0.12345');
      expect(result.to).toBe('0.0.67890');
      expect(mockTransfersService.getTransaction).toHaveBeenCalledWith('hedera', 'tx-001');
    });
  });

  describe('getReceipt', () => {
    it('should get transaction receipt', async () => {
      const result = (await controller.getReceipt('hedera', 'tx-001')) as any;
      expect(result.transactionId).toBe('tx-001');
      expect(result.status).toBe('SUCCESS');
      expect(mockTransfersService.getReceipt).toHaveBeenCalledWith('hedera', 'tx-001');
    });
  });
});
