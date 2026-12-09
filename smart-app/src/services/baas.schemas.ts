import { z } from 'zod';

/**
 * Zod request schemas for the BaaS messaging HTTP surface
 * (`baas.controller.ts`). Without these, a wrong-shaped body (e.g. `message`
 * instead of `payload`) reached the in-memory store and crashed with a 500
 * TypeError (`payload.length` of undefined) instead of a 400.
 */

export const MessagingPublishSchema = z.object({
  topic: z.string().min(1),
  payload: z.string(),
});

export type MessagingPublishDto = z.infer<typeof MessagingPublishSchema>;

export const MessagingSubscribeSchema = z.object({
  topic: z.string().min(1),
});

export type MessagingSubscribeDto = z.infer<typeof MessagingSubscribeSchema>;
