import { describe, expect, it } from 'vitest';
import { parseDotEnv } from '../src/dotenv.js';
import {
  defineEnv,
  env,
  EnvValidationError,
  getSafeEnvSummary,
} from '../src/runtime.js';

describe('dotenv parser & runtime defineEnv', () => {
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
