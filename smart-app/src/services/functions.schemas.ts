import { z } from 'zod';

/**
 * Zod request schemas for the serverless Functions HTTP surface
 * (`functions.controller.ts`). Split out of the former `agent.schemas.ts` when the
 * agents demo plane was removed — these belong to the core functions plane.
 */

const FunctionRuntimeSchema = z.enum(['nodejs20', 'nodejs', 'python3']);

const FunctionTriggerSchema = z.object({
  type: z.enum(['http', 'schedule', 'event']),
  config: z.record(z.string(), z.unknown()).optional(),
});

const FunctionResourcesSchema = z.object({
  memoryMb: z.number().optional(),
  timeoutMs: z.number().optional(),
});

// POST /functions — deploy
/**
 * Optional typed input field a deployer can declare for a function. Rendered by
 * the dapp as a dropdown / number / text input at invoke time. Lenient
 * (`.passthrough()`) so an imperfect field never fails the deploy.
 */
export const FunctionParamFieldSchema = z
  .object({
    key: z.string().min(1),
    label: z.string().min(1),
    type: z.enum(['string', 'number', 'select']),
    default: z.union([z.string(), z.number()]).optional(),
    options: z
      .array(z.object({ label: z.string(), value: z.union([z.string(), z.number()]) }))
      .optional(),
    suggestions: z.array(z.string()).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    placeholder: z.string().optional(),
    help: z.string().optional(),
  })
  .passthrough();

export const DeployFunctionSchema = z.object({
  name: z.string().min(1),
  code: z.string().min(1),
  runtime: FunctionRuntimeSchema.optional(),
  triggers: z.array(FunctionTriggerSchema).optional(),
  resources: FunctionResourcesSchema.optional(),
  paramSchema: z.array(FunctionParamFieldSchema).optional(),
});
export type DeployFunctionDto = z.infer<typeof DeployFunctionSchema>;

// POST /functions/eval — only `code` is required; `input` is an arbitrary payload.
export const EvalFunctionSchema = z.object({
  code: z.string().min(1),
  name: z.string().optional(),
  runtime: FunctionRuntimeSchema.optional(),
  resources: FunctionResourcesSchema.optional(),
  input: z.unknown().optional(),
});
export type EvalFunctionDto = z.infer<typeof EvalFunctionSchema>;
