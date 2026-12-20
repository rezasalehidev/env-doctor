import type { EnvAuditReport, EnvDiffReport, Severity } from './types.js';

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

function githubAnnotationLevel(severity: Severity): string {
  switch (severity) {
    case 'critical':
    case 'high':
      return 'error';
    case 'medium':
      return 'warning';
    case 'low':
      return 'notice';
  }
}

function escapeGithubData(value: string): string {
  return value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function escapeGithubProperty(value: string): string {
  return escapeGithubData(value).replace(/:/g, '%3A').replace(/,/g, '%2C');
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
      colorize(
        '  ✓ Environment files and code references are healthy and in sync.',
        ANSI.green,
        useColor
      ),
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

/** Formats an `EnvAuditReport` as GitHub Actions workflow annotations. */
export function formatAuditGithub(report: EnvAuditReport): string {
  if (report.findings.length === 0) {
    return '';
  }

  return report.findings
    .map((f) => {
      const level = githubAnnotationLevel(f.severity);
      const file = escapeGithubProperty(f.filePath);
      const title = escapeGithubProperty(`${f.ruleId} ${f.title}`);
      const body = escapeGithubData(`${f.message} Fix: ${f.recommendation}`);
      return `::${level} file=${file},line=${f.line},title=${title}::${body}`;
    })
    .join('\n');
}

/** Formats an `EnvDiffReport` as colored human-readable terminal output. */
export function formatDiffPretty(
  report: EnvDiffReport,
  useColor: boolean = true
): string {
  const lines: string[] = [
    '',
    `${colorize('node-env-doctor diff', ANSI.bold, useColor)}  ${colorize(`${report.leftFile} ↔ ${report.rightFile}`, ANSI.gray, useColor)}`,
    colorize('─'.repeat(64), ANSI.gray, useColor),
    `Matching keys: ${report.sameCount} | Only in ${report.leftFile}: ${report.onlyInLeft.length} | Only in ${report.rightFile}: ${report.onlyInRight.length} | Changed: ${report.different.length}`,
  ];

  if (!report.hasDrift) {
    lines.push(
      '',
      colorize('  ✓ Env files have identical keys and values.', ANSI.green, useColor),
      ''
    );
    return lines.join('\n');
  }

  if (report.onlyInLeft.length > 0) {
    lines.push('', colorize(`  Missing in ${report.rightFile}:`, ANSI.red, useColor));
    for (const key of report.onlyInLeft) {
      lines.push(`    - ${key}`);
    }
  }

  if (report.onlyInRight.length > 0) {
    lines.push('', colorize(`  Extra in ${report.rightFile}:`, ANSI.cyan, useColor));
    for (const key of report.onlyInRight) {
      lines.push(`    + ${key}`);
    }
  }

  if (report.different.length > 0) {
    lines.push('', colorize('  Different values:', ANSI.yellow, useColor));
    for (const change of report.different) {
      lines.push(
        `    ~ ${change.key}: ${colorize(change.leftValue, ANSI.dim, useColor)} -> ${colorize(change.rightValue, ANSI.bold, useColor)}`
      );
    }
  }

  lines.push('');
  return lines.join('\n');
}

/** Formats an `EnvDiffReport` as JSON. */
export function formatDiffJson(report: EnvDiffReport): string {
  return JSON.stringify(report, null, 2);
}
