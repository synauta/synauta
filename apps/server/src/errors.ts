export class DomainError extends Error {
  constructor(readonly code: string, readonly status: 400 | 404 | 409 | 503 = 400) { super(code); }
}
