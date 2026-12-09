import { PipeTransform, Injectable, BadRequestException } from '@nestjs/common';
import { ZodSchema } from 'zod';

/**
 * Zod Validation Pipe
 *
 * Validates request body against Zod schema
 */
@Injectable()
export class ZodValidationPipe implements PipeTransform {
  constructor(private schema: ZodSchema) {}

  transform(value: unknown) {
    // SECURITY: Block prototype pollution attacks
    // Only check OWN properties, not inherited ones
    if (value && typeof value === 'object') {
      const dangerousKeys = ['__proto__', 'constructor', 'prototype'];
      for (const key of dangerousKeys) {
        if (Object.prototype.hasOwnProperty.call(value, key)) {
          throw new BadRequestException(
            `Security violation: Dangerous property "${key}" detected in request`
          );
        }
      }
    }

    // Let the ZodError propagate untouched so the global exception filter's
    // typed `instanceof ZodError` branch can read `.issues` and emit the
    // structured 400 (field/message/code). Re-wrapping it in a
    // BadRequestException here hid `.issues` (and under zod v4 stuffed
    // `undefined` into the body, since the v3 `.errors` alias no longer
    // exists), flattening every validation failure to an opaque message.
    return this.schema.parse(value);
  }
}
