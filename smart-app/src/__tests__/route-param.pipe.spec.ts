import type { ArgumentMetadata } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { RouteParamPipe, isPathSegment } from '../common/route-param.pipe';

describe('isPathSegment', () => {
  it.each(['doc-1', '0.0.123', 'USD.rIssuer', 'room:eu', '50% off', '...', 'a..b', 'café'])('accepts %j', (value) => {
    expect(isPathSegment(value)).toBe(true);
  });

  it.each(['', '.', '..', './.', '../x', 'a/b', 'a\\b', '%2e%2e', 'a%2Fb', '%252e', 'a\nb', 'a\u0000'])('refuses %j', (value) => {
    expect(isPathSegment(value)).toBe(false);
  });
});

describe('RouteParamPipe', () => {
  const run = (data: string, value: unknown, type: ArgumentMetadata['type'] = 'param') =>
    new RouteParamPipe().transform(value, { type, data });

  it.each([
    ['id', './.'],
    ['chain', 'migrations'],
    ['chain', 'XRPL'],
    ['collection', 'collections'],
    ['collection', 'Collections'],
    ['collection', 'stats'],
    ['collection', 'state'],
    ['functionId', 'stats'],
  ])('refuses :%s = %j', (data, value) => {
    expect(() => run(data, value)).toThrow(BadRequestException);
  });

  it.each([
    ['chain', 'xrpl'],
    ['chain', 'stellar'],
    ['chain', 'bitcoin'],
    ['collection', 'notes'],
    ['id', 'collections'],
  ])('passes :%s = %j through', (data, value) => {
    expect(run(data, value)).toBe(value);
  });

  it('looks at route params only: a body, a query and a header are other pipes\' to check', () => {
    for (const type of ['body', 'query', 'custom'] as const) expect(run('id', '../x', type)).toBe('../x');
  });
});
