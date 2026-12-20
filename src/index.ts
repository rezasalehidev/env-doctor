export { scanCodeEnvReferences } from './astScanner.js';
export {
  applyEnvFixes,
  auditEnvProject,
  diffEnvFiles,
  exceedsFailThreshold,
  loadAuditConfig,
  syncEnvExample,
} from './auditor.js';
export type {
  AuditProjectOptions,
  DiffEnvFilesOptions,
  SyncEnvExampleOptions,
} from './auditor.js';
export {
  loadDotEnv,
  loadDotEnvChain,
  parseDotEnv,
  parseDotEnvEntries,
} from './dotenv.js';
export type {
  DotEnvChainResult,
  DotEnvDuplicate,
  DotEnvEntry,
  DotEnvParseDetails,
  LoadDotEnvOptions,
  ParseDotEnvOptions,
} from './dotenv.js';
export {
  formatAuditGithub,
  formatAuditJson,
  formatAuditPretty,
  formatDiffJson,
  formatDiffPretty,
} from './formatters.js';
export {
  defineEnv,
  env,
  EnvValidationError,
  getSafeEnvSummary,
  maskSecretValue,
} from './runtime.js';
export type {
  CustomFieldOptions,
  DurationFieldOptions,
  ListFieldOptions,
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
  EnvCodeSource,
  EnvDiffChange,
  EnvDiffReport,
  EnvDoctorConfig,
  EnvFieldSchema,
  EnvSyncResult,
  FailThreshold,
  FieldParseResult,
  InferEnvSchema,
  LoadDotEnvChainOptions,
  OutputFormat,
  Severity,
} from './types.js';
export { VERSION } from './version.js';
