/**
 * Pull the end-user's opaque session token out of an `Authorization: Bearer <token>`
 * header (never decode it).
 *
 * Returns `undefined` when the header is absent or not a well-formed Bearer
 * token. The global CustomerSessionGuard validates the token onto
 * `request.customer`; this only recovers the token STRING so it can be forwarded
 * to the host (`X-Customer-Session-Token` / owner bearer) for per-user metering,
 * quota and owner-acting calls. Case-insensitive on the scheme; surrounding
 * whitespace is trimmed.
 */
export function extractBearer(authorization?: string): string | undefined {
  if (!authorization) return undefined;
  const match = /^Bearer\s+(.+)$/i.exec(authorization.trim());
  return match?.[1];
}
