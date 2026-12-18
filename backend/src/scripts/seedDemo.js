require('dotenv').config();
const { loadConfig } = require('../config/env');
const { connectDatabase, disconnectDatabase } = require('../config/db');
const { seedDemoProject } = require('../services/demoService');

async function run() {
  const config = loadConfig(process.env);
  await connectDatabase(config.mongoUri);
  try {
    const res = await seedDemoProject(config.hashPepper);
    console.log(
      `Seed complete: project="${res.project.name}" (id=${res.project._id}, created=${res.created})`
    );
  } finally {
    await disconnectDatabase();
  }
}

run().catch((err) => {
  console.error(`Seed failed: ${err.message}`);
  process.exit(1);
});
