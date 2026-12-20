import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanCodeEnvReferences } from '../src/astScanner.js';
import {
  applyEnvFixes,
  auditEnvProject,
  exceedsFailThreshold,
  loadAuditConfig,
  syncEnvExample,
} from '../src/auditor.js';

const tempDirs: string[] = [];

function createTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'envdoc-test-'));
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

describe('AST scanner, auditEnvProject & syncEnvExample', () => {
  it('detects AST env drift, destructuring, unused keys, secret leaks, and syncs .env.example', () => {
    const root = createTempRepo();
    mkdirSync(join(root, 'src'), { recursive: true });

    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    writeFileSync(join(root, '.env.example'), 'PORT=3000\nDEAD_VAR=unused\n');
    writeFileSync(join(root, '.env'), 'PORT=3000\n');
    writeFileSync(
      join(root, 'src/config.ts'),
      `
      const { DATABASE_URL, NEXT_PUBLIC_ADMIN_SECRET } = process.env;
      const api = process.env['STRIPE_KEY'];
      const port = process.env.PORT;
      const viteUrl = import.meta.env.VITE_API_URL;
      `
    );

    const report = auditEnvProject({ rootDir: root });
    const ruleIds = report.findings.map((f) => f.ruleId);

    expect(ruleIds).toContain('ENV001');
    expect(ruleIds).toContain('ENV002');
    expect(ruleIds).toContain('ENV003');
    expect(ruleIds).toContain('ENV005');
    expect(ruleIds).toContain('ENV006');
    expect(exceedsFailThreshold(report.findings, 'high')).toBe(true);

    // Fix .gitignore
    const fixed = applyEnvFixes({ rootDir: root, findings: report.findings });
    expect(fixed.appliedCount).toBe(1);
    expect(readFileSync(join(root, '.gitignore'), 'utf8')).toContain('.env');

    // Sync .env.example from code AST
    const synced = syncEnvExample({ rootDir: root });
    expect(synced.wroteFile).toBe(true);
    expect(synced.addedKeys).toEqual([
      'DATABASE_URL',
      'NEXT_PUBLIC_ADMIN_SECRET',
      'STRIPE_KEY',
      'VITE_API_URL',
    ]);
    const exampleAfter = readFileSync(join(root, '.env.example'), 'utf8');
    expect(exampleAfter).toContain('DATABASE_URL=');
    expect(exampleAfter).toContain('VITE_API_URL=');
  });

  it('scans defineEnv() inline and referenced schemas and honors ignore comments', () => {
    const root = createTempRepo();
    mkdirSync(join(root, 'src'), { recursive: true });

    writeFileSync(
      join(root, 'src/env.ts'),
      `
      import { defineEnv, env } from 'node-env-doctor';

      const appSchema = {
        DATABASE_URL: env.url(),
        // env-doctor-ignore
        IGNORED_FROM_SCHEMA: env.str().optional(),
      } as const;

      export const appEnv = defineEnv(appSchema);
      export const inlineEnv = defineEnv({
        STRIPE_WEBHOOK_SECRET: env.secret(),
      });

      const legacy = process.env.LEGACY_ONE; // envdoc-ignore
      const active = process.env.REDIS_URL;
      `
    );

    const { references } = scanCodeEnvReferences(root);
    expect(references.map((r) => r.key)).toEqual([
      'DATABASE_URL',
      'STRIPE_WEBHOOK_SECRET',
      'REDIS_URL',
    ]);
    expect(references.find((r) => r.key === 'DATABASE_URL')?.source).toBe(
      'defineEnv'
    );
    expect(references.find((r) => r.key === 'REDIS_URL')?.source).toBe(
      'process.env'
    );
  });

  it('detects ENV007 duplicates, ENV008 empty values, and DB credential leaks with exact lines', () => {
    const root = createTempRepo();
    mkdirSync(join(root, 'src'), { recursive: true });

    writeFileSync(join(root, '.gitignore'), '.env\n.env*.local\n');
    writeFileSync(
      join(root, '.env.example'),
      [
        'PORT=3000',
        'PROD_DB_URL=postgres://admin:S3cr3tP4ssword@prod-db.internal:5432/app',
        'LOCAL_DB_URL=postgres://user:password@localhost:5432/app',
        'API_KEY=',
        'PORT=4000',
      ].join('\n')
    );
    writeFileSync(
      join(root, '.env'),
      ['PORT=3000', 'API_KEY=', 'PORT=5000'].join('\n')
    );
    writeFileSync(
      join(root, 'src/index.ts'),
      'const x = [process.env.PORT, process.env.API_KEY, process.env.PROD_DB_URL, process.env.LOCAL_DB_URL];\n'
    );

    const report = auditEnvProject({ rootDir: root });

    const env004 = report.findings.find(
      (f) => f.ruleId === 'ENV004' && f.filePath === '.env.example'
    );
    expect(env004?.line).toBe(2);

    const dupExample = report.findings.find(
      (f) => f.ruleId === 'ENV007' && f.filePath === '.env.example'
    );
    expect(dupExample?.line).toBe(5);

    const dupEnv = report.findings.find(
      (f) => f.ruleId === 'ENV007' && f.filePath === '.env'
    );
    expect(dupEnv?.line).toBe(3);

    const emptyEnv = report.findings.find(
      (f) => f.ruleId === 'ENV008' && f.filePath === '.env'
    );
    expect(emptyEnv?.line).toBe(2);
    expect(emptyEnv?.message).toContain('API_KEY');
  });

  it('loads .envdoctorrc.json and package.json config and filters ignored rules/keys', () => {
    const root = createTempRepo();
    mkdirSync(join(root, 'src'), { recursive: true });

    writeFileSync(join(root, '.gitignore'), '.env\n');
    writeFileSync(join(root, '.env.example'), 'UNUSED_KEY=1\n');
    writeFileSync(
      join(root, 'src/app.ts'),
      'export const a = process.env.IGNORED_KEY;\n'
    );
    writeFileSync(
      join(root, '.envdoctorrc.json'),
      JSON.stringify({
        ignoreKeys: ['IGNORED_KEY'],
        ignoreRules: ['ENV003'],
        failOn: 'critical',
      })
    );

    const loaded = loadAuditConfig(root);
    expect(loaded.failOn).toBe('critical');

    const report = auditEnvProject({ rootDir: root });
    expect(report.findings).toHaveLength(0);
    expect(report.summary.score).toBe(100);

    // Falls back to package.json when rc file is absent
    const pkgRoot = createTempRepo();
    writeFileSync(
      join(pkgRoot, 'package.json'),
      JSON.stringify({
        name: 'demo',
        envDoctor: { ignoreRules: ['ENV003'], envFile: '.env.custom' },
      })
    );
    expect(loadAuditConfig(pkgRoot)).toEqual({
      ignorePaths: undefined,
      ignoreKeys: undefined,
      ignoreRules: ['ENV003'],
      envFile: '.env.custom',
      exampleFile: undefined,
      failOn: undefined,
    });
  });
});
