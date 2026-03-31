# logger-mock-generator

Scans a test file's import tree for `console.log/warn/error` calls and custom logger usage, then generates ready-to-paste `vi.mock()` blocks to silence them.

## The problem

The hardest part of silencing test output isn't writing the mocks. It's finding where the mocks need to go. Your test imports `serviceA`, which imports `serviceB`, which has a logger that fires during initialization. Unless you trace the entire import chain, you won't know where the noise is coming from.

## What it does

```bash
npx tsx src/generator.ts example/services/auth.test.ts
```

Output:
```
🔍 Logger Mock Generator
   Test file: /project/example/services/auth.test.ts
   Files scanned: 3
   Noisy imports found: 2

   Noisy imports:
     → services/auth.ts (5 logger calls)
       L14: logger.info()
       L15: console.log()
       L27: logger.info()
     ↳ services/config.ts (3 logger calls)
       L13: console.log()
       L14: console.log()
       L21: console.log()

─── Generated mock code ───

// ── Console silencing ──
import { vi, beforeEach, afterEach } from 'vitest';

const consoleSpy = { ... };

beforeEach(() => {
  consoleSpy.log = vi.spyOn(console, 'log').mockImplementation(() => {});
  ...
});

// ── Module-level mocks ──
vi.mock('./services/auth', async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    logger: { log: vi.fn(), warn: vi.fn(), error: vi.fn(), ... },
  };
});
```

## What it catches (static analysis, ~80%)

- Direct `console.log/warn/error/info/debug` calls
- Method calls on objects named `logger`, `log`, `Logger`
- Standalone function calls: `log()`, `warn()`, `error()`

## What it doesn't catch (~20%)

- Loggers created dynamically at runtime
- Conditional logging (`if (DEBUG) console.log(...)`)
- Logging inside `node_modules`

For the dynamic cases, use [test-noise-auditor](../test-noise-auditor) to detect them at runtime.

## Options

```
--ignore <patterns>  Comma-separated patterns to skip (default: node_modules,dist,.d.ts)
--output <file>      Write generated mocks to a file
--help               Show help
```
