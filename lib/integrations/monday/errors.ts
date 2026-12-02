/**
 * A Monday failure with a fixed reason code that is safe to log.
 *
 * The reason is built only from fixed strings, an HTTP status, or the
 * provider's own error identifier. It never carries message text, which can
 * echo the values that were sent (a coach's email, name or phone).
 */
export class MondayError extends Error {
  constructor(message: string, readonly reason: string) {
    super(message);
    this.name = 'MondayError';
  }
}

const PROVIDER_CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * Reason for a GraphQL error list. Monday reports an identifier in
 * `errors[].extensions.code` (https://developer.monday.com/api-reference/docs/errors).
 */
export function mondayGraphqlReason(errors: unknown, prefix = 'graphql'): string {
  const first: unknown = Array.isArray(errors) ? errors[0] : null;
  const extensions = first && typeof first === 'object'
    ? (first as { extensions?: unknown }).extensions
    : null;
  const code = extensions && typeof extensions === 'object'
    ? (extensions as { code?: unknown }).code
    : null;
  return typeof code === 'string' && PROVIDER_CODE.test(code) ? `${prefix}_${code}` : `${prefix}_error`;
}

/** A loggable reason for anything thrown while talking to Monday. */
export function mondayFailureReason(error: unknown): string {
  if (error instanceof MondayError) return error.reason;
  // fetch() rejects with this fixed TypeError when the request never completes.
  if (error instanceof TypeError) return error.message === 'fetch failed' ? 'network_error' : 'type_error';
  // An error class name is defined in code, never by the data being sent.
  if (error instanceof Error && error.name !== 'Error' && PROVIDER_CODE.test(error.name)) {
    return `error_${error.name}`;
  }
  return 'unknown';
}
