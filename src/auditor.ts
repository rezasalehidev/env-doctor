import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { scanCodeEnvReferences } from './astScanner.js';
import { parseDotEnv } from './dotenv.js';
import type {
  AuditSummary,
  EnvAuditFinding,
  EnvAuditReport,
  EnvCodeReference,
  EnvSyncResult,
  FailThreshold,
  Severity,
} from './types.js';

const ENV_IGNORE_PATTERN = /^\s*\.env(\*|\.\*)?(\s|$)/m;

const REAL_SECRET_VALUE_PATTERN =
  /(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|AKIA[0-9A-Z]{16}|sk_live_[0-9a-zA-Z]{16,}|ghp_[0-9a-zA-Z]{30,}|sk-(?:proj-)?[0-9a-zA-Z_-]{24,}|AIza[0-9A-Za-z_-]{35})/;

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

function computeGrade(score: number): AuditSummary['grade'] {
  if (score >= 90) return 'A';
  if (score >= 80) return 'B';
  if (score >= 70) return 'C';
  if (score >= 55) return 'D';
  return 'F';
}

export interface AuditProjectOptions {
  rootDir: string;
  ignorePaths?: readonly string[];
  ignoreKeys?: readonly string[];
}

/** Audits `.env`, `.env.example`, `.gitignore`, and TS/JS `process.env` usage for drift & leaks. */
export function auditEnvProject(options: AuditProjectOptions): EnvAuditReport {
  const startedAt = Date.now();
  const rootDir = resolve(options.rootDir);
  const ignoredKeys = new Set(options.ignoreKeys ?? []);

  const { references, filesScanned } = scanCodeEnvReferences(
    rootDir,
    options.ignorePaths
  );

  const exampleRaw = readFileIfExists(join(rootDir, '.env.example'));
  const envRaw =
    readFileIfExists(join(rootDir, '.env')) ??
    readFileIfExists(join(rootDir, '.env.local'));
  const gitignoreRaw = readFileIfExists(join(rootDir, '.gitignore'));

  const exampleMap = exampleRaw ? parseDotEnv(exampleRaw) : {};
  const envMap = envRaw ? parseDotEnv(envRaw) : {};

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

  // ENV001: Referenced in code, missing from .env.example (when .env.example exists).
  if (exampleRaw !== null) {
    for (const [key, ref] of codeRefByKey) {
      if (!(key in exampleMap)) {
        findings.push({
          ruleId: 'ENV001',
          title: 'Environment Variable Missing from .env.example',
          severity: 'high',
          filePath: ref.filePath,
          line: ref.line,
          snippet: ref.snippet,
          message: `"${key}" is used in code but missing from .env.example.`,
          recommendation: `Document ${key}= in .env.example (or run \`node-env-doctor sync\`).`,
        });
      }
    }

    // ENV003: Declared in .env.example, never referenced in code.
    for (const key of Object.keys(exampleMap)) {
      if (!ignoredKeys.has(key) && !codeRefByKey.has(key)) {
        findings.push({
          ruleId: 'ENV003',
          title: 'Unused Variable in .env.example',
          severity: 'low',
          filePath: '.env.example',
          line: 1,
          snippet: `${key}=...`,
          message: `"${key}" is declared in .env.example but never referenced in source code.`,
          recommendation:
            'Remove unused variables from .env.example to keep onboarding clean.',
        });
      }
    }

    // ENV004: Real secret placed inside tracked .env.example.
    for (const [key, value] of Object.entries(exampleMap)) {
      if (REAL_SECRET_VALUE_PATTERN.test(value)) {
        findings.push({
          ruleId: 'ENV004',
          title: 'Real Secret Detected Inside .env.example',
          severity: 'critical',
          filePath: '.env.example',
          line: 1,
          snippet: `${key}=***`,
          message: `.env.example contains a live credential pattern under "${key}".`,
          recommendation:
            'Replace real secrets in .env.example with empty values or dummy placeholders and rotate the exposed key.',
        });
      }
    }
  }

  // ENV002: Missing from active .env when both .env and .env.example exist.
  if (envRaw !== null && exampleRaw !== null) {
    for (const key of Object.keys(exampleMap)) {
      if (!ignoredKeys.has(key) && !(key in envMap)) {
        findings.push({
          ruleId: 'ENV002',
          title: 'Variable Missing from Local .env',
          severity: 'medium',
          filePath: '.env',
          line: 1,
          snippet: `${key} (missing)`,
          message: `"${key}" is listed in .env.example but missing from your local .env.`,
          recommendation: `Add ${key}=... to your local .env file.`,
        });
      }
    }
  }

  // ENV004 (unignored .env with real secrets) & ENV006 (public client-prefixed secret key).
  const allEnvKeys = new Set([
    ...codeRefByKey.keys(),
    ...Object.keys(exampleMap),
    ...Object.keys(envMap),
  ]);
  for (const key of allEnvKeys) {
    if (CLIENT_PUBLIC_SECRET_KEY.test(key)) {
      const ref = codeRefByKey.get(key);
      findings.push({
        ruleId: 'ENV006',
        title: 'Secret-Named Variable Uses Public Client Prefix',
        severity: 'medium',
        filePath: ref?.filePath ?? '.env',
        line: ref?.line ?? 1,
        snippet: ref?.snippet ?? `${key}=...`,
        message: `"${key}" uses a public client prefix (NEXT_PUBLIC_/VITE_/EXPO_PUBLIC_/REACT_APP_) with a secret name.`,
        recommendation:
          'Remove the public client prefix so the value is never bundled into browser/mobile JavaScript.',
      });
    }
  }

  if (envRaw !== null && !envIgnoredInGit) {
    for (const [key, value] of Object.entries(envMap)) {
      if (REAL_SECRET_VALUE_PATTERN.test(value)) {
        findings.push({
          ruleId: 'ENV004',
          title: 'Secret Present in Unignored .env File',
          severity: 'critical',
          filePath: '.env',
          line: 1,
          snippet: `${key}=***`,
          message: `.env contains a sensitive credential ("${key}") while .gitignore does not ignore .env.`,
          recommendation:
            'Run `node-env-doctor --fix` immediately to add .env to .gitignore.',
        });
      }
    }
  }

  findings.sort(
    (a, b) => SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity]
  );

  let critical = 0;
  let high = 0;
  let medium = 0;
  let low = 0;
  let fixable = 0;
  let penalty = 0;

  for (const f of findings) {
    if (f.severity === 'critical') critical++;
    if (f.severity === 'high') high++;
    if (f.severity === 'medium') medium++;
    if (f.severity === 'low') low++;
    if (f.autoFix) fixable++;
    penalty += SEVERITY_PENALTY[f.severity];
  }

  const score = Math.max(0, 100 - penalty);
  return {
    findings,
    codeReferences: references,
    exampleKeys: Object.keys(exampleMap),
    envKeys: Object.keys(envMap),
    summary: {
      total: findings.length,
      critical,
      high,
      medium,
      low,
      fixable,
      score,
      grade: computeGrade(score),
      codeKeysCount: codeRefByKey.size,
      exampleKeysCount: Object.keys(exampleMap).length,
      envKeysCount: Object.keys(envMap).length,
      filesScanned,
      durationMs: Date.now() - startedAt,
    },
  };
}

/** Generates or updates `.env.example` from all `process.env` / `import.meta.env` keys used in code. */
export function syncEnvExample(options: {
  rootDir: string;
  dryRun?: boolean;
}): EnvSyncResult {
  const rootDir = resolve(options.rootDir);
  const targetPath = join(rootDir, '.env.example');
  const existingContent = readFileIfExists(targetPath) ?? '';
  const existingMap = parseDotEnv(existingContent);

  const { references } = scanCodeEnvReferences(rootDir);
  const firstRefByKey = new Map<string, EnvCodeReference>();
  for (const ref of references) {
    if (!firstRefByKey.has(ref.key)) {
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
    filePath: '.env.example',
    addedKeys,
    content: nextContent,
    wroteFile,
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
