import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import {
  SmartEngineError,
  ErrorCode,
  UnsupportedCapabilityError,
  CapabilityValidationError,
  SdkHttpError,
} from '@hsuite/smart-engines-sdk';
import { ZodError } from 'zod';
import { ApiException, ApiErrorCode } from '../common/exceptions/api-exceptions';
import { ErrorResponseDto } from '../common/dto/api-response.dto';

/**
 * Structural guard for `SdkHttpError`.
 *
 * The SDK's `.` and `./nestjs` subpath bundles each declare their OWN
 * `SdkHttpError` class, so an error thrown by the nestjs-built client fails
 * `instanceof` against the root-exported class — every upstream 4xx then
 * collapses into the generic 500 branch. Both copies set
 * `name = 'SdkHttpError'` and carry `statusCode`/`details`, so match
 * structurally instead.
 */
const isSdkHttpError = (e: unknown): e is SdkHttpError =>
  e instanceof Error && e.name === 'SdkHttpError';

/**
 * Structural guard for multer's `MulterError` (a malformed upload).
 *
 * `@nestjs/platform-express` maps multer errors to a 4xx by their MESSAGE text,
 * and multer 2.5.0 reworded one ('Unexpected field' → 'Unexpected file field')
 * and added codes Nest 10 has never heard of, so those reach this filter raw and
 * would be a retryable 500. Match on the stable `code` instead.
 */
const isMulterError = (e: unknown): e is Error & { code: string; field?: string } =>
  e instanceof Error && e.name === 'MulterError' && typeof (e as { code?: unknown }).code === 'string';

/** What a waited SDK create throws instead of its product (SDK 12). */
type OperationError = Error & { operationId: string; status?: { status?: string } };

/**
 * Structural guard for the SDK's `OperationPendingError` / `OperationAbortedError`.
 * Matched by `name` for the same reason as `SdkHttpError`: the `.` and
 * `./nestjs` bundles each declare their own copy of these classes.
 */
const isOperationError = (
  e: unknown,
  name: 'OperationPendingError' | 'OperationAbortedError',
): e is OperationError =>
  e instanceof Error && e.name === name && typeof (e as { operationId?: unknown }).operationId === 'string';

/**
 * The SDK's `OperationResultInvalidError`: the create finalized, but the result
 * the host returned is unusable (a finalized agent without its registry
 * `agentId`). `operationId` is absent when the host answered the create at once.
 * Matched by `name`, as above.
 */
const isOperationResultInvalid = (e: unknown): e is Error & { operationId?: unknown } =>
  e instanceof Error && e.name === 'OperationResultInvalidError';

/**
 * Global Exception Filter
 *
 * Catches all exceptions and formats them consistently.
 */
@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const errorResponse = this.buildErrorResponse(exception, request);
    this.logError(exception, request, errorResponse);
    response.status(errorResponse.statusCode).json(errorResponse);
  }

  /** Typed accessor for SDK error extra fields after an `instanceof` narrowing. */
  private sdkErrorDetails<T extends Error>(error: T): T & Record<string, unknown> {
    return error as T & Record<string, unknown>;
  }

  private buildErrorResponse(exception: unknown, request: Request): ErrorResponseDto {
    const timestamp = new Date().toISOString();
    const path = request.url;
    const version = 'v1';

    if (exception instanceof ApiException) {
      return new ErrorResponseDto({
        success: false,
        statusCode: exception.getStatus(),
        message: exception.message,
        errorCode: exception.errorCode,
        timestamp,
        path,
        version,
        validationErrors: exception.details,
      });
    }

    if (exception instanceof UnsupportedCapabilityError) {
      const e = this.sdkErrorDetails(exception);
      return new ErrorResponseDto({
        success: false,
        statusCode: 400,
        message: e.message,
        errorCode: ApiErrorCode.UNSUPPORTED_CHAIN,
        timestamp,
        path,
        version,
        data: {
          chain: e.chain,
          capability: e.capability,
          alternatives: e.alternatives,
          isRetryable: false,
        },
      });
    }

    if (exception instanceof CapabilityValidationError) {
      const e = this.sdkErrorDetails(exception);
      return new ErrorResponseDto({
        success: false,
        statusCode: 400,
        message: e.message,
        errorCode: ApiErrorCode.VALIDATION_FAILED,
        timestamp,
        path,
        version,
        data: {
          chain: e.chain,
          capabilities: e.capabilities,
          isRetryable: false,
        },
      });
    }

    if (exception instanceof SmartEngineError) {
      const e = this.sdkErrorDetails(exception);
      return new ErrorResponseDto({
        success: false,
        statusCode: e.statusCode as number,
        message: e.message,
        errorCode: this.mapSmartEngineErrorCode(e.code as ErrorCode),
        timestamp,
        path,
        version,
        data: {
          context: e.context,
          isRetryable: e.isRetryable,
        },
      });
    }

    // A waited create whose budget ran out while the ceremony keeps running. Not
    // a failure: answer 202 with the operationId. Re-sending the request would
    // start a second create, so it is not retryable; the entity list shows it
    // once it lands.
    if (isOperationError(exception, 'OperationPendingError')) {
      const { operationId } = exception;
      return new ErrorResponseDto({
        success: false,
        statusCode: HttpStatus.ACCEPTED,
        message:
          `Still processing (operationId ${operationId}). The create keeps running on the cluster; ` +
          'check the entity list before sending it again so you do not create it twice.',
        errorCode: ApiErrorCode.OPERATION_PENDING,
        timestamp,
        path,
        version,
        data: { operationId, status: exception.status?.status ?? 'pending', isRetryable: false },
      });
    }

    // The journal recorded an abort: this operation will never finalize.
    if (isOperationError(exception, 'OperationAbortedError')) {
      const { operationId } = exception;
      return new ErrorResponseDto({
        success: false,
        statusCode: HttpStatus.CONFLICT,
        message:
          `Aborted (operationId ${operationId}): the cluster recorded an abort and this create will ` +
          'not finalize. Start a new create if you still want the entity.',
        errorCode: ApiErrorCode.OPERATION_ABORTED,
        timestamp,
        path,
        version,
        data: { operationId, status: 'aborted', isRetryable: false },
      });
    }

    // The create finalized, but the cluster's result is unusable, so there is no
    // product to return. The entity exists: re-sending would create a second one.
    if (isOperationResultInvalid(exception)) {
      const operationId = typeof exception.operationId === 'string' ? exception.operationId : undefined;
      return new ErrorResponseDto({
        success: false,
        statusCode: HttpStatus.BAD_GATEWAY,
        message:
          `The cluster finished this create but returned an unusable result` +
          `${operationId ? ` (operationId ${operationId})` : ''}: ${exception.message}. ` +
          'The entity was created; check the entity list instead of sending it again.',
        errorCode: ApiErrorCode.OPERATION_RESULT_INVALID,
        timestamp,
        path,
        version,
        data: { ...(operationId ? { operationId } : {}), status: 'finalized', isRetryable: false },
      });
    }

    if (exception instanceof ZodError) {
      return new ErrorResponseDto({
        success: false,
        statusCode: HttpStatus.BAD_REQUEST,
        message: 'Validation failed',
        errorCode: ApiErrorCode.VALIDATION_FAILED,
        timestamp,
        path,
        version,
        validationErrors: exception.issues.map((err) => ({
          field: err.path.join('.'),
          message: err.message,
          value: err.code,
        })),
      });
    }

    if (isMulterError(exception)) {
      const status =
        exception.code === 'LIMIT_FILE_SIZE' ? HttpStatus.PAYLOAD_TOO_LARGE : HttpStatus.BAD_REQUEST;
      return new ErrorResponseDto({
        success: false,
        statusCode: status,
        message: exception.message,
        errorCode: ApiErrorCode.VALIDATION_FAILED,
        timestamp,
        path,
        version,
        data: { context: { code: exception.code, field: exception.field }, isRetryable: false },
      });
    }

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const exceptionResponse = exception.getResponse();

      return new ErrorResponseDto({
        success: false,
        statusCode: status,
        message:
          typeof exceptionResponse === 'string'
            ? exceptionResponse
            : (exceptionResponse as any).message || exception.message,
        errorCode: this.getApiErrorCode(status),
        timestamp,
        path,
        version,
        data:
          typeof exceptionResponse === 'object'
            ? {
                context: exceptionResponse,
                isRetryable: status >= 500,
              }
            : undefined,
      });
    }

    // `SdkHttpError` carries the real upstream status for non-2xx cluster responses.
    // When the cluster returns a deterministic 4xx (limit, auth, validation) we
    // forward that status verbatim so the dapp can surface the real cause. On any
    // other non-[400–599] status (e.g. a redirect misread as an error) we cap at
    // 502 Bad Gateway so the smart-app never returns a misleading 1xx/3xx to the
    // dapp's HTTP client.
    if (isSdkHttpError(exception)) {
      const status =
        exception.statusCode >= 400 && exception.statusCode <= 599
          ? exception.statusCode
          : HttpStatus.BAD_GATEWAY;
      return new ErrorResponseDto({
        success: false,
        statusCode: status,
        message: exception.message,
        errorCode: this.getApiErrorCode(status),
        timestamp,
        path,
        version,
        data: {
          context: exception.details,
          isRetryable: status >= 500 || status === 429,
        },
      });
    }

    const error = exception as Error;
    const isProduction = process.env.NODE_ENV === 'production';

    return new ErrorResponseDto({
      success: false,
      statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
      message: isProduction ? 'Internal server error' : error.message,
      errorCode: ApiErrorCode.INTERNAL_SERVER_ERROR,
      timestamp,
      path,
      version,
      data: isProduction
        ? undefined
        : {
            stack: error.stack,
            name: error.name,
            isRetryable: true,
          },
    });
  }

  private getApiErrorCode(statusCode: number): ApiErrorCode {
    switch (statusCode) {
      case 400:
        return ApiErrorCode.VALIDATION_FAILED;
      case 401:
        return ApiErrorCode.INVALID_API_KEY;
      case 403:
        return ApiErrorCode.INVALID_API_KEY;
      case 404:
        return ApiErrorCode.ACCOUNT_NOT_FOUND;
      case 429:
        return ApiErrorCode.RATE_LIMIT_EXCEEDED;
      case 503:
        return ApiErrorCode.SERVICE_UNAVAILABLE;
      default:
        return ApiErrorCode.INTERNAL_SERVER_ERROR;
    }
  }

  private mapSmartEngineErrorCode(errorCode: ErrorCode): ApiErrorCode {
    switch (errorCode) {
      case ErrorCode.VALIDATION_ERROR:
        return ApiErrorCode.VALIDATION_FAILED;
      case ErrorCode.UNAUTHORIZED:
        return ApiErrorCode.INVALID_API_KEY;
      case ErrorCode.NOT_FOUND:
        return ApiErrorCode.ACCOUNT_NOT_FOUND;
      case ErrorCode.RATE_LIMIT_EXCEEDED:
        return ApiErrorCode.RATE_LIMIT_EXCEEDED;
      case ErrorCode.EXTERNAL_SERVICE_ERROR:
        return ApiErrorCode.SERVICE_UNAVAILABLE;
      default:
        return ApiErrorCode.INTERNAL_SERVER_ERROR;
    }
  }

  private logError(exception: unknown, request: Request, errorResponse: any) {
    const { statusCode, error, message } = errorResponse;
    const { method, url, ip } = request;

    const logContext = {
      method,
      url,
      ip,
      statusCode,
      error,
      apiKey: (request as any).apiKey,
    };

    if (statusCode >= 500) {
      this.logger.error(
        `${method} ${url} - ${error}: ${message}`,
        exception instanceof Error ? exception.stack : undefined,
        logContext,
      );
    } else if (statusCode >= 400) {
      this.logger.warn(`${method} ${url} - ${error}: ${message}`, logContext);
    }
  }
}
