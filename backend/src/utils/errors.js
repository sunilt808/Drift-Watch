/**
 * Application error carrying HTTP status code and structured error code.
 */
class AppError extends Error {
  /**
   * @param {number} statusCode
   * @param {string} code
   * @param {string} message
   * @param {Array|object|null} [details]
   */
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.name = this.constructor.name;
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

/**
 * Structured configuration parse error (HTTP 422) that never echoes raw config content.
 */
class ParseError extends AppError {
  /**
   * @param {string} message
   * @param {number|null} [line]
   * @param {number|null} [column]
   */
  constructor(message, line = null, column = null) {
    const details = line !== null ? { line, column } : null;
    super(422, 'PARSE_ERROR', message, details);
    this.line = line;
    this.column = column;
  }
}

module.exports = {
  AppError,
  ParseError
};
