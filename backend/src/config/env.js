const { z } = require('zod');

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().trim().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(5000),
  MONGO_URI: z.string().trim().min(1, 'MONGO_URI is required'),
  HASH_PEPPER: z
    .string()
    .min(32, 'HASH_PEPPER must be at least 32 characters long for HMAC secret isolation'),
  CORS_ORIGIN: z.string().default('http://127.0.0.1:5173,http://localhost:5173'),
  GEMINI_API_KEY: z.string().trim().optional().default(''),
  GEMINI_MODEL: z.string().trim().min(1).default('gemini-2.5-flash')
});

/**
 * Validate and normalize runtime environment configuration.
 * Fails fast with actionable error messages if required secrets/URIs are missing.
 *
 * @param {Record<string, string | undefined>} [rawEnv]
 * @returns {{ nodeEnv: string, host: string, port: number, mongoUri: string, hashPepper: string, corsOrigins: string[], geminiApiKey: string, geminiModel: string }}
 */
function loadConfig(rawEnv = process.env) {
  const parsed = envSchema.safeParse(rawEnv);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid server configuration: ${issues}`);
  }

  return {
    nodeEnv: parsed.data.NODE_ENV,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    mongoUri: parsed.data.MONGO_URI,
    hashPepper: parsed.data.HASH_PEPPER,
    corsOrigins: parsed.data.CORS_ORIGIN.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    geminiApiKey: parsed.data.GEMINI_API_KEY || '',
    geminiModel: parsed.data.GEMINI_MODEL
  };
}

module.exports = {
  loadConfig
};
