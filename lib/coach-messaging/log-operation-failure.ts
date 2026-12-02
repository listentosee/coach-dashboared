import { isAuthSessionMissingError } from '@supabase/supabase-js'
import { logger } from '@/lib/logging/safe-logger'

type MessagingStep =
  | 'upload authentication' | 'upload reservation' | 'upload storage write' | 'upload unexpected'
  | 'file authentication' | 'file storage read' | 'file unexpected'
  | 'message authentication' | 'message insert' | 'message alert queue' | 'message unexpected'
  | 'announcement authentication' | 'announcement send' | 'announcement unexpected'

const safeNames = new Set([
  'Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError', 'TimeoutError',
  'PostgrestError', 'StorageError', 'StorageApiError', 'StorageUnknownError',
  'AuthApiError', 'AuthRetryableFetchError', 'AuthSessionMissingError', 'AuthUnknownError',
])

const safeCodes = new Set([
  '08006', '22023', '22P02', '23502', '23503', '23505', '23514', '40001', '40P01',
  '42501', '42703', '42883', '42P01', '53300', '57014', '57P01', 'XX000',
  'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003', 'PGRST100', 'PGRST116',
  'PGRST200', 'PGRST201', 'PGRST202', 'PGRST203', 'PGRST204', 'PGRST205',
  'ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT',
])

export function logMessagingFailure(step: MessagingStep, error: unknown): void {
  if (step.endsWith(' authentication') && isAuthSessionMissingError(error)) return

  const { name, code } = typeof error === 'object' && error !== null
    ? error as { name?: unknown; code?: unknown }
    : {}
  const diagnostics: { errorName: string; errorCode?: string } = {
    errorName: typeof name === 'string' && safeNames.has(name) ? name : 'Error',
  }
  if (typeof code === 'string' && safeCodes.has(code)) diagnostics.errorCode = code

  logger.error(`Messaging ${step} failed`, diagnostics)
}
