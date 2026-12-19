require('dotenv').config();
const { loadConfig } = require('./config/env');
const { connectDatabase } = require('./config/db');
const { createApp } = require('./app');
const { startMonitorScheduler } = require('./services/monitorScheduler');

async function start() {
  const config = loadConfig(process.env);
  await connectDatabase(config.mongoUri);

  const app = createApp(config);
  const stopScheduler =
    config.nodeEnv !== 'test' ? startMonitorScheduler({ hashPepper: config.hashPepper }) : () => {};

  const server = app.listen(config.port, config.host, () => {
    console.log(`DriftWatch API listening on http://${config.host}:${config.port} [auth=${config.authMode}]`);
  });

  server.on('close', stopScheduler);
}

start().catch((err) => {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
});
