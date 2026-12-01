export class DomainError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 404 | 408 | 409 | 413 | 429 | 503 = 400) { super(code); }
}
