# node-env-doctor

[![npm version](https://img.shields.io/npm/v/node-env-doctor.svg)](https://www.npmjs.com/package/node-env-doctor)
[![license](https://img.shields.io/npm/l/node-env-doctor.svg)](./LICENSE)
[![node](https://img.shields.io/node/v/node-env-doctor.svg)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-Strict-3178c6.svg)](https://www.typescriptlang.org/)

**Type-safe runtime environment validator + AST-powered `.env` drift, secret leak, diff, and `.env.example` sync CLI for Node.js, Next.js, Vite, and TypeScript.**

Stop shipping services that boot fine locally and crash in production because someone added `process.env.STRIPE_WEBHOOK_SECRET` without updating `.env.example` or deployment config. `node-env-doctor` solves both halves of environment management in one lightweight package:

1. **Runtime (`defineEnv` + `env.*`)**: Zero-dependency schema validation on boot, strict TypeScript type inference, `.refine()` / `.transform()` combinators, layered `.env` cascade + `${VAR}` expansion, immutable `Object.freeze()` config, and automatic secret masking via `getSafeEnvSummary()`.
2. **CLI (`node-env-doctor` / `envdoc`)**: Uses the TypeScript AST to find every `process.env.*`, `import.meta.env.*`, and `defineEnv({ ... })` reference, checks drift against `.env` & `.env.example`, catches duplicate/empty keys & leaked secrets, diffs env files safely, and syncs `.env.example` automatically via `node-env-doctor sync`.

---

## Table of Contents

- [Why node-env-doctor?](#why-node-env-doctor)
- [How It Works](#how-it-works)
- [Requirements](#requirements)
- [Installation](#installation)
- [Runtime Quick Start (`defineEnv`)](#runtime-quick-start-defineenv)
- [CLI Quick Start (Audit, Sync & Diff)](#cli-quick-start-audit-sync--diff)
- [Sample Terminal Output](#sample-terminal-output)
- [Runtime Validator Reference](#runtime-validator-reference)
- [Layered `.env` Cascade & Variable Expansion](#layered-env-cascade--variable-expansion)
- [Built-in Audit Rules](#built-in-audit-rules)
- [Configuration File (`.envdoctorrc.json`)](#configuration-file-envdoctorrcjson)
- [Framework Recipes](#framework-recipes)
- [CI/CD Integration](#cicd-integration)
- [Programmatic API](#programmatic-api)
- [Troubleshooting](#troubleshooting)
- [Development & Publishing](#development--publishing)
- [License](#license)

---

## Why node-env-doctor?

| Problem | How `node-env-doctor` Solves It |
| :--- | :--- |
| Service boots and crashes hours later on `undefined` env var | `defineEnv()` validates all variables at startup and reports every missing/invalid key together |
| Developers forget to update `.env.example` after adding `process.env.NEW_KEY` or `defineEnv` keys | AST scanner detects undeclared keys (`ENV001`) and `node-env-doctor sync` adds them automatically |
| Secrets accidentally printed when logging startup config or diffing environments | `env.secret()` + `getSafeEnvSummary()` + `diff` mask sensitive values (`sk***9a`) |
| `.env` files accidentally committed to git | Checks `.gitignore` (`ENV005`) and fixes it in one command (`--fix`) |
| Duplicate or empty `.env` keys silently break local runs | `ENV007` flags duplicate assignments and `ENV008` flags empty `.env` values |
| Secret names exposed in frontend bundles (`NEXT_PUBLIC_*`, `VITE_*`) | `ENV006` catches client-prefixed secret names before deploy |

---

## How It Works

```text
   Runtime (Boot)                                 CLI (Local & CI)
   ┌─────────────────────────────────┐            ┌───────────────────────────────────────────┐
   │ defineEnv(schema, options)      │            │ node-env-doctor [dir] / sync / diff       │
   │ • Optional .env / cascade load  │            │ • TS/JS AST scan (process.env,            │
   │ • Validates, refines & coerces  │            │   import.meta.env, defineEnv schemas)     │
   │ • Freezes config & masks secrets│            │ • Drift, duplicate, empty & leak checks   │
   └─────────────────────────────────┘            │ • Masked file diff & GitHub annotations   │
                                                  └───────────────────────────────────────────┘
```

---

## Requirements

- **Node.js** `>= 18.18.0`
- Works with **pnpm**, **npm**, and **yarn**

---

## Installation

```bash
# pnpm (recommended)
pnpm add node-env-doctor

# npm
npm install node-env-doctor

# yarn
yarn add node-env-doctor
```

Or run the CLI on demand without installing:

```bash
pnpm dlx node-env-doctor
# or
npx node-env-doctor
```

---

## Runtime Quick Start (`defineEnv`)

Create `src/config/env.ts` and import it at app startup:

```ts
import { defineEnv, env, getSafeEnvSummary } from 'node-env-doctor';

const envSchema = {
  NODE_ENV: env.enum(['development', 'production', 'test'], {
    default: 'development',
  }),
  PORT: env.port(3000),
  ENABLE_METRICS: env.bool({ default: false }),
  DATABASE_URL: env.url({ protocols: ['postgres:', 'postgresql:'] }),
  JWT_SECRET: env.secret({ min: 32 }),
  CORS_ORIGINS: env.list({ unique: true, default: ['http://localhost:3000'] }),
  REQUEST_TIMEOUT_MS: env.duration({ min: 100, default: 5000 }),
  SENTRY_DSN: env.url().optional(),
  FEATURE_FLAGS: env.json<{ betaBilling: boolean }>().default({
    betaBilling: false,
  }),
};

export const config = defineEnv(envSchema, {
  loadDotEnv: true, // Or `envCascade: true` for .env -> .env.<NODE_ENV> -> .env.local
});

// Safe to log on startup — JWT_SECRET prints masked (e.g. "ab***yz")
console.log('Boot config:', getSafeEnvSummary(envSchema, config));
```

If `DATABASE_URL` or `JWT_SECRET` is invalid/missing, `defineEnv` throws `EnvValidationError` listing **all** issues at once:

```text
EnvValidationError: node-env-doctor: Invalid environment configuration:
  - DATABASE_URL: Missing required url variable
  - JWT_SECRET: Secret must be at least 32 characters
```

---

## CLI Quick Start (Audit, Sync & Diff)

### 1. Audit your repository for drift & leaks

```bash
pnpm exec node-env-doctor
# Short alias:
pnpm exec envdoc
```

Useful audit flags:

```bash
node-env-doctor . --format json
node-env-doctor . --format github --fail-on high
node-env-doctor . --ignore-key LEGACY_TOKEN --ignore-rule ENV003
node-env-doctor --version
```

### 2. Sync `.env.example` automatically from code

Finds every `process.env.FOO`, `process.env['FOO']`, `import.meta.env.VITE_FOO`, `const { FOO } = process.env`, and `defineEnv({ FOO: ... })` across your codebase (skipping lines marked with `// env-doctor-ignore` or `// envdoc-ignore`):

```bash
# Preview keys that would be added:
pnpm exec node-env-doctor sync --dry-run

# Write new keys to .env.example (preserves existing entries & comments):
pnpm exec node-env-doctor sync
```

### 3. Diff two `.env` files safely (masked by default)

```bash
# Compare .env.example vs .env (default):
pnpm exec node-env-doctor diff

# Compare staging vs production with CI exit code on drift:
pnpm exec node-env-doctor diff .env.staging .env.production --fail-on-diff
```

### 4. Fix missing `.gitignore` rules

```bash
pnpm exec node-env-doctor --fix
```

### Add scripts to `package.json`

```json
{
  "scripts": {
    "env:check": "node-env-doctor . --fail-on high",
    "env:sync": "node-env-doctor sync",
    "env:diff": "node-env-doctor diff .env.example .env"
  }
}
```

---

## Sample Terminal Output

```text
node-env-doctor  (6 code keys | 4 .env.example | 5 .env)
────────────────────────────────────────────────────────────────
Scanned 24 source files in 18ms
Env Health Score: 75/100 (Grade C)
Findings: 3 total (0 critical, 2 high, 0 medium, 1 low)

  1. [HIGH] ENV001 Environment Variable Missing from .env.example
     Location: src/services/stripe.ts:7
     Issue:    "STRIPE_WEBHOOK_SECRET" is used in code but missing from .env.example.
     Fix:      Document STRIPE_WEBHOOK_SECRET= in .env.example (or run `node-env-doctor sync`).

  2. [HIGH] ENV005 .gitignore Missing .env Exclusion Rules (auto-fixable)
     Location: .gitignore:1
     Issue:    .gitignore does not ignore .env or .env*.local files.
     Fix:      Add .env and .env*.local to .gitignore.

  3. [LOW] ENV003 Unused Variable in .env.example
     Location: .env.example:1
     Issue:    "LEGACY_REDIS_URL" is declared in .env.example but never referenced in source code.
     Fix:      Remove unused variables from .env.example to keep onboarding clean.
```

---

## Runtime Validator Reference

| Validator | Output Type | Options & Behavior |
| :--- | :--- | :--- |
| `env.str(opts?)` | `string` | `min`, `max`, `pattern` (`RegExp`), `default` |
| `env.secret(opts?)` | `string` | `min`, `default`; automatically redacted by `getSafeEnvSummary()` |
| `env.num(opts?)` | `number` | `min`, `max`, `int` (`boolean`), `default` |
| `env.port(defaultPort?)` | `number` | Integer constrained to `1..65535` |
| `env.bool(opts?)` | `boolean` | Accepts `true/false/1/0/yes/no/on/off` (case-insensitive) |
| `env.url(opts?)` | `string` | Validates via `new URL()`; optional `protocols` allowlist (`['https:']`) |
| `env.enum(values, opts?)` | `TValues[number]` | Enforces one of the literal string values |
| `env.json<T>(opts?)` | `T` | Parses JSON payload safely |
| `env.list(opts?)` | `readonly string[]` | Parses delimited lists (`separator`, `min`, `max`, `unique`, `trim`, `allowEmptyItems`, `default`) |
| `env.duration(opts?)` | `number` | Parses `ms`, `s`, `m`, `h`, `d`, `w` (or plain ms) into milliseconds (`min`, `max`, `default`) |
| `env.custom<T>(fn, opts?)` | `T` | Custom parser `(raw, key) => FieldParseResult<T>` with optional `kind`, `isSecret`, `default` |

Every validator supports fluent chaining with **`.optional()`**, **`.default(value)`**, **`.refine(predicate, message)`**, and **`.transform(mapper)`**:

```ts
const schema = {
  LOG_LEVEL: env.enum(['debug', 'info', 'warn', 'error']).default('info'),
  WEBHOOK_URL: env.url().optional(),
  API_HOST: env.str().transform((s) => s.trim().toLowerCase()),
  EVEN_WORKERS: env.num({ int: true }).refine((n) => n % 2 === 0, 'Must be even'),
};
```

---

## Layered `.env` Cascade & Variable Expansion

Use `loadDotEnvChain()` (or `defineEnv(schema, { envCascade: true })`) to load files in standard precedence order (lowest to highest):

1. `.env`
2. `.env.<NODE_ENV>`
3. `.env.local`
4. `.env.<NODE_ENV>.local`

Variable expansion (`expand: true`) supports `${VAR}`, `$VAR`, `${VAR:-fallback}`, `${VAR-fallback}`, escaped `\$`, and preserves single-quoted literals (`'${LITERAL}'`):

```ts
import { loadDotEnvChain } from 'node-env-doctor';

loadDotEnvChain({
  nodeEnv: process.env.NODE_ENV,
  expand: true,
});
```

---

## Built-in Audit Rules

| Rule ID | Severity | What It Checks | Remediation |
| :--- | :--- | :--- | :--- |
| `ENV001` | `high` | Variable referenced in code (`process.env.*` / `import.meta.env.*` / `defineEnv`) is missing from `.env.example`. | `node-env-doctor sync` |
| `ENV002` | `medium` | Variable listed in `.env.example` is missing from local `.env`. | Add key to `.env` |
| `ENV003` | `low` | Unused variable declared in `.env.example` but never referenced in code. | Clean up `.env.example` |
| `ENV004` | `critical` | Real secret/token or non-placeholder DB credential detected inside `.env.example` or inside an unignored `.env`. | Rotate key / ignore `.env` |
| `ENV005` | `high` | `.gitignore` does not exclude `.env` / `.env*.local` files. | `node-env-doctor --fix` |
| `ENV006` | `medium` | Secret-named variable (`SECRET`, `PASSWORD`, `PRIVATE`, `SERVICE_ROLE`) uses a public client prefix (`NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_`, `REACT_APP_`). | Remove public prefix |
| `ENV007` | `medium` | Duplicate key defined multiple times in `.env` or `.env.example`. | Remove duplicate entry |
| `ENV008` | `medium` | Empty value (`KEY=`) in local `.env` for a key used in code or `.env.example`. | Set value or remove if optional |

---

## Configuration File (`.envdoctorrc.json`)

Add an optional `.envdoctorrc.json` (or `env-doctor.config.json`, or `"envDoctor"` in `package.json`) at your repository root:

```json
{
  "ignorePaths": ["scripts/legacy", "fixtures"],
  "ignoreKeys": ["INTERNAL_BUILD_ID"],
  "ignoreRules": ["ENV003"],
  "envFile": ".env",
  "exampleFile": ".env.example",
  "failOn": "high"
}
```

---

## Framework Recipes

### Express / Fastify / Hono
Import `config` from `src/config/env.ts` as the very first line of `src/index.ts` so the process fails fast before opening ports or DB pools.

### Next.js / Vite
- Run `pnpm exec node-env-doctor` in CI to catch `NEXT_PUBLIC_*` / `VITE_*` variables accidentally named `*_SECRET` or `*_PRIVATE_KEY` (`ENV006`), plus any `import.meta.env.*` drift (`ENV001`).

### Unit Tests (Custom `source`)
Pass a mock `source` object to `defineEnv` so tests never mutate `process.env`:

```ts
const testEnv = defineEnv(envSchema, {
  source: {
    DATABASE_URL: 'postgres://localhost:5432/test',
    JWT_SECRET: 'test-secret-key-with-at-least-32-chars',
  },
});
```

---

## CI/CD Integration

```yaml
name: Env Audit
on: [push, pull_request]

jobs:
  env-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: pnpm dlx node-env-doctor . --format github --fail-on high
```

---

## Programmatic API

- **`defineEnv(schema, options?)`** — Validates `process.env` (or `options.source`), optionally calls `loadDotEnv` or `loadDotEnvChain`, throws `EnvValidationError` on invalid keys, and returns `Object.freeze(parsed)`.
- **`getSafeEnvSummary(schema, config)`** / **`maskSecretValue(val)`** — Masks `env.secret()` values.
- **`loadDotEnv(options?)`** / **`loadDotEnvChain(options?)`** / **`parseDotEnv(content, options?)`** / **`parseDotEnvEntries(content, options?)`** — Lightweight `.env` loader, cascade loader, and parser with `${VAR}` expansion and duplicate tracking.
- **`auditEnvProject(options)`** / **`loadAuditConfig(rootDir)`** — Returns `EnvAuditReport` with `findings` and `summary` (`score` 0–100, `grade` A–F).
- **`diffEnvFiles(options)`** — Compares two `.env` files and reports `onlyInLeft`, `onlyInRight`, and masked `different` values.
- **`syncEnvExample(options)`** — Generates/updates `.env.example` from code AST references.
- **`scanCodeEnvReferences(rootDir, ignorePaths?)`** — Extracts `process.env`, `import.meta.env`, and `defineEnv` locations via TypeScript AST.
- **`formatAuditPretty`**, **`formatAuditJson`**, **`formatAuditGithub`**, **`formatDiffPretty`**, **`formatDiffJson`** — Output formatters for terminal, JSON, and GitHub Actions.

---

## Troubleshooting

### Existing `process.env` values aren't overwritten by `.env`?
By design (`loadDotEnv` defaults to `override: false`), real environment variables injected by Docker, Kubernetes, or CI take precedence over `.env`. Call `loadDotEnv({ override: true })` explicitly if you need `.env` to override shell variables.

### Empty string `FOO=""` in `.env`?
`defineEnv` treats empty strings (`""`) as unset (`undefined`), so missing required variables are caught even when a template defines `FOO=`.

---

## Development & Publishing

```bash
pnpm install
pnpm run typecheck
pnpm test
pnpm run build
```

---

## License

[MIT](./LICENSE) © rezasalehidev
