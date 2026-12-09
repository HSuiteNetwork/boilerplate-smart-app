import { baas, type AdmittedOperation } from '@hsuite/smart-engines-sdk';

/**
 * The product of an SDK create call, or the matching operation error.
 *
 * Since SDK 12 every create-family method on `entities` (`createToken`,
 * `createAccount`, `createTopic`, `prepareCreate*`, `executeCreate*`) resolves
 * `Product | AdmittedOperation`. Where the host admits a create asynchronously
 * the SDK waits for the journal's outcome by default and resolves the product,
 * so this app (which never passes `{ wait: false }`) gets the product. Narrow
 * with `baas.isAdmittedOperation` before reading `entityId`, `chainAccounts`
 * or `prepared`.
 *
 * An admission that still reaches us is not a product: it is reported as the
 * same error a waited call throws, so `GlobalExceptionFilter` answers it the
 * same way — `OperationPendingError` → 202 "still processing (operationId …)",
 * `OperationAbortedError` → 409.
 */
export function requireProduct<T>(result: T | AdmittedOperation): T {
  if (!baas.isAdmittedOperation(result)) return result;
  const { operationId, status } = result;
  if (status === 'aborted') {
    throw new baas.OperationAbortedError(`operation ${operationId} was aborted and will not finalize`, operationId);
  }
  throw new baas.OperationPendingError(`operation ${operationId} is '${status}'; its product was not returned`, operationId);
}
