import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import * as ts from 'typescript';
import type { EnvCodeReference } from './types.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.expo',
  '.turbo',
]);

const SOURCE_EXTS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);
const IGNORED_BUILTIN_KEYS = new Set(['NODE_ENV', 'TZ', 'CI', 'DEBUG']);

function walkAst(node: ts.Node, visitor: (current: ts.Node) => void): void {
  visitor(node);
  ts.forEachChild(node, (child) => walkAst(child, visitor));
}

function isEnvContainerExpression(
  expr: ts.Expression,
  sourceFile: ts.SourceFile
): boolean {
  const text = expr.getText(sourceFile);
  return text === 'process.env' || text === 'import.meta.env';
}

function extractEnvKeysFromFile(
  absolutePath: string,
  relativePath: string,
  content: string
): EnvCodeReference[] {
  const refs: EnvCodeReference[] = [];
  if (!content.includes('process.env') && !content.includes('import.meta.env')) {
    return refs;
  }

  const scriptKind = relativePath.endsWith('.tsx')
    ? ts.ScriptKind.TSX
    : relativePath.endsWith('.jsx')
      ? ts.ScriptKind.JSX
      : relativePath.endsWith('.ts')
        ? ts.ScriptKind.TS
        : ts.ScriptKind.JS;

  const sourceFile = ts.createSourceFile(
    absolutePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    scriptKind
  );
  const lines = content.split(/\r?\n/);

  const recordRef = (key: string, node: ts.Node): void => {
    if (!key || IGNORED_BUILTIN_KEYS.has(key) || !/^[A-Z0-9_]+$/i.test(key)) {
      return;
    }
    const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
    const line = pos.line + 1;
    refs.push({
      key,
      filePath: relativePath,
      line,
      snippet: (lines[line - 1] ?? '').trim(),
    });
  };

  walkAst(sourceFile, (node) => {
    if (
      ts.isPropertyAccessExpression(node) &&
      isEnvContainerExpression(node.expression, sourceFile)
    ) {
      recordRef(node.name.text, node);
      return;
    }

    if (
      ts.isElementAccessExpression(node) &&
      isEnvContainerExpression(node.expression, sourceFile) &&
      ts.isStringLiteral(node.argumentExpression)
    ) {
      recordRef(node.argumentExpression.text, node);
      return;
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer &&
      isEnvContainerExpression(node.initializer, sourceFile)
    ) {
      for (const element of node.name.elements) {
        if (ts.isIdentifier(element.propertyName ?? element.name)) {
          const propNode = element.propertyName ?? element.name;
          if (ts.isIdentifier(propNode)) {
            recordRef(propNode.text, element);
          }
        }
      }
    }
  });

  return refs;
}

/** Recursively scans TS/JS files in `rootDir` for `process.env.*` and `import.meta.env.*` references. */
export function scanCodeEnvReferences(
  rootDir: string,
  ignorePaths: readonly string[] = []
): { references: EnvCodeReference[]; filesScanned: number } {
  const references: EnvCodeReference[] = [];
  let filesScanned = 0;

  const visit = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }

    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry)) {
        continue;
      }
      const fullPath = join(dir, entry);
      const relPath = relative(rootDir, fullPath).replace(/\\/g, '/');
      if (
        ignorePaths.some(
          (p) => relPath === p || relPath.startsWith(`${p}/`) || relPath.includes(p)
        )
      ) {
        continue;
      }

      let isDir = false;
      try {
        isDir = statSync(fullPath).isDirectory();
      } catch {
        continue;
      }

      if (isDir) {
        visit(fullPath);
        continue;
      }

      const ext = extname(entry).toLowerCase();
      if (
        !SOURCE_EXTS.has(ext) ||
        entry.endsWith('.d.ts') ||
        /\.(test|spec)\.[jt]sx?$/i.test(entry)
      ) {
        continue;
      }

      filesScanned++;
      try {
        const content = readFileSync(fullPath, 'utf8');
        references.push(...extractEnvKeysFromFile(fullPath, relPath, content));
      } catch {
        continue;
      }
    }
  };

  visit(rootDir);
  return { references, filesScanned };
}
