import { logger } from '@/lib/logging/safe-logger';

type TeamImageRoute = 'accept' | 'reject' | 'regen' | 'candidates' | 'generate-for-team';

const safeNames = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError',
  'PostgrestError', 'StorageError', 'StorageApiError', 'StorageUnknownError',
  'AuthApiError', 'AuthRetryableFetchError', 'AuthUnknownError',
]);

const safeCodes = new Set([
  '08006', '22023', '22P02', '23502', '23503', '23505', '23514', '40001', '40P01',
  '42501', '42703', '42883', '42P01', '53300', '57014', '57P01', 'XX000',
  'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003', 'PGRST100', 'PGRST116',
  'PGRST200', 'PGRST201', 'PGRST202', 'PGRST203', 'PGRST204', 'PGRST205',
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT',
]);

function httpErrorStatus(value: unknown): number | undefined {
  const number = typeof value === 'string' && /^[45][0-9]{2}$/.test(value) ? Number(value) : value;
  if (typeof number === 'number' && Number.isInteger(number) && number >= 400 && number <= 599) {
    return number;
  }
}

export function logTeamImageFailure(route: TeamImageRoute, step: string, error: unknown): void {
  const { name, code, status, statusCode } = typeof error === 'object' && error !== null
    ? error as { name?: unknown; code?: unknown; status?: unknown; statusCode?: unknown }
    : {};
  const diagnostics: { errorName: string; errorCode?: string; errorStatus?: number } = {
    errorName: typeof name === 'string' && safeNames.has(name) ? name : 'Error',
  };
  if (typeof code === 'string' && safeCodes.has(code)) diagnostics.errorCode = code;
  const errorStatus = httpErrorStatus(status) ?? httpErrorStatus(statusCode);
  if (errorStatus !== undefined) diagnostics.errorStatus = errorStatus;

  // Route and step come from fixed call sites. Never send the original error to the logger.
  logger.error(`Team image ${route}: ${step} failed`, diagnostics);
}
