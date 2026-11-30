export class DomainError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 404 | 409 | 429 | 503 = 400) { super(code); }
}
