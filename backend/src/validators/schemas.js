const { z } = require('zod');

function isSafeRegexPattern(pattern) {
  if (!pattern) return true;
  if (/\\[1-9]/.test(pattern)) return false;
  const stripped = String(pattern)
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '_');
  if (/\([^()]*[+*][^()]*\)[+*?{]/.test(stripped)) {
    return false;
  }
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

function isPrivateIpOrReservedHost(rawHost) {
  const host = String(rawHost || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.internal') ||
    host.endsWith('.local') ||
    host === '0.0.0.0' ||
    host === '::' ||
    host === '::1' ||
    host.startsWith('::ffff:') ||
    host.startsWith('fe80:') ||
    host.startsWith('fc') ||
    host.startsWith('fd')
  ) {
    return true;
  }

  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [a, b, c, d] = ipv4Match.slice(1).map(Number);
    if ([a, b, c, d].some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isSafeWebhookUrl(rawUrl, nodeEnv = process.env.NODE_ENV) {
  if (!rawUrl) return true;
  let parsed;
  try {
    parsed = new URL(String(rawUrl));
  } catch {
    return false;
  }
  if (parsed.username || parsed.password) {
    return false;
  }
  if (nodeEnv !== 'production' && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1') {
    return true;
  }
  if (parsed.protocol !== 'https:') {
    return false;
  }
  return !isPrivateIpOrReservedHost(parsed.hostname);
}

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid project ID format.');

const createProjectSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, 'Project name must be at least 2 characters.')
    .max(80, 'Project name must be at most 80 characters.'),
  description: z.string().trim().max(300, 'Description must be at most 300 characters.').optional().default(''),
  environments: z
    .array(
      z
        .string()
        .trim()
        .min(1, 'Environment name cannot be empty.')
        .max(30, 'Environment name must be at most 30 characters.')
        .regex(/^[A-Za-z0-9_-]+$/, 'Environment names may only contain letters, numbers, "-" or "_".')
    )
    .min(2, 'At least 2 unique environments are required.')
    .max(10, 'At most 10 environments are supported.')
    .refine((envs) => new Set(envs.map((e) => e.toLowerCase())).size === envs.length, {
      message: 'Environment names must be unique.'
    })
});

const pasteSnapshotSchema = z.object({
  environment: z.string().trim().min(1, 'Environment is required.'),
  format: z.string().trim().min(1, 'Format is required.'),
  content: z.string({ error: 'Configuration content is required.' })
});

const snapshotListQuerySchema = z.object({
  environment: z.string().trim().min(1).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50)
});

const auditListQuerySchema = z.object({
  eventType: z.string().trim().max(40).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(30)
});

const fixQuerySchema = z.object({
  target: z.string().trim().min(1, 'Target environment query param is required.'),
  baseline: z.string().trim().min(1, 'Baseline environment query param is required.'),
  format: z.string().trim().optional().default('env')
});

const compareVersionsQuerySchema = z.object({
  environment: z.string().trim().min(1, 'Environment query param is required.'),
  from: z.coerce.number().int().min(1, 'From version must be >= 1.'),
  to: z.coerce.number().int().min(1, 'To version must be >= 1.')
});

const aliasItemSchema = z.object({
  alias: z.string().trim().min(1, 'Alias key is required.').max(120),
  canonical: z.string().trim().min(1, 'Canonical key is required.').max(120)
});

const contractRuleSchema = z.object({
  key: z.string().trim().min(1, 'Contract key is required.').max(120),
  required: z.boolean().optional().default(false),
  expectedType: z.enum(['string', 'number', 'boolean', 'null']).optional(),
  minLength: z.coerce.number().int().min(0).max(4096).optional(),
  minNumber: z.coerce.number().optional(),
  maxNumber: z.coerce.number().optional(),
  allowedValues: z.array(z.string().trim().min(1)).max(30).optional().default([]),
  pattern: z
    .string()
    .trim()
    .max(200)
    .refine(
      (val) => isSafeRegexPattern(val),
      'Invalid or unsafe regular expression pattern (nested quantifiers/backreferences disallowed).'
    )
    .optional(),
  environments: z.array(z.string().trim().min(1)).max(10).optional().default([])
});

const gatePolicySchema = z.object({
  minSyncScore: z.coerce.number().min(0).max(100).default(80),
  blockOnHigh: z.boolean().default(true),
  blockOnMediumInTarget: z.boolean().default(false),
  blockOnSecretReuse: z.boolean().default(true),
  enforceOnUpload: z.boolean().default(false),
  requiredKeys: z.array(z.string().trim().min(1)).max(50).default([]),
  secretMaxAgeDays: z.coerce.number().int().min(1).max(3650).default(90)
});

const bannedRuleSchema = z.object({
  key: z.string().trim().max(120).optional().default(''),
  valuePattern: z
    .string()
    .trim()
    .max(200)
    .refine(
      (val) => isSafeRegexPattern(val),
      'Invalid or unsafe regular expression pattern (nested quantifiers/backreferences disallowed).'
    )
    .optional()
    .default(''),
  environments: z.array(z.string().trim().min(1)).max(10).optional().default([]),
  reason: z.string().trim().max(200).optional().default('Banned configuration value')
});

const updatePoliciesSchema = z.object({
  aliases: z.array(aliasItemSchema).max(50).optional(),
  ignoredKeys: z.array(z.string().trim().min(1).max(120)).max(100).optional(),
  contractRules: z.array(contractRuleSchema).max(50).optional(),
  bannedRules: z.array(bannedRuleSchema).max(50).optional(),
  gatePolicy: gatePolicySchema.optional()
});

const updateFindingStateSchema = z.object({
  key: z.string().trim().min(1).max(120),
  ruleId: z.string().trim().min(1).max(80),
  status: z.enum(['open', 'acknowledged', 'muted']),
  owner: z.string().trim().max(80).optional().default(''),
  reason: z.string().trim().max(240).optional().default(''),
  expiresAt: z.string().datetime().nullable().optional().default(null)
});

const importContractSchema = z.object({
  kind: z.enum(['schema', 'env-example']).default('schema'),
  content: z.string().min(1, 'Contract content is required.')
});

const codeScanSchema = z.object({
  mode: z.enum(['snippets', 'workspace']).default('snippets'),
  dir: z.string().trim().max(200).optional().default('backend/src'),
  snippets: z
    .array(
      z.object({
        filename: z.string().trim().min(1).max(120),
        content: z.string().max(100000)
      })
    )
    .max(25)
    .optional()
    .default([])
});

const monitorUpdateSchema = z.object({
  enabled: z.boolean().default(false),
  intervalMinutes: z.coerce.number().int().min(1).max(1440).default(15),
  webhookUrl: z
    .string()
    .trim()
    .max(300)
    .refine(
      (val) => isSafeWebhookUrl(val),
      'Webhook URL must use a public https:// endpoint (localhost/private/metadata IPs blocked in production).'
    )
    .optional()
    .default('')
});

const liveCompareSchema = z.object({
  environment: z.string().trim().min(1, 'Target environment is required.'),
  runtimeValues: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
    .optional()
    .default({}),
  runtimeFingerprints: z.record(z.string(), z.string()).optional().default({})
});

const runGateSchema = z.object({
  target: z.string().trim().min(1, 'Target environment is required.'),
  baseline: z.string().trim().min(1, 'Baseline environment is required.'),
  policy: gatePolicySchema.partial().optional()
});

const simulateFixSchema = z.object({
  target: z.string().trim().min(1),
  baseline: z.string().trim().min(1),
  adoptKeys: z.array(z.string().trim().min(1)).max(200).optional().default([]),
  alignKeys: z.array(z.string().trim().min(1)).max(200).optional().default([])
});

const ciHealSchema = z.object({
  target: z.string().trim().min(1, 'Target environment is required.'),
  baseline: z.string().trim().min(1, 'Baseline environment is required.'),
  rawFailureLog: z.string().max(12000).optional().default('')
});

const ciHealOutcomeSchema = z.object({
  outcome: z.enum(['accurate', 'false_positive', 'pr_merged', 'rerun_resolved']),
  note: z.string().trim().max(200).optional().default('')
});

const trendsQuerySchema = z.object({
  pair: z.string().trim().max(80).optional().default(''),
  limit: z.coerce.number().int().min(1).max(200).optional().default(30)
});

const keyParamSchema = z.string().trim().min(1, 'Key path is required.').max(200);

const keyHistoryQuerySchema = z.object({
  environment: z.string().trim().max(30).optional().default(''),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50)
});

const rollbackQuerySchema = z.object({
  environment: z.string().trim().min(1, 'Environment query param is required.'),
  toVersion: z.coerce.number().int().min(1, 'Target version must be >= 1.'),
  format: z.string().trim().optional().default('env')
});

module.exports = {
  objectIdSchema,
  createProjectSchema,
  pasteSnapshotSchema,
  snapshotListQuerySchema,
  auditListQuerySchema,
  fixQuerySchema,
  compareVersionsQuerySchema,
  updatePoliciesSchema,
  updateFindingStateSchema,
  importContractSchema,
  codeScanSchema,
  monitorUpdateSchema,
  liveCompareSchema,
  runGateSchema,
  simulateFixSchema,
  ciHealSchema,
  ciHealOutcomeSchema,
  trendsQuerySchema,
  keyParamSchema,
  keyHistoryQuerySchema,
  rollbackQuerySchema,
  isSafeWebhookUrl,
  isSafeRegexPattern
};
