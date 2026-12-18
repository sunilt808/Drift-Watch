const crypto = require('crypto');
const multer = require('multer');
const { ZodError } = require('zod');
const { AppError } = require('../utils/errors');

/**
 * Catch-all 404 handler for unknown API routes.
 */
function notFoundHandler(_req, _res, next) {
  next(new AppError(404, 'NOT_FOUND', 'Requested route does not exist.'));
}

/**
 * Central Express error middleware.
 * Maps validation, multer, parse, and Mongoose errors to consistent JSON envelopes
 * without ever leaking raw request bodies or secret values.
 */
function errorHandler(err, _req, res, _next) {
  if (err instanceof multer.MulterError) {
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: {
          code: 'PAYLOAD_TOO_LARGE',
          message: 'Uploaded file exceeds the 200 KB limit.'
        }
      });
    }
    return res.status(400).json({
      error: {
        code: 'UPLOAD_ERROR',
        message: 'Invalid multipart upload request.'
      }
    });
  }

  if (err instanceof ZodError) {
    return res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: err.issues[0]?.message || 'Request validation failed.',
        details: err.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message
        }))
      }
    });
  }

  if (err instanceof AppError) {
    const payload = {
      code: err.code,
      message: err.message
    };
    if (err.details) {
      payload.details = err.details;
    }
    return res.status(err.statusCode).json({ error: payload });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: {
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request payload exceeds the size limit.'
      }
    });
  }

  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({
      error: {
        code: 'INVALID_JSON',
        message: 'Malformed JSON request body.'
      }
    });
  }

  if (err && err.code === 11000) {
    return res.status(409).json({
      error: {
        code: 'CONFLICT',
        message: 'A resource with the same unique key already exists.'
      }
    });
  }

  const requestId = crypto.randomUUID();
  console.error(`[error:${requestId}] Internal failure (${err?.name || 'Error'})`);

  return res.status(500).json({
    error: {
      code: 'INTERNAL_ERROR',
      message: 'An unexpected internal error occurred.',
      details: { requestId }
    }
  });
}

module.exports = {
  notFoundHandler,
  errorHandler
};
