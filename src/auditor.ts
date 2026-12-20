import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { scanCodeEnvReferences } from './astScanner.js';
import { parseDotEnv, parseDotEnvEntries } from './dotenv.js';
import { maskSecretValue } from './runtime.js';
import type {
  AuditSummary,
  EnvAuditFinding,
  EnvAuditReport,
  EnvCodeReference,
  EnvDiffChange,
  EnvDiffReport,
  EnvDoctorConfig,
  EnvSyncResult,
  FailThreshold,
  Severity,
} from './types.js';

const ENV_IGNORE_PATTERN = /^\s*\.env(\*|\.\*)?(\s|$)/m;

const REAL_SECRET_VALUE_PATTERN =
  /(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|(?:sk|rk)_live_[0-9a-zA-Z]{16,}|whsec_[0-9a-zA-Z]{16,}|ghp_[0-9a-zA-Z]{30,}|github_pat_[0-9a-zA-Z_]{30,}|sk-(?:proj-)?[0-9a-zA-Z_-]{24,}|AIza[0-9A-Za-z_-]{35}|xox[baprs]-[0-9a-zA-Z-]{10,}|glpat-[0-9a-zA-Z_-]{20,})/;

const CONNECTION_CREDENTIAL_PATTERN =
  /(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis):\/\/[^:\s]+:([^@\s]+)@([^/:?\s]+)/i;

const PLACEHOLDER_PASSWORDS = new Set([
  'password',
  'pass',
  'passwd',
  'secret',
  'changeme',
  'example',
  'your_password',
  'your-password',
  'placeholder',
  'postgres',
  'mysql',
  'redis',
  'admin',
  'root',
  'test',
  'dev',
  'xxx',
  '***',
]);

const CLIENT_PUBLIC_SECRET_KEY =
  /^(?:NEXT_PUBLIC|VITE|EXPO_PUBLIC|REACT_APP)_[A-Z0-9_]*(?:SECRET|PRIVATE|PASSWORD|PASSWD|SERVICE_ROLE|DATABASE_URL|ADMIN_KEY|MASTER_KEY)/;

const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
};

const SEVERITY_PENALTY: Record<Severity, number> = {
  critical: 20,
  high: 10,
  medium: 4,
  low: 1,
};

const CONFIG_FILENAMES = ['.envdoctorrc.json', 'env-doctor.config.json'];
const VALID_FAIL_THRESHOLDS = new Set<FailThreshold>([
  'critical',
  'high',
  'medium',
  'low',
  'none',
]);

function readFileIfExists(filePath: string): string | null {
  if (!existsSync(filePath)) {
    return null;
  }
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function isExposedSecretValue(value: string): boolean {
  if (REAL_SECRET_VALUE_PATTERN.test(value)) {
    return true;
  }
  const connMatch = CONNECTION_CREDENTIAL_PATTERN.exec(value);
  if (!connMatch) {
    return false;
  }
  const password = connMatch[1] ?? '';
  const host = (connMatch[2] ?? '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1' || host === 'db') {
    return false;
  }
  if (
    password.startsWith('<') ||
    password.startsWith('${') ||
    PLACEHOLDER_PASSWORDS.has(password.toLowerCase())
  ) {
    return false;
  }
  return password.length >= 6;
}

function computeGrade(score: number): AuditSummary['grade'] {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 55) return 'D';
  return 'F';
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === 'string');
}

function sanitizeConfigObject(raw: unknown): EnvDoctorConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const record = raw as Record<string, unknown>;
  const failOn =
    typeof record['failOn'] === 'string' &&
    VALID_FAIL_THRESHOLDS.has(record['failOn'] as FailThreshold)
      ? (record['failOn'] as FailThreshold)
      : undefined;

  return {
    ignorePaths: toStringArray(record['ignorePaths']),
    ignoreKeys: toStringArray(record['ignoreKeys']),
    ignoreRules: toStringArray(record['ignoreRules']),
    envFile:
      typeof record['envFile'] === 'string' ? record['envFile'] : undefined,
    exampleFile:
      typeof record['exampleFile'] === 'string'
        ? record['exampleFile']
        : undefined,
    failOn,
  };
}

/** Loads optional project config from `.envdoctorrc.json`, `env-doctor.config.json`, or `package.json`. */
export function loadAuditConfig(rootDir: string): EnvDoctorConfig {
  const resolvedRoot = resolve(rootDir);

  for (const filename of CONFIG_FILENAMES) {
    const raw = readFileIfExists(join(resolvedRoot, filename));
    if (raw === null) continue;
    try {
      return sanitizeConfigObject(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  const pkgRaw = readFileIfExists(join(resolvedRoot, 'package.json'));
  if (pkgRaw !== null) {
    try {
      const pkg = JSON.parse(pkgRaw) as Record<string, unknown>;
      const nested = pkg['envDoctor'] ?? pkg['node-env-doctor'];
      if (nested) {
        return sanitizeConfigObject(nested);
      }
    } catch {
      return {};
    }
  }

  return {};
}

export interface AuditProjectOptions {
  rootDir: string;
  ignorePaths?: readonly string[];
  ignoreKeys?: readonly string[];
  ignoreRules?: readonly string[];
  envFile?: string;
  exampleFile?: string;
  useConfigFile?: boolean;
}

function collectDuplicateFindings(
  fileName: string,
  duplicates: ReadonlyArray<{ key: string; firstLine: number; duplicateLine: number }>,
  ignoredKeys: Set<string>
): EnvAuditFinding[] {
  const findings: EnvAuditFinding[] = [];
  for (const dup of duplicates) {
    if (ignoredKeys.has(dup.key)) continue;
    findings.push({
      ruleId: 'ENV007',
      title: 'Duplicate Key in Env File',
      severity: 'medium',
      filePath: fileName,
      line: dup.duplicateLine,
      snippet: `${dup.key}=...`,
      message: `"${dup.key}" is defined multiple times in ${fileName} (first at line ${dup.firstLine}).`,
      recommendation: `Remove the duplicate "${dup.key}" assignment in ${fileName} to avoid silent overrides.`,
    });
  }
  return findings;
}

function buildSummary(params: {
  findings: readonly EnvAuditFinding[];
  codeKeysCount: number;
  exampleKeysCount: number;
  envKeysCount: number;
  filesScanned: number;
  startedAt: number;
}): AuditSummary {
  let critical = 0;
  let high = 0;
  let medium = 0;
  let low = 0;
  let fixable = 0;
  let penalty = 0;

  for (const f of params.findings) {
    if (f.severity === 'critical') critical++;
    if (f.severity === 'high') high++;
    if (f.severity === 'medium') medium++;
    if (f.severity === 'low') low++;
    if (f.autoFix) fixable++;
    penalty += SEVERITY_PENALTY[f.severity];
  }

  const score = Math.max(0, 100 - penalty);
  return {
    total: params.findings.length,
    critical,
    high,
    medium,
    low,
    fixable,
    score,
    grade: computeGrade(score),
    codeKeysCount: params.codeKeysCount,
    exampleKeysCount: params.exampleKeysCount,
    envKeysCount: params.envKeysCount,
    filesScanned: params.filesScanned,
    durationMs: Date.now() - params.startedAt,
  };
}

/** Audits `.env`, `.env.example`, `.gitignore`, and TS/JS env references for drift & leaks. */
export function auditEnvProject(options: AuditProjectOptions): EnvAuditReport {
  const startedAt = Date.now();
  const rootDir = resolve(options.rootDir);
  const config =
    options.useConfigFile === false ? {} : loadAuditConfig(rootDir);

  const ignorePaths = [
    ...(config.ignorePaths ?? []),
    ...(options.ignorePaths ?? []),
  ];
  const ignoredKeys = new Set([
    ...(config.ignoreKeys ?? []),
    ...(options.ignoreKeys ?? []),
  ]);
  const ignoredRules = new Set([
    ...(config.ignoreRules ?? []),
    ...(options.ignoreRules ?? []),
  ]);

  const exampleFileName =
    options.exampleFile ?? config.exampleFile ?? '.env.example';
  const configuredEnvFile = options.envFile ?? config.envFile;

  const { references, filesScanned } = scanCodeEnvReferences(
    rootDir,
    ignorePaths
  );

  const exampleRaw = readFileIfExists(join(rootDir, exampleFileName));
  let envFileName = configuredEnvFile ?? '.env';
  let envRaw = readFileIfExists(join(rootDir, envFileName));
  if (envRaw === null && !configuredEnvFile) {
    const localRaw = readFileIfExists(join(rootDir, '.env.local'));
    if (localRaw !== null) {
      envFileName = '.env.local';
      envRaw = localRaw;
    }
  }
  const gitignoreRaw = readFileIfExists(join(rootDir, '.gitignore'));

  const exampleDetails = exampleRaw ? parseDotEnvEntries(exampleRaw) : null;
  const envDetails = envRaw ? parseDotEnvEntries(envRaw) : null;
  const exampleMap = exampleDetails?.values ?? {};
  const envMap = envDetails?.values ?? {};

  const exampleLineByKey = new Map<string, number>();
  for (const entry of exampleDetails?.entries ?? []) {
    if (!exampleLineByKey.has(entry.key)) {
      exampleLineByKey.set(entry.key, entry.line);
    }
  }
  const envLineByKey = new Map<string, number>();
  for (const entry of envDetails?.entries ?? []) {
    if (!envLineByKey.has(entry.key)) {
      envLineByKey.set(entry.key, entry.line);
    }
  }

  const codeRefByKey = new Map<string, EnvCodeReference>();
  for (const ref of references) {
    if (!ignoredKeys.has(ref.key) && !codeRefByKey.has(ref.key)) {
      codeRefByKey.set(ref.key, ref);
    }
  }

  const findings: EnvAuditFinding[] = [];
  const envIgnoredInGit =
    gitignoreRaw !== null && ENV_IGNORE_PATTERN.test(gitignoreRaw);

  if (gitignoreRaw !== null && !envIgnoredInGit) {
    findings.push({
      ruleId: 'ENV005',
      title: '.gitignore Missing .env Exclusion Rules',
      severity: 'high',
      filePath: '.gitignore',
      line: 1,
      snippet: '.gitignore',
      message: '.gitignore does not ignore .env or .env*.local files.',
      recommendation: 'Add .env and .env*.local to .gitignore.',
      autoFix: {
        description: 'Add .env and .env*.local to .gitignore',
        apply: (raw) => {
          if (ENV_IGNORE_PATTERN.test(raw)) return raw;
          const sep = raw.endsWith('\n') || raw.length === 0 ? '' : '\n';
          return `${raw}${sep}\n# Environment variables\n.env\n.env*.local\n`;
        },
      },
    });
  }

  if (exampleDetails !== null) {
    for (const [key, ref] of codeRefByKey) {
      if (!(key in exampleMap)) {
        findings.push({
          ruleId: 'ENV001',
          title: 'Environment Variable Missing from .env.example',
          severity: 'high',
          filePath: ref.filePath,
          line: ref.line,
          snippet: ref.snippet,
          message: `"${key}" is used in code but missing from ${exampleFileName}.`,
          recommendation: `Document ${key}= in ${exampleFileName} (or run \`node-env-doctor sync\`).`,
        });
      }
    }

    for (const key of Object.keys(exampleMap)) {
      if (!ignoredKeys.has(key) && !codeRefByKey.has(key)) {
        findings.push({
          ruleId: 'ENV003',
          title: 'Unused Variable in .env.example',
          severity: 'low',
          filePath: exampleFileName,
          line: exampleLineByKey.get(key) ?? 1,
          snippet: `${key}=...`,
          message: `"${key}" is declared in ${exampleFileName} but never referenced in source code.`,
          recommendation: `Remove unused variables from ${exampleFileName} to keep onboarding clean.`,
        });
      }
    }

    for (const [key, value] of Object.entries(exampleMap)) {
      if (!ignoredKeys.has(key) && isExposedSecretValue(value)) {
        findings.push({
          ruleId: 'ENV004',
          title: 'Real Secret Detected Inside .env.example',
          severity: 'critical',
          filePath: exampleFileName,
          line: exampleLineByKey.get(key) ?? 1,
          snippet: `${key}=***`,
          message: `${exampleFileName} contains a live credential pattern under "${key}".`,
          recommendation: `Replace real secrets in ${exampleFileName} with empty values or dummy placeholders and rotate the exposed key.`,
        });
      }
    }

    findings.push(
      ...collectDuplicateFindings(
        exampleFileName,
        exampleDetails.duplicates,
        ignoredKeys
      )
    );
  }

  if (envDetails !== null && exampleDetails !== null) {
    for (const key of Object.keys(exampleMap)) {
      if (!ignoredKeys.has(key) && !(key in envMap)) {
        findings.push({
          ruleId: 'ENV002',
          title: 'Variable Missing from Local .env',
          severity: 'medium',
          filePath: envFileName,
          line: 1,
          snippet: `${key} (missing)`,
          message: `"${key}" is listed in ${exampleFileName} but missing from your local ${envFileName}.`,
          recommendation: `Add ${key}=... to your local ${envFileName} file.`,
        });
      }
    }
  }

  const allEnvKeys = new Set([
    ...codeRefByKey.keys(),
    ...Object.keys(exampleMap),
    ...Object.keys(envMap),
  ]);
  for (const key of allEnvKeys) {
    if (!ignoredKeys.has(key) && CLIENT_PUBLIC_SECRET_KEY.test(key)) {
      const ref = codeRefByKey.get(key);
      const fallbackLine =
        exampleLineByKey.get(key) ?? envLineByKey.get(key) ?? 1;
      const fallbackFile =
        key in exampleMap ? exampleFileName : envFileName;
      findings.push({
        ruleId: 'ENV006',
        title: 'Secret-Named Variable Uses Public Client Prefix',
        severity: 'medium',
        filePath: ref?.filePath ?? fallbackFile,
        line: ref?.line ?? fallbackLine,
        snippet: ref?.snippet ?? `${key}=...`,
        message: `"${key}" uses a public client prefix (NEXT_PUBLIC_/VITE_/EXPO_PUBLIC_/REACT_APP_) with a secret name.`,
        recommendation:
          'Remove the public client prefix so the value is never bundled into browser/mobile JavaScript.',
      });
    }
  }

  if (envDetails !== null) {
    findings.push(
      ...collectDuplicateFindings(envFileName, envDetails.duplicates, ignoredKeys)
    );

    for (const entry of envDetails.entries) {
      if (ignoredKeys.has(entry.key)) continue;
      if (
        entry.value.trim() === '' &&
        (codeRefByKey.has(entry.key) || entry.key in exampleMap)
      ) {
        findings.push({
          ruleId: 'ENV008',
          title: 'Empty Value in Local .env',
          severity: 'medium',
          filePath: envFileName,
          line: entry.line,
          snippet: `${entry.key}=`,
          message: `"${entry.key}" is empty in ${envFileName}, so runtime validators treat it as unset.`,
          recommendation: `Set a value for ${entry.key} in ${envFileName} or remove it if optional.`,
        });
      }
    }

    if (!envIgnoredInGit) {
      for (const [key, value] of Object.entries(envMap)) {
        if (!ignoredKeys.has(key) && REAL_SECRET_VALUE_PATTERN.test(value)) {
          findings.push({
            ruleId: 'ENV004',
            title: 'Secret Present in Unignored .env File',
            severity: 'critical',
            filePath: envFileName,
            line: envLineByKey.get(key) ?? 1,
            snippet: `${key}=***`,
            message: `${envFileName} contains a sensitive credential ("${key}") while .gitignore does not ignore .env.`,
            recommendation:
              'Run `node-env-doctor --fix` immediately to add .env to .gitignore.',
          });
        }
      }
    }
  }

  const filteredFindings = findings
    .filter((f) => !ignoredRules.has(f.ruleId))
    .sort((a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]);

  return {
    findings: filteredFindings,
    codeReferences: references,
    exampleKeys: Object.keys(exampleMap),
    envKeys: Object.keys(envMap),
    summary: buildSummary({
      findings: filteredFindings,
      codeKeysCount: codeRefByKey.size,
      exampleKeysCount: Object.keys(exampleMap).length,
      envKeysCount: Object.keys(envMap).length,
      filesScanned,
      startedAt,
    }),
  };
}

export interface SyncEnvExampleOptions {
  rootDir: string;
  dryRun?: boolean;
  exampleFile?: string;
  ignorePaths?: readonly string[];
  ignoreKeys?: readonly string[];
}

/** Generates or updates `.env.example` from all `process.env` / `import.meta.env` / `defineEnv` keys used in code. */
export function syncEnvExample(options: SyncEnvExampleOptions): EnvSyncResult {
  const rootDir = resolve(options.rootDir);
  const config = loadAuditConfig(rootDir);
  const exampleFileName =
    options.exampleFile ?? config.exampleFile ?? '.env.example';
  const ignorePaths = [
    ...(config.ignorePaths ?? []),
    ...(options.ignorePaths ?? []),
  ];
  const ignoredKeys = new Set([
    ...(config.ignoreKeys ?? []),
    ...(options.ignoreKeys ?? []),
  ]);

  const targetPath = join(rootDir, exampleFileName);
  const existingContent = readFileIfExists(targetPath) ?? '';
  const existingMap = parseDotEnv(existingContent);

  const { references } = scanCodeEnvReferences(rootDir, ignorePaths);
  const firstRefByKey = new Map<string, EnvCodeReference>();
  for (const ref of references) {
    if (!ignoredKeys.has(ref.key) && !firstRefByKey.has(ref.key)) {
      firstRefByKey.set(ref.key, ref);
    }
  }

  const addedKeys: string[] = [];
  const additions: string[] = [];

  for (const [key, ref] of firstRefByKey) {
    if (key in existingMap) {
      continue;
    }
    addedKeys.push(key);
    additions.push(`# Used in ${ref.filePath}:${ref.line}\n${key}=`);
  }

  const sep =
    existingContent.length > 0 && !existingContent.endsWith('\n') ? '\n' : '';
  const nextContent =
    additions.length > 0
      ? `${existingContent}${sep}${existingContent.length > 0 ? '\n' : ''}${additions.join('\n')}\n`
      : existingContent;

  const wroteFile = !options.dryRun && addedKeys.length > 0;
  if (wroteFile) {
    writeFileSync(targetPath, nextContent, 'utf8');
  }

  return {
    filePath: exampleFileName,
    addedKeys,
    content: nextContent,
    wroteFile,
  };
}

export interface DiffEnvFilesOptions {
  leftPath: string;
  rightPath: string;
  rootDir?: string;
  ignoreKeys?: readonly string[];
  showValues?: boolean;
}

function formatDiffDisplayValue(value: string, showValues: boolean): string {
  if (value.length === 0) {
    return '<empty>';
  }
  return showValues ? value : maskSecretValue(value);
}

/** Compares two `.env` files and returns missing, extra, and changed keys (masked by default). */
export function diffEnvFiles(options: DiffEnvFilesOptions): EnvDiffReport {
  const baseDir = resolve(options.rootDir ?? process.cwd());
  const leftFull = resolve(baseDir, options.leftPath);
  const rightFull = resolve(baseDir, options.rightPath);

  const leftRaw = readFileIfExists(leftFull);
  if (leftRaw === null) {
    throw new Error(`Env file not found: ${options.leftPath}`);
  }
  const rightRaw = readFileIfExists(rightFull);
  if (rightRaw === null) {
    throw new Error(`Env file not found: ${options.rightPath}`);
  }

  const ignoredKeys = new Set(options.ignoreKeys ?? []);
  const showValues = options.showValues ?? false;

  const leftMap = parseDotEnv(leftRaw);
  const rightMap = parseDotEnv(rightRaw);

  const allKeys = Array.from(
    new Set([...Object.keys(leftMap), ...Object.keys(rightMap)])
  )
    .filter((key) => !ignoredKeys.has(key))
    .sort();

  const onlyInLeft: string[] = [];
  const onlyInRight: string[] = [];
  const different: EnvDiffChange[] = [];
  let sameCount = 0;

  for (const key of allKeys) {
    const inLeft = key in leftMap;
    const inRight = key in rightMap;

    if (inLeft && !inRight) {
      onlyInLeft.push(key);
    } else if (!inLeft && inRight) {
      onlyInRight.push(key);
    } else {
      const leftVal = leftMap[key] ?? '';
      const rightVal = rightMap[key] ?? '';
      if (leftVal !== rightVal) {
        different.push({
          key,
          leftValue: formatDiffDisplayValue(leftVal, showValues),
          rightValue: formatDiffDisplayValue(rightVal, showValues),
        });
      } else {
        sameCount++;
      }
    }
  }

  return {
    leftFile: relative(baseDir, leftFull) || options.leftPath,
    rightFile: relative(baseDir, rightFull) || options.rightPath,
    onlyInLeft,
    onlyInRight,
    different,
    sameCount,
    hasDrift:
      onlyInLeft.length > 0 ||
      onlyInRight.length > 0 ||
      different.length > 0,
  };
}

/** Applies deterministic auto-fixes (e.g. `.gitignore` `.env` rules). */
export function applyEnvFixes(options: {
  rootDir: string;
  findings: readonly EnvAuditFinding[];
  dryRun?: boolean;
}): { fixedFiles: string[]; appliedCount: number } {
  const fixedFiles: string[] = [];
  let appliedCount = 0;

  for (const finding of options.findings) {
    if (!finding.autoFix) {
      continue;
    }
    const fullPath = resolve(options.rootDir, finding.filePath);
    const original = readFileIfExists(fullPath) ?? '';
    const updated = finding.autoFix.apply(original);
    if (updated !== original) {
      if (!options.dryRun) {
        writeFileSync(fullPath, updated, 'utf8');
      }
      if (!fixedFiles.includes(finding.filePath)) {
        fixedFiles.push(finding.filePath);
      }
      appliedCount++;
    }
  }

  return { fixedFiles, appliedCount };
}

/** Checks whether findings exceed the configured CLI fail threshold. */
export function exceedsFailThreshold(
  findings: readonly EnvAuditFinding[],
  threshold: FailThreshold
): boolean {
  if (threshold === 'none') {
    return false;
  }
  const minWeight = SEVERITY_ORDER[threshold];
  return findings.some((f) => SEVERITY_ORDER[f.severity] >= minWeight);
}
