import { z } from 'zod';

/**
 * Smart App environment schema.
 *
 * Boot modes
 * ----------
 * The schema deliberately makes XRPL credentials (XRPL_ADDRESS, XRPL_SEED) and
 * cluster URLs (SMART_HOST_URL, VALIDATOR_URL) all optional so the app can
 * boot in "in-memory" mode with zero credentials — matching the README's
 * fork-and-go promise. The actual mode is decided at runtime, not boot
 * (the three states are in src/auth/customer-session.guard.ts):
 *
 *   - No credentials at all: open mode, served by the in-memory stores.
 *   - SMART_HOST_URL + XRPL_ADDRESS + XRPL_SEED + SUBSCRIPTION_APP_ID (written
 *     by `hsuite subscribe`): BaasService logs in and proxies to the cluster.
 *   - Anything in between, or a failed login: the app still boots, but answers
 *     503 on every non-public route and logs what is missing. Never a boot crash.
 *
 * That keeps `git clone && npm install && npm run dev` working out of the box.
 *
 * IMPORTANT: do not re-add `.min(1)` to XRPL_ADDRESS / XRPL_SEED — it breaks
 * the in-memory boot path and forces every fork to ship dummy credentials in
 * their .env.
 */
const EnvSchema = z.object({
  // Application
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3005),
  APP_ID: z.string().default('smart-app'),
  APP_NAME: z.string().default('Smart App'),
  APP_DESCRIPTION: z.string().default('Smart Engines Application'),

  // CORS
  CORS_ORIGINS: z.string().default('http://localhost:8105'),

  // XRPL — canonical chain for smart-app dev auth (Web3 challenge-response).
  // OPTIONAL: when absent, BaaS stays in in-memory mode (see JSDoc above).
  XRPL_NETWORK: z.enum(['mainnet', 'testnet', 'devnet']).default('testnet'),
  XRPL_ADDRESS: z.string().optional(),
  XRPL_SEED: z.string().optional(),
  XRPL_PUBLIC_KEY: z.string().optional(),

  // Smart-app subscription
  SUBSCRIPTION_APP_ID: z.string().optional(),
  DEPLOYED_APP_ID: z.string().optional(),

  // Connection
  VALIDATOR_URL: z.string().url().optional(),
  VALIDATOR_API_KEY: z.string().optional(),

  // Smart Host BaaS connection
  SMART_HOST_URL: z.string().url().optional(),
  SMART_HOST_API_KEY: z.string().optional(),

  REQUEST_TIMEOUT: z.coerce.number().default(30000),
  DEBUG: z.coerce.boolean().default(false),

  // Development
  DEV_MODE: z.coerce.boolean().default(false),
  ALLOW_INSECURE: z
    .preprocess((v) => {
      if (typeof v !== 'string') return v;
      const s = v.trim().toLowerCase();
      if (['', 'false', '0', 'no', 'off'].includes(s)) return false;
      if (['true', '1', 'yes', 'on'].includes(s)) return true;
      return v;
    }, z.boolean())
    .default(false),
});

export type EnvConfig = z.infer<typeof EnvSchema>;

export function validateEnvironment(): EnvConfig {
  const result = EnvSchema.safeParse(process.env);

  if (!result.success) {
    const errors = result.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Environment validation failed:\n${errors}`);
  }

  // Production safety checks
  if (result.data.NODE_ENV === 'production') {
    if (result.data.ALLOW_INSECURE) {
      throw new Error('ALLOW_INSECURE must be false in production');
    }
  }

  return result.data;
}
