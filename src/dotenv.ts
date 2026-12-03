import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export interface LoadDotEnvOptions {
  path?: string;
  override?: boolean;
  target?: Record<string, string | undefined>;
}

function unquoteValue(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length < 2) {
    return trimmed;
  }

  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (first === '"' && last === '"') {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"');
  }
  if ((first === "'" && last === "'") || (first === '`' && last === '`')) {
    return trimmed.slice(1, -1);
  }

  // Strip inline comment only for unquoted values.
  const commentIndex = trimmed.indexOf(' #');
  return commentIndex >= 0 ? trimmed.slice(0, commentIndex).trim() : trimmed;
}

/** Parses `.env` file contents into a key/value record. */
export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  const lines = content.split(/\r?\n/);

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }

    const withoutExport = trimmed.startsWith('export ')
      ? trimmed.slice('export '.length).trim()
      : trimmed;

    const eqIndex = withoutExport.indexOf('=');
    if (eqIndex <= 0) {
      continue;
    }

    const key = withoutExport.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      continue;
    }

    const rawVal = withoutExport.slice(eqIndex + 1);
    result[key] = unquoteValue(rawVal);
  }

  return result;
}

/** Loads a `.env` file into `process.env` (or `target`) safely. */
export function loadDotEnv(
  options: LoadDotEnvOptions = {}
): Record<string, string> {
  const filePath = resolve(process.cwd(), options.path ?? '.env');
  const target = options.target ?? process.env;
  const override = options.override ?? false;

  if (!existsSync(filePath)) {
    return {};
  }

  const parsed = parseDotEnv(readFileSync(filePath, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (override || target[key] === undefined) {
      target[key] = value;
    }
  }
  return parsed;
}
