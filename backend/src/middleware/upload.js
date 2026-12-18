const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { detectFormatFromFilename } = require('../parsers/detectFormat');
const { MAX_UPLOAD_BYTES } = require('../utils/constants');

/**
 * Memory-only multer middleware enforcing 200 KB file cap and strict extension allow-list.
 * Raw files never touch disk and Content-Type is ignored.
 */
const uploadSingleSnapshot = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_UPLOAD_BYTES,
    files: 1
  },
  fileFilter: (_req, file, cb) => {
    try {
      detectFormatFromFilename(file.originalname);
      cb(null, true);
    } catch (err) {
      cb(err);
    }
  }
}).single('file');

/**
 * Shared express-rate-limit factory with test-safe ceilings.
 *
 * @param {{ nodeEnv: string, maxProd: number, maxTest: number, message: string }} opts
 */
function buildRateLimiter({ nodeEnv, maxProd, maxTest, message }) {
  return rateLimit({
    windowMs: 60 * 1000,
    max: nodeEnv === 'test' ? maxTest : maxProd,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMITED',
        message
      }
    }
  });
}

/**
 * Rate limiter protecting snapshot ingestion endpoint.
 *
 * @param {string} nodeEnv
 */
function createUploadRateLimiter(nodeEnv) {
  return buildRateLimiter({
    nodeEnv,
    maxProd: 60,
    maxTest: 1000,
    message: 'Too many snapshot upload requests. Please retry shortly.'
  });
}

/**
 * Rate limiter protecting compute-heavy drift, gate, report, simulation, and AI heal endpoints.
 *
 * @param {string} nodeEnv
 */
function createComputeRateLimiter(nodeEnv) {
  return buildRateLimiter({
    nodeEnv,
    maxProd: 60,
    maxTest: 5000,
    message: 'Too many compute requests. Please retry shortly.'
  });
}

/**
 * General API rate limiter for /api routes.
 *
 * @param {string} nodeEnv
 */
function createApiRateLimiter(nodeEnv) {
  return buildRateLimiter({
    nodeEnv,
    maxProd: 200,
    maxTest: 10000,
    message: 'Too many API requests. Please retry shortly.'
  });
}

module.exports = {
  uploadSingleSnapshot,
  createUploadRateLimiter,
  createComputeRateLimiter,
  createApiRateLimiter
};
