/**
 * Example test file. Run the generator against this:
 *   npx tsx src/generator.ts example/services/auth.test.ts
 *
 * It should find:
 * 1. console.log/error calls in auth.ts (direct import)
 * 2. logger.info/warn/error calls in auth.ts (direct import)
 * 3. console.log calls in config.ts (transitive import via auth.ts)
 *
 * And generate vi.mock() blocks for both.
 */

import { describe, it, expect } from 'vitest';
import { AuthService } from './auth';

describe('AuthService', () => {
  it('should authenticate valid credentials', async () => {
    const service = new AuthService();
    const result = await service.authenticate('apex@example.com', 'password123');
    expect(result).toBe(true);
  });

  it('should reject invalid credentials', async () => {
    const service = new AuthService();
    const result = await service.authenticate('', '');
    expect(result).toBe(false);
  });
});
