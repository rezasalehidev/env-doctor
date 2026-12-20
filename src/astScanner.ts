import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative } from 'node:path';
import * as ts from 'typescript';
import type { EnvCodeReference, EnvCodeSource } from './types.js';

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
const VALID_ENV_KEY_PATTERN = /^[A-Z0-9_]+$/i;
const IGNORE_DIRECTIVE_PATTERN = /(?:env-doctor-ignore|envdoc-ignore)/i;

function walkAst(node: ts.Node, visitor: (current: ts.Node) => void): void {
  visitor(node);
  ts.forEachChild(node, (child) => walkAst(child, visitor));
}

function getEnvContainerSource(
  expr: ts.Expression,
  sourceFile: ts.SourceFile
): EnvCodeSource | null {
  const text = expr.getText(sourceFile);
  if (text === 'process.env') return 'process.env';
  if (text === 'import.meta.env') return 'import.meta.env';
  return null;
}

function unwrapExpression(expr: ts.Expression): ts.Expression {
  let current = expr;
  while (
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isParenthesizedExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

function isDefineEnvCallee(expr: ts.Expression): boolean {
  const unwrapped = unwrapExpression(expr);
  if (ts.isIdentifier(unwrapped)) {
    return unwrapped.text === 'defineEnv';
  }
  if (ts.isPropertyAccessExpression(unwrapped)) {
    return unwrapped.name.text === 'defineEnv';
  }
  return false;
}

function collectObjectLiterals(
  sourceFile: ts.SourceFile
): Map<string, ts.ObjectLiteralExpression> {
  const objects = new Map<string, ts.ObjectLiteralExpression>();
  walkAst(sourceFile, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer
    ) {
      const unwrapped = unwrapExpression(node.initializer);
      if (ts.isObjectLiteralExpression(unwrapped)) {
        objects.set(node.name.text, unwrapped);
      }
    }
  });
  return objects;
}

function isPureCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    trimmed.startsWith('*')
  );
}

function hasIgnoreDirective(lines: readonly string[], line: number): boolean {
  const currentLine = lines[line - 1] ?? '';
  if (IGNORE_DIRECTIVE_PATTERN.test(currentLine)) {
    return true;
  }
  const prevLine = line >= 2 ? (lines[line - 2] ?? '') : '';
  return isPureCommentLine(prevLine) && IGNORE_DIRECTIVE_PATTERN.test(prevLine);
}

function resolveScriptKind(relativePath: string): ts.ScriptKind {
  if (relativePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (relativePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (relativePath.endsWith('.ts')) return ts.ScriptKind.TS;
  return ts.ScriptKind.JS;
}

function getPropertyKeyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
    return name.text;
  }
  return null;
}

function extractEnvKeysFromFile(
  absolutePath: string,
  relativePath: string,
  content: string
): EnvCodeReference[] {
  if (
    !content.includes('process.env') &&
    !content.includes('import.meta.env') &&
    !content.includes('defineEnv')
  ) {
    return [];
  }

  const refs: EnvCodeReference[] = [];
  const sourceFile = ts.createSourceFile(
    absolutePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    resolveScriptKind(relativePath)
  );
  const lines = content.split(/\r?\n/);
  const objectLiterals = content.includes('defineEnv')
    ? collectObjectLiterals(sourceFile)
    : new Map<string, ts.ObjectLiteralExpression>();

  const recordRef = (
    key: string,
    node: ts.Node,
    source: EnvCodeSource
  ): void => {
    if (
      !key ||
      IGNORED_BUILTIN_KEYS.has(key) ||
      !VALID_ENV_KEY_PATTERN.test(key)
    ) {
      return;
    }
    const pos = sourceFile.getLineAndCharacterOfPosition(
      node.getStart(sourceFile)
    );
    const line = pos.line + 1;
    if (hasIgnoreDirective(lines, line)) {
      return;
    }
    refs.push({
      key,
      filePath: relativePath,
      line,
      snippet: (lines[line - 1] ?? '').trim(),
      source,
    });
  };

  walkAst(sourceFile, (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      const source = getEnvContainerSource(node.expression, sourceFile);
      if (source) {
        recordRef(node.name.text, node, source);
      }
      return;
    }

    if (
      ts.isElementAccessExpression(node) &&
      ts.isStringLiteral(node.argumentExpression)
    ) {
      const source = getEnvContainerSource(node.expression, sourceFile);
      if (source) {
        recordRef(node.argumentExpression.text, node, source);
      }
      return;
    }

    if (
      ts.isVariableDeclaration(node) &&
      ts.isObjectBindingPattern(node.name) &&
      node.initializer
    ) {
      const source = getEnvContainerSource(node.initializer, sourceFile);
      if (source) {
        for (const element of node.name.elements) {
          const propNode = element.propertyName ?? element.name;
          if (ts.isIdentifier(propNode)) {
            recordRef(propNode.text, element, source);
          }
        }
      }
      return;
    }

    if (
      ts.isCallExpression(node) &&
      isDefineEnvCallee(node.expression) &&
      node.arguments.length > 0
    ) {
      const firstArg = unwrapExpression(node.arguments[0]!);
      const schemaObj = ts.isObjectLiteralExpression(firstArg)
        ? firstArg
        : ts.isIdentifier(firstArg)
          ? objectLiterals.get(firstArg.text)
          : undefined;

      if (!schemaObj) {
        return;
      }

      for (const prop of schemaObj.properties) {
        if (ts.isPropertyAssignment(prop)) {
          const key = getPropertyKeyName(prop.name);
          if (key) {
            recordRef(key, prop, 'defineEnv');
          }
        } else if (ts.isShorthandPropertyAssignment(prop)) {
          recordRef(prop.name.text, prop, 'defineEnv');
        }
      }
    }
  });

  return refs;
}

/**
 * Recursively scans TS/JS files in `rootDir` for `process.env.*`,
 * `import.meta.env.*`, and `defineEnv({ ... })` references.
 */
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
          (p) =>
            relPath === p || relPath.startsWith(`${p}/`) || relPath.includes(p)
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
