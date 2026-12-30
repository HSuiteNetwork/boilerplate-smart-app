import { z } from 'zod';
import { isPathSegment } from '../common/route-param.pipe';

/**
 * Zod request schemas for the BaaS messaging HTTP surface
 * (`baas.controller.ts`). Without these, a wrong-shaped body (e.g. `message`
 * instead of `payload`) reached the in-memory store and crashed with a 500
 * TypeError (`payload.length` of undefined) instead of a 400.
 */

/** A topic is a path segment of the host call. */
const TopicSchema = z.string().refine(isPathSegment, 'not a valid topic name');

export const MessagingPublishSchema = z.object({
  topic: TopicSchema,
  payload: z.string(),
});

export type MessagingPublishDto = z.infer<typeof MessagingPublishSchema>;

export const MessagingSubscribeSchema = z.object({
  topic: TopicSchema,
});

export type MessagingSubscribeDto = z.infer<typeof MessagingSubscribeSchema>;
