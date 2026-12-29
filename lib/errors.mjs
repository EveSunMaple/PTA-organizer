export class OrganizerError extends Error {
  constructor(code, message, details = undefined) {
    super(message);
    this.name = "OrganizerError";
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

export function toErrorJSON(error) {
  if (error instanceof OrganizerError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
    };
  }
  return {
    code: error?.code || "INTERNAL_ERROR",
    message: error?.message || String(error),
  };
}

export function isAuthError(error) {
  return (
    error?.code === "AUTH_REQUIRED" ||
    error?.code === "USER_NOT_LOGGED_IN" ||
    error?.code === "USER_NOT_FOUND"
  );
}
