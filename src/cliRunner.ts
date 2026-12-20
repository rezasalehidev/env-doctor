import { resolve } from 'node:path';
import {
  applyEnvFixes,
  auditEnvProject,
  diffEnvFiles,
  exceedsFailThreshold,
  loadAuditConfig,
  syncEnvExample,
} from './auditor.js';
import {
  formatAuditGithub,
  formatAuditJson,
  formatAuditPretty,
  formatDiffJson,
  formatDiffPretty,
} from './formatters.js';
import type { FailThreshold, OutputFormat } from './types.js';
import { VERSION } from './version.js';

export interface ParsedCliArgs {
  command: 'audit' | 'sync' | 'diff';
  positional: string[];
  format: OutputFormat;
  failOn?: FailThreshold;
  fix: boolean;
  dryRun: boolean;
  showValues: boolean;
  failOnDiff: boolean;
  help: boolean;
  version: boolean;
  noColor: boolean;
  ignoreKeys: string[];
  ignorePaths: string[];
  ignoreRules: string[];
  envFile?: string;
  exampleFile?: string;
}

export interface CliRunOptions {
  cwd?: string;
  isTTY?: boolean;
  stdout?: (message: string) => void;
  stderr?: (message: string) => void;
}

export const HELP_TEXT = `
node-env-doctor v${VERSION} — Runtime env validator + .env drift & secret auditor

Usage:
  node-env-doctor [dir] [options]
  node-env-doctor sync [dir] [--dry-run] [options]
  node-env-doctor diff [left] [right] [options]
  envdoc [dir] [options]

Options:
  --format <pretty|json|github>  Output format (default: pretty)
  --fail-on <critical|high|medium|low|none>
                                 Exit code 1 threshold (default: high)
  --ignore-key <key>             Ignore env key(s) (repeatable or comma-separated)
  --ignore-path <path>           Ignore path(s) (repeatable or comma-separated)
  --ignore-rule <ruleId>         Ignore rule ID(s) e.g. ENV003
  --env-file <path>              Custom .env file path (default: .env)
  --example-file <path>          Custom .env.example path (default: .env.example)
  --fix                          Apply safe automatic fixes (.gitignore)
  --dry-run                      Preview changes without writing files
  --show-values                  Show unmasked values in \`diff\` output
  --fail-on-diff                 Exit code 1 when \`diff\` finds drift
  --no-color                     Disable ANSI colors
  -v, --version                  Show version
  -h, --help                     Show help
`.trim();

function appendListFlag(target: string[], rawValue: string | undefined): void {
  if (!rawValue) return;
  for (const part of rawValue.split(',')) {
    const trimmed = part.trim();
    if (trimmed) {
      target.push(trimmed);
    }
  }
}

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const result: ParsedCliArgs = {
    command: 'audit',
    positional: [],
    format: 'pretty',
    fix: false,
    dryRun: false,
    showValues: false,
    failOnDiff: false,
    help: false,
    version: false,
    noColor: false,
    ignoreKeys: [],
    ignorePaths: [],
    ignoreRules: [],
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if ((arg === 'sync' || arg === 'diff') && i === 0) {
      result.command = arg;
    } else if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '-v' || arg === '--version') {
      result.version = true;
    } else if (arg === '--fix') {
      result.fix = true;
    } else if (arg === '--dry-run') {
      result.dryRun = true;
    } else if (arg === '--show-values') {
      result.showValues = true;
    } else if (arg === '--fail-on-diff') {
      result.failOnDiff = true;
    } else if (arg === '--no-color') {
      result.noColor = true;
    } else if (arg === '--format') {
      const next = argv[++i] as OutputFormat | undefined;
      if (next === 'pretty' || next === 'json' || next === 'github') {
        result.format = next;
      }
    } else if (arg === '--fail-on') {
      const next = argv[++i] as FailThreshold | undefined;
      if (next) {
        result.failOn = next;
      }
    } else if (arg === '--ignore-key') {
      appendListFlag(result.ignoreKeys, argv[++i]);
    } else if (arg === '--ignore-path') {
      appendListFlag(result.ignorePaths, argv[++i]);
    } else if (arg === '--ignore-rule') {
      appendListFlag(result.ignoreRules, argv[++i]);
    } else if (arg === '--env-file') {
      result.envFile = argv[++i];
    } else if (arg === '--example-file') {
      result.exampleFile = argv[++i];
    } else if (!arg.startsWith('-')) {
      result.positional.push(arg);
    }
  }

  return result;
}

function runSyncCommand(
  args: ParsedCliArgs,
  cwd: string,
  stdout: (msg: string) => void
): number {
  const rootDir = resolve(cwd, args.positional[0] ?? '.');
  const syncResult = syncEnvExample({
    rootDir,
    dryRun: args.dryRun,
    exampleFile: args.exampleFile,
    ignoreKeys: args.ignoreKeys,
    ignorePaths: args.ignorePaths,
  });

  if (syncResult.addedKeys.length === 0) {
    stdout(
      `\n${syncResult.filePath} is already up to date with code references.\n`
    );
    return 0;
  }

  const verb = args.dryRun ? '[Dry Run] Would add' : 'Added';
  stdout(
    `\n${verb} ${syncResult.addedKeys.length} key(s) to ${syncResult.filePath}: ${syncResult.addedKeys.join(', ')}\n`
  );
  return 0;
}

function runDiffCommand(
  args: ParsedCliArgs,
  cwd: string,
  useColor: boolean,
  io: { stdout: (msg: string) => void; stderr: (msg: string) => void }
): number {
  const leftPath =
    args.positional.length >= 2
      ? args.positional[0]!
      : (args.exampleFile ?? '.env.example');
  const rightPath =
    args.positional.length >= 2
      ? args.positional[1]!
      : (args.positional[0] ?? args.envFile ?? '.env');

  try {
    const diffReport = diffEnvFiles({
      leftPath,
      rightPath,
      rootDir: cwd,
      ignoreKeys: args.ignoreKeys,
      showValues: args.showValues,
    });

    if (args.format === 'json') {
      io.stdout(formatDiffJson(diffReport));
    } else {
      io.stdout(formatDiffPretty(diffReport, useColor));
    }

    return args.failOnDiff && diffReport.hasDrift ? 1 : 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`Error: ${message}`);
    return 1;
  }
}

function runAuditCommand(
  args: ParsedCliArgs,
  cwd: string,
  useColor: boolean,
  stdout: (msg: string) => void
): number {
  const rootDir = resolve(cwd, args.positional[0] ?? '.');
  const config = loadAuditConfig(rootDir);
  const failOn = args.failOn ?? config.failOn ?? 'high';

  let report = auditEnvProject({
    rootDir,
    ignoreKeys: args.ignoreKeys,
    ignorePaths: args.ignorePaths,
    ignoreRules: args.ignoreRules,
    envFile: args.envFile,
    exampleFile: args.exampleFile,
  });

  if (args.fix || args.dryRun) {
    const fixResult = applyEnvFixes({
      rootDir,
      findings: report.findings,
      dryRun: args.dryRun,
    });
    if (args.format === 'pretty') {
      const prefix = args.dryRun ? '[Dry Run] Would apply' : 'Applied';
      stdout(
        `\n${prefix} ${fixResult.appliedCount} fix(es) across ${fixResult.fixedFiles.length} file(s).`
      );
    }
    if (args.fix && fixResult.appliedCount > 0) {
      report = auditEnvProject({
        rootDir,
        ignoreKeys: args.ignoreKeys,
        ignorePaths: args.ignorePaths,
        ignoreRules: args.ignoreRules,
        envFile: args.envFile,
        exampleFile: args.exampleFile,
      });
    }
  }

  if (args.format === 'json') {
    stdout(formatAuditJson(report));
  } else if (args.format === 'github') {
    const output = formatAuditGithub(report);
    if (output) {
      stdout(output);
    }
  } else {
    stdout(formatAuditPretty(report, useColor));
  }

  return exceedsFailThreshold(report.findings, failOn) ? 1 : 0;
}

/** Executes the CLI with explicit arguments and I/O hooks, returning the exit code. */
export function executeCli(
  argv: readonly string[],
  options: CliRunOptions = {}
): number {
  const stdout = options.stdout ?? ((msg) => console.log(msg));
  const stderr = options.stderr ?? ((msg) => console.error(msg));
  const cwd = options.cwd ?? process.cwd();
  const isTTY = options.isTTY ?? Boolean(process.stdout.isTTY);

  const args = parseCliArgs(argv);
  if (args.version) {
    stdout(`node-env-doctor v${VERSION}`);
    return 0;
  }
  if (args.help) {
    stdout(HELP_TEXT);
    return 0;
  }

  const useColor = !args.noColor && isTTY;

  if (args.command === 'sync') {
    return runSyncCommand(args, cwd, stdout);
  }
  if (args.command === 'diff') {
    return runDiffCommand(args, cwd, useColor, { stdout, stderr });
  }
  return runAuditCommand(args, cwd, useColor, stdout);
}
