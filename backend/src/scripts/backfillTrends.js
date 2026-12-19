const mongoose = require('mongoose');
const dotenv = require('dotenv');
const path = require('path');
const { loadConfig } = require('../config/env');
const { backfillAllScoreSamples } = require('../services/trendsService');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main() {
  const cfg = loadConfig();
  await mongoose.connect(cfg.mongoUri);
  try {
    const result = await backfillAllScoreSamples();
    console.log(
      `Trends backfill complete: projects=${result.projectsProcessed}, upserted=${result.samplesUpserted}, totalSamples=${result.totalCount}`
    );
  } finally {
    await mongoose.disconnect();
  }
}

main().catch((err) => {
  console.error(`Trends backfill failed: ${err.message}`);
  process.exit(1);
});

