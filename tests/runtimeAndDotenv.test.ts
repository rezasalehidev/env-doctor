import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  loadDotEnv,
  loadDotEnvChain,
  parseDotEnv,
  parseDotEnvEntries,
} from '../src/dotenv.js';
import {
  defineEnv,
  env,
  EnvValidationError,
  getSafeEnvSummary,
} from '../src/runtime.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'envdoc-runtime-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('dotenv parser, expansion, & cascade', () => {
  it('parses quoted values, comments, and export statements cleanly', () => {
    const raw = `
      # Comment
      PORT=4000 # inline comment
      export DATABASE_URL="postgres://localhost:5432/db"
      JWT_SECRET='super-secret-value-with-32-plus-chars'
      MULTILINE="line1\\nline2"
    `;

    expect(parseDotEnv(raw)).toEqual({
      PORT: '4000',
      DATABASE_URL: 'postgres://localhost:5432/db',
      JWT_SECRET: 'super-secret-value-with-32-plus-chars',
      MULTILINE: 'line1\nline2',
    });
  });

  it('tracks line numbers and duplicate keys with parseDotEnvEntries', () => {
    const raw = [
      '# header',
      'PORT=3000',
      'HOST=localhost',
      'PORT=8080',
    ].join('\n');

    const details = parseDotEnvEntries(raw);
    expect(details.values['PORT']).toBe('8080');
    expect(details.entries).toHaveLength(3);
    expect(details.duplicates).toEqual([
      { key: 'PORT', firstLine: 2, duplicateLine: 4 },
    ]);
  });

  it('expands variables, fallbacks, and protects single quotes and cycles', () => {
    const raw = `
      HOST=example.com
      PORT=8443
      BASE_URL="https://\${HOST}:$PORT"
      WITH_DEFAULT=\${MISSING_VAR:-fallback}
      WITH_EMPTY_DASH=\${EMPTY_VAR-nonempty}
      EMPTY_VAR=
      LITERAL='\${HOST}'
      ESCAPED="cost is \\$5"
      CYCLE_A=$CYCLE_B
      CYCLE_B=$CYCLE_A
    `;

    const parsed = parseDotEnv(raw, { expand: true });
    expect(parsed['BASE_URL']).toBe('https://example.com:8443');
    expect(parsed['WITH_DEFAULT']).toBe('fallback');
    expect(parsed['WITH_EMPTY_DASH']).toBe('');
    expect(parsed['LITERAL']).toBe('${HOST}');
    expect(parsed['ESCAPED']).toBe('cost is $5');
    expect(typeof parsed['CYCLE_A']).toBe('string');
  });

  it('respects existing target values during loadDotEnv expansion when override is false', () => {
    const dir = createTempDir();
    const envPath = join(dir, '.env');
    writeFileSync(envPath, 'PORT=3000\nAPI_URL=http://localhost:${PORT}\n');

    const target: Record<string, string | undefined> = { PORT: '9000' };
    loadDotEnv({ path: envPath, target, expand: true });

    expect(target['PORT']).toBe('9000');
    expect(target['API_URL']).toBe('http://localhost:9000');
  });

  it('loads layered .env cascade in standard precedence order', () => {
    const dir = createTempDir();
    writeFileSync(join(dir, '.env'), 'A=base\nB=base\nC=base\nD=base\n');
    writeFileSync(join(dir, '.env.production'), 'B=prod\nC=prod\nD=prod\n');
    writeFileSync(join(dir, '.env.local'), 'C=local\nD=local\n');
    writeFileSync(
      join(dir, '.env.production.local'),
      'D=prod-local\nURL=https://api/${D}\n'
    );

    const target: Record<string, string | undefined> = {
      NODE_ENV: 'production',
    };
    const result = loadDotEnvChain({
      dir,
      target,
      expand: true,
    });

    expect(result.loadedFiles).toEqual([
      '.env',
      '.env.production',
      '.env.local',
      '.env.production.local',
    ]);
    expect(target['A']).toBe('base');
    expect(target['B']).toBe('prod');
    expect(target['C']).toBe('local');
    expect(target['D']).toBe('prod-local');
    expect(target['URL']).toBe('https://api/prod-local');
  });
});

describe('runtime defineEnv validators & combinators', () => {
  it('validates, coerces, freezes env config, and masks secrets in summary', () => {
    const schema = {
      NODE_ENV: env.enum(['development', 'production', 'test'], {
        default: 'development',
      }),
      PORT: env.port(3000),
      ENABLE_CACHE: env.bool({ default: false }),
      API_URL: env.url({ protocols: ['https:'] }),
      JWT_SECRET: env.secret({ min: 16 }),
      OPTIONAL_TAG: env.str().optional(),
      JSON_META: env.json<{ tier: string }>().default({ tier: 'free' }),
    };

    const config = defineEnv(schema, {
      source: {
        PORT: '8080',
        ENABLE_CACHE: 'true',
        API_URL: 'https://api.example.com',
        JWT_SECRET: 'my-ultra-secret-signing-key',
      },
    });

    expect(Object.isFrozen(config)).toBe(true);
    expect(config.PORT).toBe(8080);
    expect(config.ENABLE_CACHE).toBe(true);
    expect(config.NODE_ENV).toBe('development');
    expect(config.OPTIONAL_TAG).toBeUndefined();
    expect(config.JSON_META).toEqual({ tier: 'free' });

    const summary = getSafeEnvSummary(schema, config);
    expect(summary['API_URL']).toBe('https://api.example.com');
    expect(summary['JWT_SECRET']).toBe('my***ey');
  });

  it('supports env.list(), env.duration(), and env.custom()', () => {
    const schema = {
      CORS_ORIGINS: env.list({ min: 1, max: 3, unique: true }),
      EMPTY_LIST: env.list().default(['http://localhost']),
      REQUEST_TIMEOUT: env.duration({ min: 100, max: 60_000 }),
      RETRY_DELAY: env.duration({ default: 250 }),
      HEX_TOKEN: env.custom(
        (raw) =>
          /^[0-9a-f]{8}$/i.test(raw)
            ? { ok: true, value: raw.toLowerCase() }
            : { ok: false, error: 'Expected 8-char hex token' },
        { isSecret: true }
      ),
    };

    const config = defineEnv(schema, {
      source: {
        CORS_ORIGINS: ' https://a.com , https://b.com , ',
        REQUEST_TIMEOUT: '1.5m'.replace('m', 's'),
        HEX_TOKEN: 'DEADBEEF',
      },
    });

    expect(config.CORS_ORIGINS).toEqual(['https://a.com', 'https://b.com']);
    expect(Object.isFrozen(config.CORS_ORIGINS)).toBe(true);
    expect(config.EMPTY_LIST).toEqual(['http://localhost']);
    expect(config.REQUEST_TIMEOUT).toBe(1500);
    expect(config.RETRY_DELAY).toBe(250);
    expect(config.HEX_TOKEN).toBe('deadbeef');
    expect(getSafeEnvSummary(schema, config)['HEX_TOKEN']).toBe('de***ef');
  });

  it('validates edge cases for env.list() and env.duration()', () => {
    const schema = {
      DUP_LIST: env.list({ unique: true }),
      BAD_DURATION: env.duration(),
      TOO_LONG: env.duration({ max: 1000 }),
    };

    try {
      defineEnv(schema, {
        source: {
          DUP_LIST: 'a,b,a',
          BAD_DURATION: '10lightyears',
          TOO_LONG: '2m',
        },
      });
      expect.fail('Expected EnvValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      const issues = (err as EnvValidationError).issues;
      expect(issues).toHaveLength(3);
      expect(issues[0]?.message).toContain('unique');
      expect(issues[1]?.message).toContain('Invalid duration');
      expect(issues[2]?.message).toContain('1000ms');
    }
  });

  it('supports fluent .refine() and .transform() across optional and default chains', () => {
    const schema = {
      EVEN_PORT: env
        .num({ int: true })
        .refine((n) => n % 2 === 0, 'Port must be even'),
      OPT_EVEN: env
        .num({ int: true })
        .refine((n) => n % 2 === 0, 'Must be even')
        .optional(),
      NORMALIZED_HOST: env
        .str()
        .transform((s) => s.trim().toLowerCase())
        .default('localhost'),
      COUNT_OR_ZERO: env
        .num({ int: true })
        .optional()
        .transform((n) => n ?? 0),
    };

    const config = defineEnv(schema, {
      source: {
        EVEN_PORT: '8080',
        NORMALIZED_HOST: '  API.EXAMPLE.COM ',
      },
    });

    expect(config.EVEN_PORT).toBe(8080);
    expect(config.OPT_EVEN).toBeUndefined();
    expect(config.NORMALIZED_HOST).toBe('api.example.com');
    expect(config.COUNT_OR_ZERO).toBe(0);

    expect(() =>
      defineEnv(
        { EVEN_PORT: schema.EVEN_PORT },
        { source: { EVEN_PORT: '8081' } }
      )
    ).toThrow(/Port must be even/);
  });

  it('loads envCascade automatically inside defineEnv()', () => {
    const dir = createTempDir();
    writeFileSync(join(dir, '.env'), 'SERVICE_NAME=base-svc\n');
    writeFileSync(join(dir, '.env.local'), 'SERVICE_NAME=local-svc\n');

    const source: Record<string, string | undefined> = {};
    const config = defineEnv(
      { SERVICE_NAME: env.str() },
      { source, envCascade: { dir } }
    );

    expect(config.SERVICE_NAME).toBe('local-svc');
  });

  it('throws EnvValidationError listing all invalid or missing variables', () => {
    const schema = {
      PORT: env.port(),
      API_URL: env.url(),
      JWT_SECRET: env.secret({ min: 32 }),
    };

    try {
      defineEnv(schema, {
        source: {
          PORT: '99999',
          API_URL: 'not-a-url',
        },
      });
      expect.fail('Expected EnvValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(EnvValidationError);
      const typedErr = err as EnvValidationError;
      expect(typedErr.issues.map((i) => i.key)).toEqual([
        'PORT',
        'API_URL',
        'JWT_SECRET',
      ]);
    }
  });
});
