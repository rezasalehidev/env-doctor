export { scanCodeEnvReferences } from './astScanner.js';
export {
  applyEnvFixes,
  auditEnvProject,
  exceedsFailThreshold,
  syncEnvExample,
} from './auditor.js';
export type { AuditProjectOptions } from './auditor.js';
export { loadDotEnv, parseDotEnv } from './dotenv.js';
export type { LoadDotEnvOptions } from './dotenv.js';
export { formatAuditJson, formatAuditPretty } from './formatters.js';
export {
  defineEnv,
  env,
  EnvValidationError,
  getSafeEnvSummary,
  maskSecretValue,
} from './runtime.js';
export type {
  NumberFieldOptions,
  SecretFieldOptions,
  StringFieldOptions,
  UrlFieldOptions,
} from './runtime.js';
export type {
  AuditSummary,
  AutoFix,
  DefineEnvOptions,
  EnvAuditFinding,
  EnvAuditReport,
  EnvCodeReference,
  EnvFieldSchema,
  EnvSyncResult,
  FailThreshold,
  FieldParseResult,
  InferEnvSchema,
  OutputFormat,
  Severity,
} from './types.js';
