import { Test, TestingModule } from '@nestjs/testing';
import { AccountsController } from '../../modules/accounts/accounts.controller';
import { AccountsService } from '../../modules/accounts/accounts.service';
import { BaasService } from '../../services/baas.service';

describe('AccountsController', () => {
  let controller: AccountsController;

  const mockAccountsService = {
    create: jest.fn().mockResolvedValue({ accountId: '0.0.99999', chain: 'hedera' }),
    getInfo: jest.fn().mockResolvedValue({ accountId: '0.0.12345', balance: '100' }),
    getBalance: jest.fn().mockResolvedValue({ balance: '100', chain: 'hedera' }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AccountsController],
      // Open mode: the @AppOwnerOnly() guard on POST /api/accounts passes (see app-owner-only.spec.ts).
      providers: [
        { provide: AccountsService, useValue: mockAccountsService },
        { provide: BaasService, useValue: { isRegistered: () => false } },
      ],
    }).compile();

    controller = module.get<AccountsController>(AccountsController);
  });

  it('should create an account', async () => {
    const dto = {
      chain: 'hedera' as const,
      validatorTimestamp: '1706000000',
      validatorTopicId: '0.0.111',
      immutable: true,
      // CreateAccountSchema.securityMode now accepts only 'partial' | 'full'
      // (the 'none' tier was removed); use a currently-valid value.
      securityMode: 'full' as const,
      templateId: 'autonomous-treasury' as const,
    };
    const result = await controller.create(dto);
    expect(result.accountId).toBe('0.0.99999');
    expect(mockAccountsService.create).toHaveBeenCalledWith(dto);
  });

  it('should get account info', async () => {
    const result = await controller.getInfo('hedera', '0.0.12345');
    expect(result.accountId).toBe('0.0.12345');
    expect(mockAccountsService.getInfo).toHaveBeenCalledWith('hedera', '0.0.12345');
  });

  it('should get account balance', async () => {
    const result = (await controller.getBalance('hedera', '0.0.12345')) as any;
    expect(result.balance).toBe('100');
    expect(mockAccountsService.getBalance).toHaveBeenCalledWith('hedera', '0.0.12345');
  });
});
