import { type ArgumentMetadata, BadRequestException, Injectable, type PipeTransform } from '@nestjs/common';

/** The SDK's `ChainType`; `:chain` is a path segment of the validator call. */
const CHAINS: readonly string[] = ['hedera', 'xrpl', 'polkadot', 'solana', 'stellar', 'ethereum', 'polygon', 'bitcoin'];

/**
 * Values the host serves as a route of its own where the param would stand
 * (database administration, function statistics), matched case-insensitively
 * by its router. They name no collection and no function.
 */
const RESERVED: Readonly<Record<string, readonly string[]>> = {
  collection: ['collections', 'stats', 'state'],
  functionId: ['stats'],
};

/**
 * True when `value` stays one path segment in a URL the SDK builds from it: not
 * empty or a dot segment, no slash, backslash, control character or percent
 * escape (which a later decode could turn into one of those).
 */
export function isPathSegment(value: string): boolean {
  return !/^\.{0,2}$/.test(value) && !/[/\\\u0000-\u001f\u007f]|%[0-9a-f]{2}/i.test(value);
}

/**
 * Global pipe over every `@Param()`. Route params become path segments of calls
 * made under the app's own credentials, so one that would address a different
 * upstream route is a 400 here, whichever handler it was meant for.
 */
@Injectable()
export class RouteParamPipe implements PipeTransform {
  transform(value: unknown, { type, data }: ArgumentMetadata): unknown {
    if (type !== 'param' || typeof value !== 'string') return value;
    if (
      !isPathSegment(value) ||
      (data === 'chain' && !CHAINS.includes(value)) ||
      (data !== undefined && RESERVED[data]?.includes(value.toLowerCase()))
    ) {
      throw new BadRequestException(`invalid ${data ?? 'path parameter'}`);
    }
    return value;
  }
}
