const mongoose = require('mongoose');

/**
 * Connect to MongoDB with a clear contextual error message on failure.
 *
 * @param {string} mongoUri
 */
async function connectDatabase(mongoUri, options = {}) {
  try {
    await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 8000,
      ...options
    });
  } catch (err) {
    throw new Error(`Failed to connect to MongoDB (${err.message}). Verify MONGO_URI and that mongod is running.`);
  }
}

/**
 * Gracefully close the active Mongoose connection.
 */
async function disconnectDatabase() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
  }
}

module.exports = {
  connectDatabase,
  disconnectDatabase
};
