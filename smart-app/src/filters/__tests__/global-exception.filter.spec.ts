import { ArgumentsHost, HttpException, HttpStatus } from '@nestjs/common';
import { SdkHttpError, baas } from '@hsuite/smart-engines-sdk';
import { GlobalExceptionFilter } from '../global-exception.filter';

/**
 * GlobalExceptionFilter — SdkHttpError mapping.
 *
 * Regression guard for the `/operate/prepare-withdraw` 500: the SDK's
 * `HttpClient` throws `SdkHttpError` (a sibling of `SmartEngineError`, carrying
 * the real upstream `statusCode`) on every non-2xx cluster response. Before the
 * dedicated branch it fell through to the generic-Error catch-all and was
 * flattened to a 500 regardless of the true status.
 */
describe('GlobalExceptionFilter — SdkHttpError mapping', () => {
  const filter = new GlobalExceptionFilter();

  function run(exception: unknown) {
    const res: any = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis(),
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ url: '/operate/prepare-withdraw', method: 'POST', ip: '127.0.0.1' }),
      }),
    } as unknown as ArgumentsHost;
    filter.catch(exception, host);
    return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
  }

  it('surfaces the SDK upstream status + message (403) instead of a generic 500', () => {
    const { status, body } = run(new SdkHttpError('rule denied (fail-closed)', 403));
    expect(status).toBe(403);
    expect(body.statusCode).toBe(403);
    expect(body.message).toBe('rule denied (fail-closed)');
    expect(body.success).toBe(false);
  });

  it('preserves a 400 (the missing-payer case behind the original bug)', () => {
    const { status, body } = run(new SdkHttpError('payerAccountId is required', 400));
    expect(status).toBe(400);
    expect(body.message).toBe('payerAccountId is required');
  });

  it('maps a transport failure (statusCode 0) to 502 Bad Gateway', () => {
    const { status } = run(new SdkHttpError('Network error: ECONNREFUSED', 0));
    expect(status).toBe(HttpStatus.BAD_GATEWAY);
  });

  it('still routes a non-SDK NestJS HttpException through its own branch', () => {
    const { status } = run(new HttpException('nope', HttpStatus.NOT_FOUND));
    expect(status).toBe(HttpStatus.NOT_FOUND);
  });

  it('still maps an unknown generic Error to 500', () => {
    const { status } = run(new Error('boom'));
    expect(status).toBe(HttpStatus.INTERNAL_SERVER_ERROR);
  });
});

/**
 * GlobalExceptionFilter — SDK 12 waited creates. A create that outlives its
 * wait budget, or that the journal aborted, is neither a success nor a plain
 * failure; it must not collapse into the retryable 500.
 */
describe('GlobalExceptionFilter — waited-create outcomes', () => {
  const filter = new GlobalExceptionFilter();

  function run(exception: unknown) {
    const res: any = { status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };
    const host = {
      switchToHttp: () => ({
        getResponse: () => res,
        getRequest: () => ({ url: '/entities/create-token', method: 'POST', ip: '127.0.0.1' }),
      }),
    } as unknown as ArgumentsHost;
    filter.catch(exception, host);
    return { status: res.status.mock.calls[0][0], body: res.json.mock.calls[0][0] };
  }

  it('OperationPendingError is 202 "still processing" with the operationId, and not retryable', () => {
    const { status, body } = run(new baas.OperationPendingError('budget spent', 'op-42'));
    expect(status).toBe(HttpStatus.ACCEPTED);
    expect(body.message).toContain('Still processing (operationId op-42)');
    expect(body.data).toEqual({ operationId: 'op-42', status: 'pending', isRetryable: false });
  });

  it("carries the last snapshot's status when the SDK saw one", () => {
    const snapshot = { operationId: 'op-43', kind: 'create' as const, entityId: 'op-43', status: 'prepared' as const, chain: 'xrpl' };
    const { body } = run(new baas.OperationPendingError('budget spent', 'op-43', snapshot));
    expect(body.data.status).toBe('prepared');
  });

  it('OperationAbortedError is 409 with the operationId, distinct from pending', () => {
    const { status, body } = run(new baas.OperationAbortedError('aborted', 'op-44'));
    expect(status).toBe(HttpStatus.CONFLICT);
    expect(body.message).toContain('Aborted (operationId op-44)');
    expect(body.data).toEqual({ operationId: 'op-44', status: 'aborted', isRetryable: false });
  });

  it("matches the /nestjs bundle's copy by name, not instanceof", () => {
    // A class from the other bundle: same name and fields, a different constructor.
    class OperationPendingError extends Error {
      constructor(readonly operationId: string) {
        super('budget spent');
        this.name = 'OperationPendingError';
      }
    }
    expect(new OperationPendingError('op-45')).not.toBeInstanceOf(baas.OperationPendingError);
    const { status, body } = run(new OperationPendingError('op-45'));
    expect(status).toBe(HttpStatus.ACCEPTED);
    expect(body.data.operationId).toBe('op-45');
  });

  it('OperationResultInvalidError is a 502 naming the operation, and not retryable (the entity exists)', () => {
    const { status, body } = run(new baas.OperationResultInvalidError('finalized without a registry agentId', 'op-46'));
    expect(status).toBe(HttpStatus.BAD_GATEWAY);
    expect(body.message).toContain('unusable result (operationId op-46): finalized without a registry agentId');
    expect(body.message).toContain('check the entity list');
    expect(body.data).toEqual({ operationId: 'op-46', status: 'finalized', isRetryable: false });
  });

  it('OperationResultInvalidError without an operationId (the host answered at once) is still that 502', () => {
    const { status, body } = run(new baas.OperationResultInvalidError('finalized without a registry agentId', undefined));
    expect(status).toBe(HttpStatus.BAD_GATEWAY);
    expect(body.message).not.toContain('operationId');
    expect(body.data).toEqual({ status: 'finalized', isRetryable: false });
  });
});
