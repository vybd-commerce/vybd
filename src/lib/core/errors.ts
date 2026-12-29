/** Service errors carry an HTTP status. */
export class NotFoundError extends Error {
  status = 404;
}
export class ForbiddenError extends Error {
  status = 403;
}
export class InvalidStateError extends Error {
  status = 409;
}
