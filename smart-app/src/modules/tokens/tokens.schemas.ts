import { z } from 'zod';

export const CreateTokenSchema = z.object({
  // xrpl by default: the app pays for its own creates and holds only an XRPL
  // key, so on a registered app every other chain is a 400 (boilerplate #2).
  chain: z.enum(['hedera', 'xrpl', 'polkadot', 'solana']).default('xrpl'),
  name: z.string().min(1).max(100),
  symbol: z.string().min(1).max(10),
  decimals: z.number().int().min(0).max(18).default(8),
  initialSupply: z.string().default('0'),
  type: z.enum(['fungible', 'nft']).default('fungible'),
  treasury: z.string().optional(),
  capabilities: z
    .object({
      pausable: z.boolean().optional(),
      restrictable: z.boolean().optional(),
      compliant: z.boolean().optional(),
      wipeable: z.boolean().optional(),
      mintable: z.boolean().optional(),
      burnable: z.boolean().optional(),
      transferable: z.boolean().optional(),
    })
    .optional(),
  // Operator-path (custodial) fields. No longer required on the decentralized
  // DKG/entities create path — kept optional only for the zero-cred fallback.
  validatorTimestamp: z.string().optional(),
  validatorTopicId: z.string().optional(),
  immutable: z.boolean().default(true),
  metadata: z.record(z.string(), z.any()).optional(),
});

export type CreateTokenDto = z.infer<typeof CreateTokenSchema>;

export const MintTokenSchema = z.object({
  amount: z.string().min(1),
  metadata: z.record(z.string(), z.any()).optional(),
});

export type MintTokenDto = z.infer<typeof MintTokenSchema>;

export const BurnTokenSchema = z.object({
  amount: z.string().min(1),
});

export type BurnTokenDto = z.infer<typeof BurnTokenSchema>;

export const TokenAccountActionSchema = z.object({
  accountId: z.string().min(1),
});

export type TokenAccountActionDto = z.infer<typeof TokenAccountActionSchema>;

export const WipeTokenSchema = z.object({
  accountId: z.string().min(1),
  amount: z.string().min(1),
});

export type WipeTokenDto = z.infer<typeof WipeTokenSchema>;
