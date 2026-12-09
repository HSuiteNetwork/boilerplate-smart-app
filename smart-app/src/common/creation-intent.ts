import { BadRequestException } from '@nestjs/common';
import {
  assertCreatedEntityMatchesIntent,
  deriveIntentEntityId,
  type EntityCreateIntentProof,
} from '@hsuite/smart-engines-sdk';

const NOT_AN_INTENT = 'creationIntent is not a signed entity-create intent';

/**
 * The entity an agent create under `creationIntent` must make: the host derives
 * it from the signed message. A missing or unparseable intent is a 400 here,
 * before anything is sent to the host (Security: the validator refuses
 * an agent create without the owner's signed intent).
 */
export function intentEntityId(creationIntent: EntityCreateIntentProof | undefined): string {
  if (!creationIntent?.message || !creationIntent.signature) {
    throw new BadRequestException(
      "an agent is created only under a `creationIntent` signed by the customer's wallet " +
        '(`signEntityCreateIntent`, `@hsuite/smart-engines-sdk/entity-create-intent`)',
    );
  }
  try {
    const parsed: unknown = JSON.parse(creationIntent.message);
    if (!parsed || typeof parsed !== 'object') throw new Error(NOT_AN_INTENT);
    return deriveIntentEntityId(parsed as Parameters<typeof deriveIntentEntityId>[0]);
  } catch {
    throw new BadRequestException(NOT_AN_INTENT);
  }
}

/**
 * Run an agent create that forwards the customer's PRE-SIGNED creation intent,
 * then check the host created the entity that intent derives (the SDK's
 * A3 defence in depth). The intent is checked before the create is sent.
 */
export async function createUnderIntent<T extends { entityId?: string }>(
  creationIntent: EntityCreateIntentProof | undefined,
  create: () => Promise<T>,
): Promise<T> {
  const expected = intentEntityId(creationIntent);
  const created = await create();
  assertCreatedEntityMatchesIntent(String(created?.entityId), expected);
  return created;
}
