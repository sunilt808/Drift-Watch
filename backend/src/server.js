require('dotenv').config();
const { loadConfig } = require('./config/env');
const { connectDatabase, disconnectDatabase } = require('./config/db');
const { createApp } = require('./app');
const { startMonitorScheduler } = require('./services/monitorScheduler');

function logLifecycle(event, details = {}) {
  console.log(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'info',
      event,
      ...details
    })
  );
}

/**
 * Create an idempotent graceful shutdown handler for SIGTERM/SIGINT.
 */
function createShutdownHandler({
  server,
  stopScheduler = () => {},
  disconnectDb = disconnectDatabase,
  exitFn = (code) => process.exit(code),
  timeoutMs = 10000
}) {
  let shuttingDown = false;

  return function handleSignal(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logLifecycle('server_shutdown_initiated', { signal });

    stopScheduler();

    const forceTimer = setTimeout(() => {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          level: 'error',
          event: 'server_shutdown_timeout',
          signal
        })
      );
      exitFn(1);
    }, timeoutMs);
    if (typeof forceTimer.unref === 'function') {
      forceTimer.unref();
    }

    const finalize = async (closeErr) => {
      try {
        await disconnectDb();
      } catch (dbErr) {
        console.error(`Disconnect failed during shutdown: ${dbErr.message}`);
        clearTimeout(forceTimer);
        exitFn(1);
        return;
      }
      clearTimeout(forceTimer);
      logLifecycle('server_shutdown_complete', { signal });
      exitFn(closeErr ? 1 : 0);
    };

    if (server && typeof server.close === 'function') {
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
      server.close(finalize);
    } else {
      finalize(null);
    }
  };
}

async function startServer(rawEnv = process.env) {
  let config;
  try {
    config = loadConfig(rawEnv);
  } catch (err) {
    console.error(`Configuration error: ${err.message}`);
    process.exit(1);
    return null;
  }

  await connectDatabase(config.mongoUri);

  const app = createApp(config);
  const stopScheduler =
    config.nodeEnv !== 'test' ? startMonitorScheduler({ hashPepper: config.hashPepper }) : () => {};

  const server = await new Promise((resolve, reject) => {
    const srv = app.listen(config.port, config.host, () => {
      logLifecycle('server_started', {
        host: config.host,
        port: config.port,
        authMode: config.authMode,
        nodeEnv: config.nodeEnv
      });
      resolve(srv);
    });
    srv.on('error', reject);
  });

  const handleShutdown = createShutdownHandler({
    server,
    stopScheduler,
    disconnectDb: disconnectDatabase
  });

  process.on('SIGTERM', () => handleShutdown('SIGTERM'));
  process.on('SIGINT', () => handleShutdown('SIGINT'));

  return { server, config, handleShutdown };
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error(`Startup failed: ${err.message}`);
    process.exit(1);
  });
}

module.exports = {
  startServer,
  createShutdownHandler
};
