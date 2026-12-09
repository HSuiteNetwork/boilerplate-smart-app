import { z } from 'zod';

export const TransferSchema = z.object({
  chain: z.enum(['hedera', 'xrpl', 'polkadot', 'solana']).default('hedera'),
  from: z.string().min(1),
  to: z.string().min(1),
  amount: z.string().min(1),
  tokenId: z.string().optional(),
  memo: z.string().optional(),
  metadata: z.record(z.string(), z.any()).optional(),
});

export type TransferDto = z.infer<typeof TransferSchema>;
