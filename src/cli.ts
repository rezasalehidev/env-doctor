import { resolve } from 'node:path';
import {
  applyEnvFixes,
  auditEnvProject,
  exceedsFailThreshold,
  syncEnvExample,
} from './auditor.js';
import { formatAuditJson, formatAuditPretty } from './formatters.js';
import type { FailThreshold, OutputFormat } from './types.js';

interface ParsedCliArgs {
  command: 'audit' | 'sync';
  targetDir: string;
  format: OutputFormat;
  failOn: FailThreshold;
  fix: boolean;
  dryRun: boolean;
  help: boolean;
  noColor: boolean;
}

const HELP_TEXT = `
node-env-doctor — Runtime env validator + .env drift & secret auditor

Usage:
  node-env-doctor [dir] [options]
  node-env-doctor sync [dir] [--dry-run]
  envdoc [dir] [options]

Options:
  --format <pretty|json>         Output format (default: pretty)
  --fail-on <critical|high|medium|low|none>
                                 Exit code 1 threshold (default: high)
  --fix                          Apply safe automatic fixes (.gitignore)
  --dry-run                      Preview changes without writing files
  --no-color                     Disable ANSI colors
  -h, --help                     Show help
`.trim();

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  const result: ParsedCliArgs = {
    command: 'audit',
    targetDir: '.',
    format: 'pretty',
    failOn: 'high',
    fix: false,
    dryRun: false,
    help: false,
    noColor: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg) continue;

    if (arg === 'sync' && i === 0) {
      result.command = 'sync';
    } else if (arg === '-h' || arg === '--help') {
      result.help = true;
    } else if (arg === '--fix') {
      result.fix = true;
    } else if (arg === '--dry-run') {
      result.dryRun = true;
    } else if (arg === '--no-color') {
      result.noColor = true;
    } else if (arg === '--format') {
      const next = argv[++i] as OutputFormat | undefined;
      if (next === 'pretty' || next === 'json') {
        result.format = next;
      }
    } else if (arg === '--fail-on') {
      const next = argv[++i] as FailThreshold | undefined;
      if (next) {
        result.failOn = next;
      }
    } else if (!arg.startsWith('-')) {
      result.targetDir = arg;
    }
  }

  return result;
}

function runCli(): void {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP_TEXT);
    return;
  }

  const rootDir = resolve(process.cwd(), args.targetDir);

  if (args.command === 'sync') {
    const syncResult = syncEnvExample({ rootDir, dryRun: args.dryRun });
    if (syncResult.addedKeys.length === 0) {
      console.log('\n.env.example is already up to date with code references.\n');
      return;
    }
    const verb = args.dryRun ? '[Dry Run] Would add' : 'Added';
    console.log(
      `\n${verb} ${syncResult.addedKeys.length} key(s) to ${syncResult.filePath}: ${syncResult.addedKeys.join(', ')}\n`
    );
    return;
  }

  let report = auditEnvProject({ rootDir });

  if (args.fix || args.dryRun) {
    const fixResult = applyEnvFixes({
      rootDir,
      findings: report.findings,
      dryRun: args.dryRun,
    });
    if (args.format === 'pretty') {
      const prefix = args.dryRun ? '[Dry Run] Would apply' : 'Applied';
      console.log(
        `\n${prefix} ${fixResult.appliedCount} fix(es) across ${fixResult.fixedFiles.length} file(s).`
      );
    }
    if (args.fix && fixResult.appliedCount > 0) {
      report = auditEnvProject({ rootDir });
    }
  }

  const useColor = !args.noColor && Boolean(process.stdout.isTTY);
  if (args.format === 'json') {
    console.log(formatAuditJson(report));
  } else {
    console.log(formatAuditPretty(report, useColor));
  }

  if (exceedsFailThreshold(report.findings, args.failOn)) {
    process.exitCode = 1;
  }
}

runCli();
