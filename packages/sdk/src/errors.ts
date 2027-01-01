/**
 * Error taxonomy for the Teachfluence SDK.
 *
 * Three distinct kinds, because callers handle them differently and collapsing
 * them into one `Error` forces every caller to parse messages:
 *
 *   - `TeachfluenceTransportError` — the request did not complete or did not
 *     come back as GraphQL. Retryable in principle.
 *   - `TeachfluenceOperationError` — the server rejected the operation itself
 *     (unknown persisted id, unauthorized, malformed). A bug in the caller or a
 *     version skew; retrying will not help.
 *   - `TeachfluenceUserError` — a business rule said no ("coupon expired",
 *     "seat unavailable"). Expected, and belongs in the UI, not in a log.
 *
 * That last distinction is the one worth being strict about. The platform
 * returns business failures as `userErrors` inside a 200 response; they are
 * thrown as their own typed error so a caller can show the reason in the UI.
 */

/** One entry from a mutation's `userErrors`. */
export interface UserError {
  code: string;
  /**
   * PATH to the offending input field, not a name — the schema types this
   * `[String!]!` and the API sends the whole path, e.g.
   * `['input', 'couponCode']`. Declaring it as a string here is what made
   * `forField` unable to match anything.
   */
  field: readonly string[];
  message: string;
  /**
   * Machine-readable detail, when the operation selects it. File uploads put
   * the refusal reason here (`params.reason`, e.g. `FILE_TOO_LARGE`) with the
   * limit that was hit.
   */
  params?: Record<string, unknown> | null;
  /** Seconds to wait before retrying, on a `RATE_LIMITED` refusal. */
  retryAfterSeconds?: number | null;
}

export class TeachfluenceOperationError extends Error {
  readonly errors: readonly unknown[];
  readonly operationId: string;

  constructor(
    message: string,
    init: { errors: readonly unknown[]; operationId: string },
  ) {
    super(message);
    this.name = 'TeachfluenceOperationError';
    this.errors = init.errors;
    this.operationId = init.operationId;
    Object.setPrototypeOf(this, TeachfluenceOperationError.prototype);
  }
}

export class TeachfluenceTransportError extends Error {
  readonly status?: number;

  constructor(message: string, init?: { cause?: unknown; status?: number }) {
    // `cause` goes through the Error constructor rather than being redeclared
    // as a field: ES2022 Error already owns that property, so a redeclaration
    // shadows the built-in and loses the runtime plumbing that makes `cause`
    // show up in a printed stack.
    super(message, { cause: init?.cause });
    this.name = 'TeachfluenceTransportError';
    this.status = init?.status;
    Object.setPrototypeOf(this, TeachfluenceTransportError.prototype);
  }
}

export class TeachfluenceUserError extends Error {
  readonly userErrors: readonly UserError[];

  constructor(userErrors: readonly UserError[]) {
    // Surface the first message so an uncaught one still reads sensibly in a
    // console, while the full list stays available for field-level display.
    super(userErrors[0]?.message ?? 'The request was rejected.');
    this.name = 'TeachfluenceUserError';
    this.userErrors = userErrors;
    Object.setPrototypeOf(this, TeachfluenceUserError.prototype);
  }

  /**
   * The error for a given form field, if the server attributed one.
   *
   * Matches a SEGMENT of the field path rather than the whole thing. The API
   * reports where in the input the failure was — `['input', 'couponCode']` —
   * but a caller is holding a form field called `couponCode` and should not
   * have to know that the mutation wraps its arguments in an `input` object,
   * nor reconstruct that path to ask a question about their own form.
   */
  forField(field: string): UserError | undefined {
    return this.userErrors.find((error) => error.field.includes(field));
  }
}

export function isUserError(error: unknown): error is TeachfluenceUserError {
  return error instanceof TeachfluenceUserError;
}
