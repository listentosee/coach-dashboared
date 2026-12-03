// PAT-API-01: Consistent API response wrapper

import { ApiException } from '@/lib/errors';

export interface ApiResponse<T> {
  data: T | null;
  error: ApiError | null;
  meta?: {
    page?: number;
    pageSize?: number;
    total?: number;
    hasMore?: boolean;
  };
}

export interface ApiError {
  code: string;          // Machine-readable: 'NOT_FOUND', 'VALIDATION_ERROR', etc.
  message: string;       // Human-readable
  details?: unknown;     // Optional structured details (validation errors, etc.)
}

export function success<T>(data: T, meta?: ApiResponse<T>['meta']): ApiResponse<T> {
  return { data, error: null, meta };
}

export function paginated<T>(data: T[], page: number, pageSize: number, total: number): ApiResponse<T[]> {
  return { data, error: null, meta: { page, pageSize, total, hasMore: page * pageSize < total } };
}

export function error(code: string, message: string, status: number = 400): never {
  // Next.js API route handlers catch this via PAT-ERR-01
  throw new ApiException(code, message, status);
}
