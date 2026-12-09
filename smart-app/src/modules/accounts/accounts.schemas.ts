import { z } from 'zod';

export const CreateAccountSchema = z.object({
  // xrpl by default: the app pays for its own creates and holds only an XRPL
  // key, so on a registered app every other chain is a 400 (boilerplate #2).
  chain: z.enum(['hedera', 'xrpl', 'polkadot', 'solana']).default('xrpl'),
  initialBalance: z.string().optional(),
  publicKey: z.string().optional(),
  memo: z.string().optional(),
  // Operator-path (custodial) fields. No longer required on the decentralized
  // DKG/entities create path — kept optional only for the zero-cred fallback.
  validatorTimestamp: z.string().optional(),
  validatorTopicId: z.string().optional(),
  immutable: z.boolean().default(true),
  securityMode: z.enum(['partial', 'full']).default('full'),
  metadata: z.record(z.string(), z.any()).optional(),
  // All four account-rule templates are selectable. (Full-mode templates were
  // previously omitted from this enum, which silently blocked binding an
  // account to them — the enum must mirror the AccountTemplateId union.)
  templateId: z
    .enum(['autonomous-treasury', 'vesting-schedule', 'guarded-account', 'compliance-vault'])
    .default('autonomous-treasury'),
});

export type CreateAccountDto = z.infer<typeof CreateAccountSchema>;
