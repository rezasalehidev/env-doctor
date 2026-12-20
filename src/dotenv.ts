import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { LoadDotEnvChainOptions } from './types.js';

export interface LoadDotEnvOptions {
  path?: string;
  override?: boolean;
  expand?: boolean;
  target?: Record<string, string | undefined>;
}

export interface ParseDotEnvOptions {
  expand?: boolean;
  lookup?: Record<string, string | undefined>;
}

export interface DotEnvEntry {
  key: string;
  value: string;
  line: number;
  rawLine: string;
}

export interface DotEnvDuplicate {
  key: string;
  firstLine: number;
  duplicateLine: number;
}

export interface DotEnvParseDetails {
  values: Record<string, string>;
  entries: DotEnvEntry[];
  duplicates: DotEnvDuplicate[];
}

export interface DotEnvChainResult {
  loadedFiles: string[];
  values: Record<string, string>;
}

type QuoteStyle = 'single' | 'double' | 'backtick' | 'none';

interface InternalParseResult extends DotEnvParseDetails {
  expandableKeys: Set<string>;
}

const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ESCAPED_DOLLAR_TOKEN = '\u0000ENVDOC_DOLLAR\u0000';
const VAR_EXPRESSION_PATTERN =
  /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?-)([^}]*))?\}|\$([A-Za-z_][A-Za-z0-9_]*)/g;

function unquoteValue(raw: string): { value: string; quoteStyle: QuoteStyle } {
  const trimmed = raw.trim();
  if (trimmed.length < 2) {
    return { value: trimmed, quoteStyle: 'none' };
  }

  const first = trimmed[0];
  const last = trimmed[trimmed.length - 1];
  if (first === '"' && last === '"') {
    const value = trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"');
    return { value, quoteStyle: 'double' };
  }
  if (first === "'" && last === "'") {
    return { value: trimmed.slice(1, -1), quoteStyle: 'single' };
  }
  if (first === '`' && last === '`') {
    return { value: trimmed.slice(1, -1), quoteStyle: 'backtick' };
  }

  // Strip inline comment only for unquoted values.
  const commentIndex = trimmed.indexOf(' #');
  const value =
    commentIndex >= 0 ? trimmed.slice(0, commentIndex).trim() : trimmed;
  return { value, quoteStyle: 'none' };
}

function expandVariablesInMap(
  rawValues: Record<string, string>,
  expandableKeys: Set<string>,
  lookup: Record<string, string | undefined>,
  lookupWins: boolean
): Record<string, string> {
  const resolved: Record<string, string> = {};
  const visiting = new Set<string>();

  const resolveKey = (key: string): string | undefined => {
    if (lookupWins && lookup[key] !== undefined) {
      return lookup[key];
    }
    if (key in resolved) {
      return resolved[key];
    }
    if (!(key in rawValues)) {
      return lookup[key];
    }
    const rawVal = rawValues[key] ?? '';
    if (!expandableKeys.has(key) || visiting.has(key)) {
      return rawVal;
    }

    visiting.add(key);
    const expanded = expandText(rawVal);
    visiting.delete(key);
    resolved[key] = expanded;
    return expanded;
  };

  const expandText = (input: string): string => {
    const protectedDollars = input.replace(/\\\$/g, ESCAPED_DOLLAR_TOKEN);
    const substituted = protectedDollars.replace(
      VAR_EXPRESSION_PATTERN,
      (
        _match,
        bracedKey: string | undefined,
        operator: string | undefined,
        fallback: string | undefined,
        bareKey: string | undefined
      ) => {
        const refKey = bracedKey ?? bareKey ?? '';
        const refValue = resolveKey(refKey);

        if (operator === ':-') {
          return refValue !== undefined && refValue.length > 0
            ? refValue
            : expandText(fallback ?? '');
        }
        if (operator === '-') {
          return refValue !== undefined
            ? refValue
            : expandText(fallback ?? '');
        }
        return refValue ?? '';
      }
    );
    return substituted.replaceAll(ESCAPED_DOLLAR_TOKEN, '$');
  };

  for (const key of Object.keys(rawValues)) {
    resolved[key] = resolveKey(key) ?? '';
  }
  return resolved;
}

function parseRawDotEnv(content: string): InternalParseResult {
  const values: Record<string, string> = {};
  const entries: DotEnvEntry[] = [];
  const duplicates: DotEnvDuplicate[] = [];
  const firstSeenLine = new Map<string, number>();
  const expandableKeys = new Set<string>();
  const lines = content.split(/\r?\n/);

  for (let index = 0; index < lines.length; index++) {
    const rawLine = lines[index] ?? '';
    const lineNumber = index + 1;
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
    if (!KEY_PATTERN.test(key)) {
      continue;
    }

    const rawVal = withoutExport.slice(eqIndex + 1);
    const { value, quoteStyle } = unquoteValue(rawVal);

    const existingLine = firstSeenLine.get(key);
    if (existingLine !== undefined) {
      duplicates.push({
        key,
        firstLine: existingLine,
        duplicateLine: lineNumber,
      });
    } else {
      firstSeenLine.set(key, lineNumber);
    }

    if (quoteStyle === 'single') {
      expandableKeys.delete(key);
    } else {
      expandableKeys.add(key);
    }

    values[key] = value;
    entries.push({ key, value, line: lineNumber, rawLine });
  }

  return { values, entries, duplicates, expandableKeys };
}

/** Parses `.env` contents into entries, duplicate diagnostics, and a key/value map. */
export function parseDotEnvEntries(
  content: string,
  options: ParseDotEnvOptions = {}
): DotEnvParseDetails {
  const parsed = parseRawDotEnv(content);
  if (!options.expand) {
    return {
      values: parsed.values,
      entries: parsed.entries,
      duplicates: parsed.duplicates,
    };
  }

  const expandedValues = expandVariablesInMap(
    parsed.values,
    parsed.expandableKeys,
    options.lookup ?? {},
    false
  );
  const expandedEntries = parsed.entries.map((entry) => ({
    ...entry,
    value: expandedValues[entry.key] ?? entry.value,
  }));
  return {
    values: expandedValues,
    entries: expandedEntries,
    duplicates: parsed.duplicates,
  };
}

/** Parses `.env` file contents into a key/value record. */
export function parseDotEnv(
  content: string,
  options: ParseDotEnvOptions = {}
): Record<string, string> {
  return parseDotEnvEntries(content, options).values;
}

function applyParsedToTarget(
  parsed: Record<string, string>,
  target: Record<string, string | undefined>,
  override: boolean
): void {
  for (const [key, value] of Object.entries(parsed)) {
    if (override || target[key] === undefined) {
      target[key] = value;
    }
  }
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

  const raw = parseRawDotEnv(readFileSync(filePath, 'utf8'));
  const parsed = options.expand
    ? expandVariablesInMap(raw.values, raw.expandableKeys, target, !override)
    : raw.values;

  applyParsedToTarget(parsed, target, override);
  return parsed;
}

function buildCascadeCandidates(nodeEnv: string | undefined): string[] {
  const normalized = nodeEnv?.trim();
  const candidates = ['.env'];
  if (normalized) {
    candidates.push(`.env.${normalized}`);
  }
  candidates.push('.env.local');
  if (normalized) {
    candidates.push(`.env.${normalized}.local`);
  }
  return candidates;
}

/**
 * Loads layered `.env` files in standard precedence order:
 * `.env` < `.env.<NODE_ENV>` < `.env.local` < `.env.<NODE_ENV>.local`.
 */
export function loadDotEnvChain(
  options: LoadDotEnvChainOptions = {}
): DotEnvChainResult {
  const dir = resolve(process.cwd(), options.dir ?? '.');
  const target = options.target ?? process.env;
  const override = options.override ?? false;
  const nodeEnv = options.nodeEnv ?? target['NODE_ENV'];
  const candidates = buildCascadeCandidates(nodeEnv);

  const loadedFiles: string[] = [];
  const mergedRaw: Record<string, string> = {};
  const expandableKeys = new Set<string>();

  for (const fileName of candidates) {
    const fullPath = join(dir, fileName);
    if (!existsSync(fullPath)) {
      continue;
    }

    const details = parseRawDotEnv(readFileSync(fullPath, 'utf8'));
    loadedFiles.push(fileName);
    for (const entry of details.entries) {
      mergedRaw[entry.key] = entry.value;
      if (details.expandableKeys.has(entry.key)) {
        expandableKeys.add(entry.key);
      } else {
        expandableKeys.delete(entry.key);
      }
    }
  }

  const finalValues = options.expand
    ? expandVariablesInMap(mergedRaw, expandableKeys, target, !override)
    : mergedRaw;

  applyParsedToTarget(finalValues, target, override);
  return { loadedFiles, values: finalValues };
}
