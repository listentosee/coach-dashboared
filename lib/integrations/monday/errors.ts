/**
 * A Monday failure with a fixed reason code that is safe to log.
 *
 * The reason is built only from fixed strings, an HTTP status, or the
 * provider's own error identifier. It never carries message text, which can
 * echo the values that were sent (a coach's email, name or phone).
 */
export class MondayError extends Error {
  /**
   * @param detail Extra loggable fields. Identifiers only: a column id, a
   * column type, an operation name. Never a value that was sent.
   */
  constructor(message: string, readonly reason: string, readonly detail: MondayErrorDetail = {}) {
    super(message);
    this.name = 'MondayError';
  }
}

export type MondayErrorDetail = Partial<Record<'operation' | 'columnId' | 'columnType' | 'validationCode', string>>;

const PROVIDER_CODE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

function firstExtensions(errors: unknown): Record<string, unknown> | null {
  const first: unknown = Array.isArray(errors) ? errors[0] : null;
  const extensions = first && typeof first === 'object' ? (first as { extensions?: unknown }).extensions : null;
  return extensions && typeof extensions === 'object' ? extensions as Record<string, unknown> : null;
}

/**
 * The identifier fields Monday attaches to a column error
 * (`errors[].extensions.error_data`). The rejected value itself is never read.
 */
export function mondayGraphqlDetail(errors: unknown): MondayErrorDetail {
  const data = firstExtensions(errors)?.error_data;
  if (!data || typeof data !== 'object') return {};

  const fields = data as Record<string, unknown>;
  const detail: MondayErrorDetail = {};
  const sources = [
    ['columnId', fields.column_id],
    ['columnType', fields.column_type],
    ['validationCode', fields.column_validation_error_code],
  ] as const;
  for (const [key, value] of sources) {
    if (typeof value === 'string' && PROVIDER_CODE.test(value)) detail[key] = value;
  }
  return detail;
}

/**
 * Reason for a GraphQL error list. Monday reports an identifier in
 * `errors[].extensions.code` (https://developer.monday.com/api-reference/docs/errors).
 */
export function mondayGraphqlReason(errors: unknown, prefix = 'graphql'): string {
  const code = firstExtensions(errors)?.code;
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

/** The loggable identifier fields carried by a Monday failure, if any. */
export function mondayFailureDetail(error: unknown): MondayErrorDetail {
  return error instanceof MondayError ? { ...error.detail } : {};
}
