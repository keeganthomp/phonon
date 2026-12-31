import type { Limit } from "../src/model/catalog.ts";

// The only errors a visitor may see: controlled messages and retry hints.
export class ApiError extends Error {
  status: number;
  retryAfterMs?: number;
  reason?: Limit;
  constructor(
    status: number,
    message: string,
    retryAfterMs?: number,
    reason?: Limit,
  ) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.reason = reason;
  }
}

export function fail(
  status: number,
  message: string,
  retryAfterMs?: number,
  reason?: Limit,
): never {
  throw new ApiError(status, message, retryAfterMs, reason);
}
