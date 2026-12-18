require('dotenv').config();
const { loadConfig } = require('./config/env');
const { connectDatabase } = require('./config/db');
const { createApp } = require('./app');

async function start() {
  const config = loadConfig(process.env);
  await connectDatabase(config.mongoUri);

  const app = createApp(config);
  app.listen(config.port, config.host, () => {
    console.log(`DriftWatch API listening on http://${config.host}:${config.port}`);
  });
}

start().catch((err) => {
  console.error(`Startup failed: ${err.message}`);
  process.exit(1);
});
