/**
 * logger-mock-generator
 * =====================
 * Scans a test file's imports recursively to find console.log/warn/error calls
 * and custom logger usage, then generates ready-to-paste vi.mock() blocks.
 *
 * THE PROBLEM:
 * The hardest part of silencing test output isn't writing the mocks — it's
 * FINDING where the mocks need to go. A test file imports serviceA, which
 * imports serviceB, which has a logger that fires during initialization.
 * Unless you mock the logger in serviceB (or mock serviceB itself), you
 * get noise. Tracing these chains manually is tedious and error-prone.
 *
 * WHAT THIS TOOL DOES:
 * 1. Takes a test file path as input
 * 2. Parses its imports using TypeScript's compiler API
 * 3. Recursively walks the import graph (skipping node_modules by default)
 * 4. At each file, scans the AST for console.log/warn/error calls and
 *    common logger patterns (logger.info, log.debug, etc.)
 * 5. For each file that contains logger calls, generates a vi.mock() block
 * 6. Outputs ready-to-copy code that you can paste at the top of your test
 *
 * WHAT IT CATCHES (static analysis — about 80% of real cases):
 * - Direct console.log/warn/error/info/debug calls
 * - Method calls on objects named logger/log/Logger
 * - Calls to functions named log/warn/error/debug/info
 *
 * WHAT IT DOESN'T CATCH (dynamic — the other 20%):
 * - Loggers created dynamically at runtime (const log = createLogger())
 * - Conditional logging (if (DEBUG) console.log(...))
 * - Logging inside node_modules dependencies
 * - Logging inside eval() or new Function()
 *
 * For the dynamic cases, use test-noise-auditor to detect them at runtime.
 *
 * USAGE:
 *   npx tsx src/generator.ts path/to/myService.test.ts
 *   npx tsx src/generator.ts path/to/myService.test.ts --ignore "node_modules,dist"
 *   npx tsx src/generator.ts path/to/myService.test.ts --output mocks.ts
 */

import * as ts from 'typescript';
import * as fs from 'node:fs';
import * as path from 'node:path';

// ─────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────

/** A detected logger call site */
interface LoggerCallSite {
  /** The file containing the call */
  filepath: string;
  /** Line number in the file */
  line: number;
  /** The expression (e.g., "console.log", "logger.info") */
  expression: string;
  /** The kind of logger */
  kind: 'console' | 'named-logger' | 'function-call';
}

/** A file that contains logger calls and needs mocking */
interface NoisyImport {
  /** Absolute path to the file */
  filepath: string;
  /** Import path as it appears in the test file (relative) */
  importPath: string;
  /** All logger calls found in this file */
  callSites: LoggerCallSite[];
  /** How this file relates to the test: 'direct' or 'transitive' */
  depth: 'direct' | 'transitive';
}

/** Result of analyzing a test file */
interface AnalysisResult {
  /** The test file that was analyzed */
  testFile: string;
  /** All noisy imports found */
  noisyImports: NoisyImport[];
  /** Generated vi.mock() code, ready to paste */
  mockCode: string;
  /** Files that were visited during analysis */
  visitedFiles: string[];
}

// ─────────────────────────────────────────────────────────
// AST ANALYSIS
// ─────────────────────────────────────────────────────────

/**
 * Known logger method names. If we see a property access like
 * `something.log()` or `something.warn()`, and the method name
 * is in this set, we flag it as a potential logger call.
 */
const LOGGER_METHODS = new Set([
  'log', 'warn', 'error', 'info', 'debug', 'trace', 'verbose',
]);

/**
 * Known logger object names. If we see `logger.info()` or
 * `log.debug()`, and the object name matches, we flag it.
 */
const LOGGER_OBJECT_NAMES = new Set([
  'logger', 'log', 'Logger', 'LOG', 'LOGGER',
  'console', // console.log is the most common case
]);

/**
 * Scan a TypeScript/JavaScript AST for logger call sites.
 *
 * We look for three patterns:
 *
 * 1. console.log/warn/error/info/debug(...)
 *    AST: CallExpression -> PropertyAccessExpression -> "console" + method
 *
 * 2. logger.info/debug/warn/error(...)
 *    AST: CallExpression -> PropertyAccessExpression -> logger-like name + method
 *
 * 3. Standalone function calls: log(...), warn(...), error(...)
 *    AST: CallExpression -> Identifier matching LOGGER_METHODS
 *    (This catches cases like `import { log } from './logger'; log(...)`)
 */
function findLoggerCalls(
  sourceFile: ts.SourceFile,
  filepath: string
): LoggerCallSite[] {
  const calls: LoggerCallSite[] = [];

  function visit(node: ts.Node): void {
    // Pattern: someObject.someMethod(...)
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression)
    ) {
      const propAccess = node.expression;
      const methodName = propAccess.name.text;

      // Check if the method name is a known logger method
      if (LOGGER_METHODS.has(methodName)) {
        let objectName = '';

        // Get the object name (e.g., "console" in console.log)
        if (ts.isIdentifier(propAccess.expression)) {
          objectName = propAccess.expression.text;
        }

        // Pattern 1: console.log/warn/error
        if (objectName === 'console') {
          const { line } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart()
          );
          calls.push({
            filepath,
            line: line + 1,
            expression: `console.${methodName}`,
            kind: 'console',
          });
        }
        // Pattern 2: logger.info, log.debug, etc.
        else if (
          LOGGER_OBJECT_NAMES.has(objectName) ||
          objectName.toLowerCase().includes('log')
        ) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(
            node.getStart()
          );
          calls.push({
            filepath,
            line: line + 1,
            expression: `${objectName}.${methodName}`,
            kind: 'named-logger',
          });
        }
      }
    }

    // Pattern 3: standalone log(), warn(), error() calls
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression)
    ) {
      const funcName = node.expression.text;
      if (LOGGER_METHODS.has(funcName)) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(
          node.getStart()
        );
        calls.push({
          filepath,
          line: line + 1,
          expression: funcName,
          kind: 'function-call',
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return calls;
}

/**
 * Extract import paths from a TypeScript/JavaScript source file.
 * Returns both static imports and dynamic imports.
 *
 * Handles:
 * - import { foo } from './bar'
 * - import * as bar from './bar'
 * - import bar from './bar'
 * - const bar = require('./bar')
 * - const bar = await import('./bar')
 */
function extractImports(sourceFile: ts.SourceFile): string[] {
  const imports: string[] = [];

  function visit(node: ts.Node): void {
    // Static imports: import ... from '...'
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    }

    // Dynamic imports: import('...')
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push(node.arguments[0].text);
    }

    // require('...')
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      imports.push(node.arguments[0].text);
    }

    // export ... from '...'
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      imports.push(node.moduleSpecifier.text);
    }

    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return imports;
}

// ─────────────────────────────────────────────────────────
// IMPORT RESOLUTION
// ─────────────────────────────────────────────────────────

/**
 * Try to resolve an import specifier to an actual file path.
 *
 * Given an import like './services/auth' from a file at
 * '/project/src/tests/auth.test.ts', this resolves to
 * '/project/src/services/auth.ts' (or .tsx, .js, .jsx, /index.ts).
 */
function resolveImportPath(
  importSpecifier: string,
  fromFile: string
): string | null {
  // Skip non-relative imports (npm packages)
  if (!importSpecifier.startsWith('.') && !importSpecifier.startsWith('/')) {
    return null;
  }

  const dir = path.dirname(fromFile);
  const basePath = path.resolve(dir, importSpecifier);

  // Try common extensions
  const extensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.mjs'];

  // Try exact path first
  for (const ext of extensions) {
    const fullPath = basePath + ext;
    if (fs.existsSync(fullPath)) return fullPath;
  }

  // Try as a directory with index file
  for (const ext of extensions) {
    const indexPath = path.join(basePath, `index${ext}`);
    if (fs.existsSync(indexPath)) return indexPath;
  }

  // Try the exact path (maybe it already has an extension)
  if (fs.existsSync(basePath)) {
    const stat = fs.statSync(basePath);
    if (stat.isFile()) return basePath;
    if (stat.isDirectory()) {
      for (const ext of extensions) {
        const indexPath = path.join(basePath, `index${ext}`);
        if (fs.existsSync(indexPath)) return indexPath;
      }
    }
  }

  return null;
}

// ─────────────────────────────────────────────────────────
// RECURSIVE ANALYSIS
// ─────────────────────────────────────────────────────────

/**
 * Analyze a test file and its entire import tree for logger calls.
 *
 * This is the main analysis function. It:
 * 1. Parses the test file
 * 2. Extracts all imports
 * 3. For each import, resolves it to a file path
 * 4. Scans that file for logger calls
 * 5. Recursively follows THAT file's imports (up to a depth limit)
 * 6. Returns all files that contain logger calls
 */
export function analyzeTestFile(
  testFilePath: string,
  options: {
    /** Patterns to skip when resolving imports */
    ignorePatterns?: string[];
    /** Maximum import depth to follow (default: 5) */
    maxDepth?: number;
  } = {}
): AnalysisResult {
  const absolutePath = path.resolve(testFilePath);
  const ignorePatterns = options.ignorePatterns || ['node_modules', 'dist', '.d.ts'];
  const maxDepth = options.maxDepth || 5;

  /** Track visited files to avoid circular imports */
  const visited = new Set<string>();
  /** All noisy imports found */
  const noisyImports: NoisyImport[] = [];

  /**
   * Recursively walk the import tree of a file.
   * @param filepath - absolute path to the file to analyze
   * @param depth - how deep we are in the import chain
   * @param fromTestFile - the original test file (for computing relative import paths)
   */
  function walk(filepath: string, depth: number, fromTestFile: string): void {
    // Guard: don't revisit files or go too deep
    if (visited.has(filepath)) return;
    if (depth > maxDepth) return;

    // Guard: skip files matching ignore patterns
    if (ignorePatterns.some((p) => filepath.includes(p))) return;

    // Guard: make sure the file exists and is readable
    if (!fs.existsSync(filepath)) return;

    visited.add(filepath);

    // Parse the file with TypeScript's compiler
    const content = fs.readFileSync(filepath, 'utf8');
    const sourceFile = ts.createSourceFile(
      filepath,
      content,
      ts.ScriptTarget.Latest,
      true, // setParentNodes - needed for proper AST traversal
      filepath.endsWith('.tsx') || filepath.endsWith('.jsx')
        ? ts.ScriptKind.TSX
        : ts.ScriptKind.TS
    );

    // Skip the test file itself — we're only interested in its dependencies
    if (filepath !== absolutePath) {
      // Scan for logger calls in this dependency
      const calls = findLoggerCalls(sourceFile, filepath);

      if (calls.length > 0) {
        // Compute the import path relative to the test file's directory
        const testDir = path.dirname(absolutePath);
        let importPath = path.relative(testDir, filepath);

        // Ensure it starts with ./ for relative imports
        if (!importPath.startsWith('.')) {
          importPath = './' + importPath;
        }
        // Strip the extension (TypeScript imports don't include it)
        importPath = importPath.replace(/\.(ts|tsx|js|jsx|mts|mjs)$/, '');
        // Also strip /index suffix
        importPath = importPath.replace(/\/index$/, '');

        noisyImports.push({
          filepath,
          importPath,
          callSites: calls,
          depth: depth === 1 ? 'direct' : 'transitive',
        });
      }
    }

    // Extract imports and recursively walk them
    const imports = extractImports(sourceFile);
    for (const imp of imports) {
      const resolved = resolveImportPath(imp, filepath);
      if (resolved) {
        walk(resolved, depth + 1, fromTestFile);
      }
    }
  }

  // Start the walk from the test file
  walk(absolutePath, 0, absolutePath);

  // Generate the mock code
  const mockCode = generateMockCode(noisyImports, absolutePath);

  return {
    testFile: absolutePath,
    noisyImports,
    mockCode,
    visitedFiles: [...visited],
  };
}

// ─────────────────────────────────────────────────────────
// MOCK CODE GENERATION
// ─────────────────────────────────────────────────────────

/**
 * Generate ready-to-paste vi.mock() blocks for all noisy imports.
 *
 * The generated code handles two strategies:
 *
 * 1. For files with only console.* calls:
 *    Generate a setup block that spies on console methods.
 *    This is simpler and doesn't require per-module mocking.
 *
 * 2. For files with custom loggers (logger.info, log.debug):
 *    Generate a vi.mock() block that replaces the module's exports
 *    with silenced versions.
 */
function generateMockCode(
  noisyImports: NoisyImport[],
  testFilePath: string
): string {
  if (noisyImports.length === 0) {
    return '// No noisy imports detected. This test file is clean! ✨';
  }

  const lines: string[] = [];
  lines.push('// ─── Auto-generated by logger-mock-generator ───');
  lines.push('// Paste this at the top of your test file, after the vitest imports.');
  lines.push('// Review each mock to make sure it doesn\'t break test assertions.');
  lines.push('');

  // Check if we need console silencing
  const hasConsoleCalls = noisyImports.some((imp) =>
    imp.callSites.some((c) => c.kind === 'console')
  );

  // Check if we need module-level mocking
  const modulesWithLoggers = noisyImports.filter((imp) =>
    imp.callSites.some((c) => c.kind === 'named-logger' || c.kind === 'function-call')
  );

  // Strategy 1: Console silencing (most common case)
  if (hasConsoleCalls) {
    lines.push('// ── Console silencing ──');
    lines.push('// These imports have direct console.log/warn/error calls.');
    lines.push('// We spy on console methods and suppress their output.');
    lines.push('// If you need to assert on logged output, use spies.log.mock.calls');
    lines.push('');
    lines.push('import { vi, beforeEach, afterEach } from \'vitest\';');
    lines.push('');
    lines.push('const consoleSpy = {');
    lines.push('  log: null as ReturnType<typeof vi.spyOn> | null,');
    lines.push('  warn: null as ReturnType<typeof vi.spyOn> | null,');
    lines.push('  error: null as ReturnType<typeof vi.spyOn> | null,');
    lines.push('};');
    lines.push('');
    lines.push('beforeEach(() => {');
    lines.push('  consoleSpy.log = vi.spyOn(console, \'log\').mockImplementation(() => {});');
    lines.push('  consoleSpy.warn = vi.spyOn(console, \'warn\').mockImplementation(() => {});');
    lines.push('  consoleSpy.error = vi.spyOn(console, \'error\').mockImplementation(() => {});');
    lines.push('});');
    lines.push('');
    lines.push('afterEach(() => {');
    lines.push('  consoleSpy.log?.mockRestore();');
    lines.push('  consoleSpy.warn?.mockRestore();');
    lines.push('  consoleSpy.error?.mockRestore();');
    lines.push('});');
    lines.push('');

    // Comment listing which files triggered this
    lines.push('// Console calls detected in:');
    for (const imp of noisyImports.filter((i) =>
      i.callSites.some((c) => c.kind === 'console')
    )) {
      const consoleCalls = imp.callSites.filter((c) => c.kind === 'console');
      lines.push(
        `//   ${imp.importPath} (${consoleCalls.length} calls: ${[...new Set(consoleCalls.map((c) => c.expression))].join(', ')})`
      );
    }
    lines.push('');
  }

  // Strategy 2: Module-level mocking for custom loggers
  if (modulesWithLoggers.length > 0) {
    lines.push('// ── Module-level mocks ──');
    lines.push('// These imports use custom logger objects (logger.info, log.debug, etc.).');
    lines.push('// We mock the entire module to silence them.');
    lines.push('');

    for (const imp of modulesWithLoggers) {
      const loggerCalls = imp.callSites.filter(
        (c) => c.kind === 'named-logger' || c.kind === 'function-call'
      );
      const uniqueExpressions = [...new Set(loggerCalls.map((c) => c.expression))];

      lines.push(`// ${imp.importPath}`);
      lines.push(`// Found: ${uniqueExpressions.join(', ')}`);
      lines.push(`// Depth: ${imp.depth} import`);
      lines.push(`vi.mock('${imp.importPath}', async (importOriginal) => {`);
      lines.push(`  const actual = await importOriginal();`);
      lines.push(`  return {`);
      lines.push(`    ...actual,`);

      // For each unique logger object, create a mock
      const loggerObjects = new Set(
        loggerCalls
          .filter((c) => c.kind === 'named-logger')
          .map((c) => c.expression.split('.')[0])
      );

      for (const obj of loggerObjects) {
        lines.push(`    ${obj}: {`);
        for (const method of LOGGER_METHODS) {
          lines.push(`      ${method}: vi.fn(),`);
        }
        lines.push(`    },`);
      }

      // For standalone function calls, mock them directly
      const standaloneLoggers = loggerCalls.filter(
        (c) => c.kind === 'function-call'
      );
      for (const call of standaloneLoggers) {
        lines.push(`    ${call.expression}: vi.fn(),`);
      }

      lines.push(`  };`);
      lines.push(`});`);
      lines.push('');
    }
  }

  lines.push('// ─── End auto-generated mocks ───');

  return lines.join('\n');
}

// ─────────────────────────────────────────────────────────
// CLI ENTRY POINT
// ─────────────────────────────────────────────────────────

function printReport(result: AnalysisResult): void {
  console.log(`\n🔍 Logger Mock Generator`);
  console.log(`   Test file: ${result.testFile}`);
  console.log(`   Files scanned: ${result.visitedFiles.length}`);
  console.log(`   Noisy imports found: ${result.noisyImports.length}`);

  if (result.noisyImports.length > 0) {
    console.log('\n   Noisy imports:');
    for (const imp of result.noisyImports) {
      const shortPath = imp.filepath.replace(process.cwd() + '/', '');
      console.log(
        `     ${imp.depth === 'direct' ? '→' : '↳'} ${shortPath} (${imp.callSites.length} logger calls)`
      );
      for (const call of imp.callSites.slice(0, 3)) {
        console.log(`       L${call.line}: ${call.expression}()`);
      }
      if (imp.callSites.length > 3) {
        console.log(
          `       ... and ${imp.callSites.length - 3} more`
        );
      }
    }

    console.log('\n─── Generated mock code ───\n');
    console.log(result.mockCode);
    console.log('');
  } else {
    console.log('\n   ✨ No noisy imports found! This test file is clean.');
  }
}

// Parse CLI args and run
if (process.argv[1]?.includes('generator')) {
  const args = process.argv.slice(2);
  let testFile = '';
  let outputFile = '';
  const ignorePatterns: string[] = ['node_modules', 'dist', '.d.ts'];

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--ignore':
        ignorePatterns.push(...args[++i].split(','));
        break;
      case '--output':
      case '-o':
        outputFile = args[++i];
        break;
      case '--help':
      case '-h':
        console.log(`
Usage: npx tsx src/generator.ts <test-file> [options]

Arguments:
  test-file          Path to the test file to analyze

Options:
  --ignore <patterns>  Comma-separated patterns to skip (default: node_modules,dist,.d.ts)
  --output <file>      Write generated mocks to a file instead of stdout
  -h, --help           Show this help

Examples:
  npx tsx src/generator.ts src/services/auth.test.ts
  npx tsx src/generator.ts src/services/auth.test.ts --ignore "node_modules,dist,__mocks__"
  npx tsx src/generator.ts src/services/auth.test.ts --output auth-mocks.ts
        `);
        process.exit(0);
        break;
      default:
        if (!args[i].startsWith('-')) {
          testFile = args[i];
        }
    }
  }

  if (!testFile) {
    console.error('Error: Please provide a test file path.');
    console.error('Usage: npx tsx src/generator.ts <test-file>');
    process.exit(1);
  }

  if (!fs.existsSync(testFile)) {
    console.error(`Error: File not found: ${testFile}`);
    process.exit(1);
  }

  const result = analyzeTestFile(testFile, { ignorePatterns });
  printReport(result);

  if (outputFile) {
    fs.writeFileSync(outputFile, result.mockCode, 'utf8');
    console.log(`Mock code written to ${outputFile}`);
  }
}
