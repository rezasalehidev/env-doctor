import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyEnvFixes,
  auditEnvProject,
  exceedsFailThreshold,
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

describe('auditEnvProject & syncEnvExample', () => {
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
});
