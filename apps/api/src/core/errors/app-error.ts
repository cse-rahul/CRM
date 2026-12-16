/**
 * Business errors with a stable machine code. The exception filter turns them into the shared
 * error shape: { statusCode, code, message, details, requestId }.
 */
export class AppError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }

  static badRequest(code: string, message: string, details?: unknown) {
    return new AppError(400, code, message, details);
  }
  static unauthorized(code = 'UNAUTHENTICATED', message = 'Authentication required') {
    return new AppError(401, code, message);
  }
  static forbidden(code = 'FORBIDDEN', message = 'You do not have permission to do this') {
    return new AppError(403, code, message);
  }
  /** Also used for records outside the caller's scope, so their existence is not revealed. */
  static notFound(message = 'Not found') {
    return new AppError(404, 'NOT_FOUND', message);
  }
  static conflict(code: string, message: string, details?: unknown) {
    return new AppError(409, code, message, details);
  }
  static unprocessable(code: string, message: string, details?: unknown) {
    return new AppError(422, code, message, details);
  }
}
