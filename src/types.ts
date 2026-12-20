/** Severity levels ordered from highest to lowest impact. */
export type Severity = 'critical' | 'high' | 'medium' | 'low';

/** Supported CLI output formats. */
export type OutputFormat = 'pretty' | 'json' | 'github';

/** Fail threshold for CLI exit codes. */
export type FailThreshold = Severity | 'none';

/** Origin syntax where an environment variable reference was discovered. */
export type EnvCodeSource = 'process.env' | 'import.meta.env' | 'defineEnv';

/** Validation result returned by a single env field validator. */
export type FieldParseResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string };

/** Runtime validator descriptor for a single environment variable. */
export interface EnvFieldSchema<T = unknown> {
  readonly kind: string;
  readonly isOptional: boolean;
  readonly isSecret: boolean;
  readonly hasDefault: boolean;
  readonly defaultValue?: T;
  parse(rawValue: string | undefined, key: string): FieldParseResult<T>;
  optional(): EnvFieldSchema<T | undefined>;
  default(value: Exclude<T, undefined>): EnvFieldSchema<Exclude<T, undefined>>;
  refine(
    predicate: (value: T) => boolean,
    message: string
  ): EnvFieldSchema<T>;
  transform<TOut>(
    mapper: (value: T, key: string) => TOut
  ): EnvFieldSchema<TOut>;
}

/** Infers the TypeScript object type from an `env-doctor` schema map. */
export type InferEnvSchema<TSchema extends Record<string, EnvFieldSchema<unknown>>> = {
  readonly [K in keyof TSchema]: TSchema[K] extends EnvFieldSchema<infer TVal>
    ? TVal
    : never;
};

/** Options for layered `.env` cascade loading. */
export interface LoadDotEnvChainOptions {
  dir?: string;
  nodeEnv?: string;
  override?: boolean;
  expand?: boolean;
  target?: Record<string, string | undefined>;
}

/** Options accepted by `defineEnv`. */
export interface DefineEnvOptions {
  source?: Record<string, string | undefined>;
  loadDotEnv?: boolean | string;
  envCascade?: boolean | LoadDotEnvChainOptions;
  throwOnError?: boolean;
}

/** Location where `process.env.KEY`, `import.meta.env.KEY`, or `defineEnv` referenced a key. */
export interface EnvCodeReference {
  key: string;
  filePath: string;
  line: number;
  snippet: string;
  source?: EnvCodeSource;
}

/** Deterministic fix callback for `.gitignore` / config hygiene. */
export interface AutoFix {
  description: string;
  apply: (content: string) => string;
}

/** A single diagnostic finding produced by `auditEnvProject`. */
export interface EnvAuditFinding {
  ruleId: string;
  title: string;
  severity: Severity;
  filePath: string;
  line: number;
  snippet: string;
  message: string;
  recommendation: string;
  autoFix?: AutoFix;
}

/** Summary metrics for `auditEnvProject`. */
export interface AuditSummary {
  total: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  fixable: number;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  codeKeysCount: number;
  exampleKeysCount: number;
  envKeysCount: number;
  filesScanned: number;
  durationMs: number;
}

/** Full report returned by `auditEnvProject`. */
export interface EnvAuditReport {
  findings: EnvAuditFinding[];
  codeReferences: EnvCodeReference[];
  exampleKeys: string[];
  envKeys: string[];
  summary: AuditSummary;
}

/** Result returned by `syncEnvExample`. */
export interface EnvSyncResult {
  filePath: string;
  addedKeys: string[];
  content: string;
  wroteFile: boolean;
}

/** Project-level configuration loaded from `.envdoctorrc.json` or `package.json`. */
export interface EnvDoctorConfig {
  ignorePaths?: string[];
  ignoreKeys?: string[];
  ignoreRules?: string[];
  envFile?: string;
  exampleFile?: string;
  failOn?: FailThreshold;
}

/** Value mismatch entry reported by `diffEnvFiles`. */
export interface EnvDiffChange {
  key: string;
  leftValue: string;
  rightValue: string;
}

/** Result returned by `diffEnvFiles`. */
export interface EnvDiffReport {
  leftFile: string;
  rightFile: string;
  onlyInLeft: string[];
  onlyInRight: string[];
  different: EnvDiffChange[];
  sameCount: number;
  hasDrift: boolean;
}
