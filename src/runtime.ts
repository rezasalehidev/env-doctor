import { loadDotEnv, loadDotEnvChain } from './dotenv.js';
import type {
  DefineEnvOptions,
  EnvFieldSchema,
  FieldParseResult,
  InferEnvSchema,
} from './types.js';

export interface StringFieldOptions {
  min?: number;
  max?: number;
  pattern?: RegExp;
  default?: string;
}

export interface NumberFieldOptions {
  min?: number;
  max?: number;
  int?: boolean;
  default?: number;
}

export interface UrlFieldOptions {
  protocols?: readonly string[];
  default?: string;
}

export interface SecretFieldOptions {
  min?: number;
  default?: string;
}

export interface ListFieldOptions {
  separator?: string;
  min?: number;
  max?: number;
  unique?: boolean;
  trim?: boolean;
  allowEmptyItems?: boolean;
  default?: readonly string[];
}

export interface DurationFieldOptions {
  min?: number;
  max?: number;
  default?: number;
}

export interface CustomFieldOptions<T> {
  kind?: string;
  isSecret?: boolean;
  default?: T;
}

const TRUE_VALUES = new Set(['true', '1', 'yes', 'on']);
const FALSE_VALUES = new Set(['false', '0', 'no', 'off']);

const DURATION_PATTERN = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)?$/i;
const DURATION_MULTIPLIERS_MS: Record<string, number> = {
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
  w: 604_800_000,
};

/** Error thrown when `defineEnv()` detects missing or invalid environment variables. */
export class EnvValidationError extends Error {
  readonly issues: ReadonlyArray<{ key: string; message: string }>;

  constructor(issues: ReadonlyArray<{ key: string; message: string }>) {
    const details = issues
      .map((issue) => `  - ${issue.key}: ${issue.message}`)
      .join('\n');
    super(`node-env-doctor: Invalid environment configuration:\n${details}`);
    this.name = 'EnvValidationError';
    this.issues = issues;
  }
}

interface FieldConfig<T> {
  kind: string;
  isOptional?: boolean;
  isSecret?: boolean;
  hasDefault?: boolean;
  defaultValue?: T;
  parser: (raw: string, key: string) => FieldParseResult<T>;
  parseOverride?: (
    rawValue: string | undefined,
    key: string
  ) => FieldParseResult<T>;
}

function createField<T>(config: FieldConfig<T>): EnvFieldSchema<T> {
  const isOptional = config.isOptional ?? false;
  const isSecret = config.isSecret ?? false;
  const hasDefault = config.hasDefault ?? false;

  const parse = (
    rawValue: string | undefined,
    key: string
  ): FieldParseResult<T> => {
    if (config.parseOverride) {
      return config.parseOverride(rawValue, key);
    }

    const normalized =
      rawValue !== undefined && rawValue.length === 0 ? undefined : rawValue;

    if (normalized === undefined) {
      if (hasDefault) {
        return { ok: true, value: config.defaultValue as T };
      }
      if (isOptional) {
        return { ok: true, value: undefined as T };
      }
      return { ok: false, error: `Missing required ${config.kind} variable` };
    }

    return config.parser(normalized, key);
  };

  return {
    kind: config.kind,
    isOptional,
    isSecret,
    hasDefault,
    defaultValue: config.defaultValue,
    parse,
    optional(): EnvFieldSchema<T | undefined> {
      return createField<T | undefined>({
        kind: config.kind,
        isSecret,
        isOptional: true,
        hasDefault: false,
        defaultValue: undefined,
        parser: config.parser,
      });
    },
    default(
      value: Exclude<T, undefined>
    ): EnvFieldSchema<Exclude<T, undefined>> {
      return createField<Exclude<T, undefined>>({
        kind: config.kind,
        isSecret,
        isOptional: false,
        hasDefault: true,
        defaultValue: value,
        parser: config.parser as (
          raw: string,
          key: string
        ) => FieldParseResult<Exclude<T, undefined>>,
      });
    },
    refine(
      predicate: (value: T) => boolean,
      message: string
    ): EnvFieldSchema<T> {
      const refinedParser = (raw: string, key: string): FieldParseResult<T> => {
        const res = config.parser(raw, key);
        if (!res.ok) return res;
        return predicate(res.value) ? res : { ok: false, error: message };
      };
      const parseOverride =
        isOptional || hasDefault || config.parseOverride
          ? (rawValue: string | undefined, key: string): FieldParseResult<T> => {
              const res = parse(rawValue, key);
              if (!res.ok) return res;
              return predicate(res.value) ? res : { ok: false, error: message };
            }
          : undefined;

      return createField<T>({
        kind: config.kind,
        isOptional,
        isSecret,
        hasDefault,
        defaultValue: config.defaultValue,
        parser: refinedParser,
        parseOverride,
      });
    },
    transform<TOut>(
      mapper: (value: T, key: string) => TOut
    ): EnvFieldSchema<TOut> {
      const applyMapper = (
        res: FieldParseResult<T>,
        key: string
      ): FieldParseResult<TOut> => {
        if (!res.ok) return res;
        try {
          return { ok: true, value: mapper(res.value, key) };
        } catch (err) {
          return {
            ok: false,
            error: err instanceof Error ? err.message : 'Transform failed',
          };
        }
      };

      const mappedParser = (
        raw: string,
        key: string
      ): FieldParseResult<TOut> => applyMapper(config.parser(raw, key), key);

      const parseOverride =
        isOptional || hasDefault || config.parseOverride
          ? (
              rawValue: string | undefined,
              key: string
            ): FieldParseResult<TOut> => applyMapper(parse(rawValue, key), key)
          : undefined;

      return createField<TOut>({
        kind: config.kind,
        isOptional: false,
        isSecret,
        hasDefault: false,
        parser: mappedParser,
        parseOverride,
      });
    },
  };
}

/** Fluent validators for `defineEnv()`. */
export const env = {
  str(options: StringFieldOptions = {}): EnvFieldSchema<string> {
    return createField<string>({
      kind: 'string',
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        if (options.min !== undefined && raw.length < options.min) {
          return {
            ok: false,
            error: `Must be at least ${options.min} characters`,
          };
        }
        if (options.max !== undefined && raw.length > options.max) {
          return {
            ok: false,
            error: `Must be at most ${options.max} characters`,
          };
        }
        if (options.pattern && !options.pattern.test(raw)) {
          return { ok: false, error: 'Does not match required pattern' };
        }
        return { ok: true, value: raw };
      },
    });
  },

  secret(options: SecretFieldOptions = {}): EnvFieldSchema<string> {
    return createField<string>({
      kind: 'secret',
      isSecret: true,
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        if (options.min !== undefined && raw.length < options.min) {
          return {
            ok: false,
            error: `Secret must be at least ${options.min} characters`,
          };
        }
        return { ok: true, value: raw };
      },
    });
  },

  num(options: NumberFieldOptions = {}): EnvFieldSchema<number> {
    return createField<number>({
      kind: 'number',
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        const parsed = Number(raw);
        if (Number.isNaN(parsed) || !Number.isFinite(parsed)) {
          return { ok: false, error: `Expected a valid number, got "${raw}"` };
        }
        if (options.int && !Number.isInteger(parsed)) {
          return { ok: false, error: `Expected an integer, got "${raw}"` };
        }
        if (options.min !== undefined && parsed < options.min) {
          return { ok: false, error: `Must be >= ${options.min}` };
        }
        if (options.max !== undefined && parsed > options.max) {
          return { ok: false, error: `Must be <= ${options.max}` };
        }
        return { ok: true, value: parsed };
      },
    });
  },

  port(defaultPort?: number): EnvFieldSchema<number> {
    return env.num({
      int: true,
      min: 1,
      max: 65535,
      default: defaultPort,
    });
  },

  bool(options: { default?: boolean } = {}): EnvFieldSchema<boolean> {
    return createField<boolean>({
      kind: 'boolean',
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        const lower = raw.toLowerCase();
        if (TRUE_VALUES.has(lower)) return { ok: true, value: true };
        if (FALSE_VALUES.has(lower)) return { ok: true, value: false };
        return {
          ok: false,
          error: `Expected boolean (true/false/1/0), got "${raw}"`,
        };
      },
    });
  },

  url(options: UrlFieldOptions = {}): EnvFieldSchema<string> {
    return createField<string>({
      kind: 'url',
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        let parsed: URL;
        try {
          parsed = new URL(raw);
        } catch {
          return { ok: false, error: `Invalid URL "${raw}"` };
        }
        if (
          options.protocols &&
          options.protocols.length > 0 &&
          !options.protocols.includes(parsed.protocol)
        ) {
          return {
            ok: false,
            error: `URL protocol "${parsed.protocol}" not in [${options.protocols.join(', ')}]`,
          };
        }
        return { ok: true, value: raw };
      },
    });
  },

  enum<const TValues extends readonly [string, ...string[]]>(
    values: TValues,
    options: { default?: TValues[number] } = {}
  ): EnvFieldSchema<TValues[number]> {
    const allowed = new Set<string>(values);
    return createField<TValues[number]>({
      kind: `enum(${values.join('|')})`,
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        if (!allowed.has(raw)) {
          return {
            ok: false,
            error: `Expected one of [${values.join(', ')}], got "${raw}"`,
          };
        }
        return { ok: true, value: raw as TValues[number] };
      },
    });
  },

  json<TValue = unknown>(
    options: { default?: TValue } = {}
  ): EnvFieldSchema<TValue> {
    return createField<TValue>({
      kind: 'json',
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        try {
          return { ok: true, value: JSON.parse(raw) as TValue };
        } catch {
          return { ok: false, error: 'Invalid JSON payload' };
        }
      },
    });
  },

  list(options: ListFieldOptions = {}): EnvFieldSchema<readonly string[]> {
    const separator = options.separator ?? ',';
    const shouldTrim = options.trim ?? true;
    const allowEmptyItems = options.allowEmptyItems ?? false;

    return createField<readonly string[]>({
      kind: 'list',
      hasDefault: options.default !== undefined,
      defaultValue: options.default
        ? Object.freeze([...options.default])
        : undefined,
      parser(raw) {
        const parts = raw.split(separator).map((item) => (shouldTrim ? item.trim() : item));
        const items = allowEmptyItems
          ? parts
          : parts.filter((item) => item.length > 0);

        if (options.min !== undefined && items.length < options.min) {
          return {
            ok: false,
            error: `Expected at least ${options.min} item(s), got ${items.length}`,
          };
        }
        if (options.max !== undefined && items.length > options.max) {
          return {
            ok: false,
            error: `Expected at most ${options.max} item(s), got ${items.length}`,
          };
        }
        if (options.unique && new Set(items).size !== items.length) {
          return { ok: false, error: 'List items must be unique' };
        }
        return { ok: true, value: Object.freeze(items) };
      },
    });
  },

  duration(options: DurationFieldOptions = {}): EnvFieldSchema<number> {
    return createField<number>({
      kind: 'duration',
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser(raw) {
        const match = DURATION_PATTERN.exec(raw.trim());
        if (!match) {
          return { ok: false, error: `Invalid duration "${raw}"` };
        }
        const amount = Number(match[1]);
        const unit = (match[2] ?? 'ms').toLowerCase();
        const multiplier = DURATION_MULTIPLIERS_MS[unit];
        if (multiplier === undefined || !Number.isFinite(amount)) {
          return { ok: false, error: `Invalid duration "${raw}"` };
        }
        const ms = amount * multiplier;
        if (options.min !== undefined && ms < options.min) {
          return { ok: false, error: `Duration must be >= ${options.min}ms` };
        }
        if (options.max !== undefined && ms > options.max) {
          return { ok: false, error: `Duration must be <= ${options.max}ms` };
        }
        return { ok: true, value: ms };
      },
    });
  },

  custom<T>(
    parser: (raw: string, key: string) => FieldParseResult<T>,
    options: CustomFieldOptions<T> = {}
  ): EnvFieldSchema<T> {
    return createField<T>({
      kind: options.kind ?? 'custom',
      isSecret: options.isSecret ?? false,
      hasDefault: options.default !== undefined,
      defaultValue: options.default,
      parser,
    });
  },
};

/** Masks a sensitive value safely for startup logs and diagnostics. */
export function maskSecretValue(value: unknown): string {
  if (value === undefined || value === null) {
    return '<unset>';
  }
  const str = String(value);
  if (str.length <= 4) {
    return '****';
  }
  return `${str.slice(0, 2)}***${str.slice(-2)}`;
}

/** Returns a safe, log-friendly copy of validated env values with secrets masked. */
export function getSafeEnvSummary<
  TSchema extends Record<string, EnvFieldSchema<unknown>>,
>(
  schema: TSchema,
  validatedEnv: InferEnvSchema<TSchema>
): Record<string, unknown> {
  const summary: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema)) {
    const val = (validatedEnv as Record<string, unknown>)[key];
    summary[key] = field.isSecret ? maskSecretValue(val) : val;
  }
  return summary;
}

/**
 * Validates and freezes environment variables at startup using a typed schema.
 * Throws `EnvValidationError` listing all invalid/missing keys at once.
 */
export function defineEnv<
  TSchema extends Record<string, EnvFieldSchema<unknown>>,
>(
  schema: TSchema,
  options: DefineEnvOptions = {}
): InferEnvSchema<TSchema> {
  if (options.envCascade) {
    const cascadeOpts =
      typeof options.envCascade === 'object' ? options.envCascade : {};
    loadDotEnvChain({
      ...cascadeOpts,
      target: cascadeOpts.target ?? options.source,
    });
  } else if (options.loadDotEnv) {
    loadDotEnv({
      path: typeof options.loadDotEnv === 'string' ? options.loadDotEnv : '.env',
      target: options.source,
    });
  }

  const source = options.source ?? process.env;
  const parsed: Record<string, unknown> = {};
  const issues: Array<{ key: string; message: string }> = [];

  for (const [key, field] of Object.entries(schema)) {
    const result = field.parse(source[key], key);
    if (result.ok) {
      parsed[key] = result.value;
    } else {
      issues.push({ key, message: result.error });
    }
  }

  if (issues.length > 0 && options.throwOnError !== false) {
    throw new EnvValidationError(issues);
  }

  return Object.freeze(parsed) as InferEnvSchema<TSchema>;
}
