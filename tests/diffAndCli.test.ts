import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { auditEnvProject, diffEnvFiles } from '../src/auditor.js';
import { executeCli } from '../src/cliRunner.js';
import {
  formatAuditGithub,
  formatDiffJson,
  formatDiffPretty,
} from '../src/formatters.js';
import { VERSION } from '../src/version.js';

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'envdoc-diff-cli-'));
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

describe('diffEnvFiles & formatters', () => {
  it('computes key/value drift with masked values by default and raw values when enabled', () => {
    const root = createTempDir();
    writeFileSync(
      join(root, '.env.staging'),
      'PORT=3000\nAPI_KEY=staging-secret-1234\nONLY_STAGING=1\nEMPTY_KEY=\n'
    );
    writeFileSync(
      join(root, '.env.prod'),
      'PORT=3000\nAPI_KEY=prod-secret-9876\nONLY_PROD=1\nEMPTY_KEY=filled\n'
    );

    const masked = diffEnvFiles({
      rootDir: root,
      leftPath: '.env.staging',
      rightPath: '.env.prod',
    });

    expect(masked.hasDrift).toBe(true);
    expect(masked.sameCount).toBe(1);
    expect(masked.onlyInLeft).toEqual(['ONLY_STAGING']);
    expect(masked.onlyInRight).toEqual(['ONLY_PROD']);
    expect(masked.different).toEqual([
      { key: 'API_KEY', leftValue: 'st***34', rightValue: 'pr***76' },
      { key: 'EMPTY_KEY', leftValue: '<empty>', rightValue: 'fi***ed' },
    ]);

    const pretty = formatDiffPretty(masked, false);
    expect(pretty).toContain('Missing in .env.prod');
    expect(pretty).toContain('ONLY_STAGING');
    expect(pretty).toContain('st***34 -> pr***76');

    const unmasked = diffEnvFiles({
      rootDir: root,
      leftPath: '.env.staging',
      rightPath: '.env.prod',
      showValues: true,
      ignoreKeys: ['EMPTY_KEY'],
    });
    expect(unmasked.different).toEqual([
      {
        key: 'API_KEY',
        leftValue: 'staging-secret-1234',
        rightValue: 'prod-secret-9876',
      },
    ]);
    expect(JSON.parse(formatDiffJson(unmasked)).sameCount).toBe(1);
  });

  it('throws a clear error when a diff target file is missing', () => {
    const root = createTempDir();
    writeFileSync(join(root, '.env'), 'PORT=3000\n');

    expect(() =>
      diffEnvFiles({
        rootDir: root,
        leftPath: '.env',
        rightPath: '.env.missing',
      })
    ).toThrow(/Env file not found: \.env\.missing/);
  });

  it('formats audit findings as GitHub Actions annotations', () => {
    const root = createTempDir();
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, '.gitignore'), 'node_modules\n');
    writeFileSync(join(root, '.env.example'), 'UNUSED=1\n');
    writeFileSync(join(root, 'src/app.ts'), 'const x = process.env.REQUIRED;\n');

    const report = auditEnvProject({ rootDir: root });
    const annotations = formatAuditGithub(report);

    expect(annotations).toContain('::error file=src/app.ts,line=1,title=ENV001');
    expect(annotations).toContain('::error file=.gitignore,line=1,title=ENV005');
    expect(annotations).toContain('::notice file=.env.example,line=1,title=ENV003');
  });
});

describe('CLI runner (--version, --format github, --ignore-*, diff)', () => {
  it('prints current package version with --version', () => {
    const logs: string[] = [];
    const code = executeCli(['--version'], {
      stdout: (msg) => logs.push(msg),
    });

    expect(code).toBe(0);
    expect(logs).toEqual([`node-env-doctor v${VERSION}`]);
  });

  it('runs diff subcommand with --fail-on-diff and --format json', () => {
    const root = createTempDir();
    writeFileSync(join(root, '.env.example'), 'PORT=3000\nMISSING_KEY=\n');
    writeFileSync(join(root, '.env'), 'PORT=3000\n');

    const logs: string[] = [];
    const code = executeCli(['diff', '--format', 'json', '--fail-on-diff'], {
      cwd: root,
      isTTY: false,
      stdout: (msg) => logs.push(msg),
    });

    expect(code).toBe(1);
    const parsed = JSON.parse(logs.join('\n'));
    expect(parsed.onlyInLeft).toEqual(['MISSING_KEY']);
  });

  it('respects --ignore-key, --ignore-rule, and --format github in audit mode', () => {
    const root = createTempDir();
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, '.gitignore'), '.env\n');
    writeFileSync(join(root, '.env.example'), 'DEAD=1\n');
    writeFileSync(join(root, 'src/a.ts'), 'const v = process.env.SKIP_ME;\n');

    const logs: string[] = [];
    const code = executeCli(
      [
        '.',
        '--ignore-key',
        'SKIP_ME',
        '--ignore-rule',
        'ENV003',
        '--format',
        'github',
      ],
      {
        cwd: root,
        isTTY: false,
        stdout: (msg) => logs.push(msg),
      }
    );

    expect(code).toBe(0);
    expect(logs).toEqual([]);
  });
});
