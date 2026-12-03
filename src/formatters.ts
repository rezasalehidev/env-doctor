import type { EnvAuditReport, Severity } from './types.js';

const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  brightRed: '\x1b[91m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  green: '\x1b[32m',
  gray: '\x1b[90m',
};

function colorize(text: string, code: string, useColor: boolean): string {
  return useColor ? `${code}${text}${ANSI.reset}` : text;
}

function severityColor(severity: Severity): string {
  switch (severity) {
    case 'critical':
      return ANSI.brightRed;
    case 'high':
      return ANSI.red;
    case 'medium':
      return ANSI.yellow;
    case 'low':
      return ANSI.cyan;
  }
}

/** Formats an `EnvAuditReport` as colored human-readable terminal output. */
export function formatAuditPretty(
  report: EnvAuditReport,
  useColor: boolean = true
): string {
  const { findings, summary } = report;
  const header = colorize('node-env-doctor', ANSI.bold, useColor);

  const lines: string[] = [
    '',
    `${header}  ${colorize(`(${summary.codeKeysCount} code keys | ${summary.exampleKeysCount} .env.example | ${summary.envKeysCount} .env)`, ANSI.gray, useColor)}`,
    colorize('─'.repeat(64), ANSI.gray, useColor),
    `Scanned ${summary.filesScanned} source files in ${summary.durationMs}ms`,
    `Env Health Score: ${colorize(`${summary.score}/100 (Grade ${summary.grade})`, summary.score >= 80 ? ANSI.green : ANSI.yellow, useColor)}`,
    `Findings: ${summary.total} total (${summary.critical} critical, ${summary.high} high, ${summary.medium} medium, ${summary.low} low)`,
  ];

  if (findings.length === 0) {
    lines.push(
      '',
      colorize('  ✓ Environment files and code references are healthy and in sync.', ANSI.green, useColor),
      ''
    );
    return lines.join('\n');
  }

  lines.push('');
  findings.forEach((f, idx) => {
    const badge = colorize(
      `[${f.severity.toUpperCase()}]`,
      severityColor(f.severity),
      useColor
    );
    const fixTag = f.autoFix
      ? colorize(' (auto-fixable)', ANSI.green, useColor)
      : '';
    lines.push(
      `  ${idx + 1}. ${badge} ${colorize(f.ruleId, ANSI.bold, useColor)} ${f.title}${fixTag}`,
      `     ${colorize('Location:', ANSI.dim, useColor)} ${colorize(`${f.filePath}:${f.line}`, ANSI.cyan, useColor)}`,
      `     ${colorize('Issue:   ', ANSI.dim, useColor)} ${f.message}`,
      `     ${colorize('Fix:     ', ANSI.dim, useColor)} ${f.recommendation}`,
      ''
    );
  });

  return lines.join('\n');
}

/** Formats an `EnvAuditReport` as JSON. */
export function formatAuditJson(report: EnvAuditReport): string {
  const serializable = {
    summary: report.summary,
    exampleKeys: report.exampleKeys,
    envKeys: report.envKeys,
    findings: report.findings.map(({ autoFix, ...rest }) => ({
      ...rest,
      fixable: Boolean(autoFix),
    })),
  };
  return JSON.stringify(serializable, null, 2);
}
