import type { expired, Limit } from "../src/model/catalog.ts";

type Reason = Limit | typeof expired;

// The only errors a visitor may see: controlled messages and retry hints.
export class ApiError extends Error {
  status: number;
  retryAfterMs?: number;
  reason?: Reason;
  constructor(
    status: number,
    message: string,
    retryAfterMs?: number,
    reason?: Reason,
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
  reason?: Reason,
): never {
  throw new ApiError(status, message, retryAfterMs, reason);
}
