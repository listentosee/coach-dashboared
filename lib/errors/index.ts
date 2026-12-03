// PAT-ERR-01: Typed error classes
// All errors flow through the apiHandler wrapper (PAT-API-01).

export class ApiException extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number = 400,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'ApiException';
  }
}

export class AuthError extends ApiException {
  constructor(code: 'NOT_AUTHENTICATED' | 'INSUFFICIENT_ROLE') {
    const messages = {
      NOT_AUTHENTICATED: 'Authentication required',
      INSUFFICIENT_ROLE: 'Insufficient permissions',
    };
    super(code, messages[code], code === 'NOT_AUTHENTICATED' ? 401 : 403);
  }
}

export class NotFoundError extends ApiException {
  constructor(resource: string) {
    super('NOT_FOUND', `${resource} not found`, 404);
  }
}

export class ValidationError extends ApiException {
  constructor(details: unknown) {
    super('VALIDATION_ERROR', 'Invalid request data', 422, details);
  }
}
