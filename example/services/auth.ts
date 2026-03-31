/**
 * Example: a service that logs internally.
 * When a test imports this, the logger calls produce noise
 * unless they're mocked.
 */

import { getConfig } from './config';

const logger = {
  info: (msg: string) => console.log(`[AuthService] ${msg}`),
  warn: (msg: string) => console.warn(`[AuthService] ${msg}`),
  error: (msg: string) => console.error(`[AuthService] ${msg}`),
};

export class AuthService {
  constructor() {
    // This runs when any test instantiates AuthService,
    // producing noise even if the test doesn't care about auth
    logger.info('Initializing AuthService');
    console.log('[AuthService] Loading config...');
    const config = getConfig();
    logger.info(`Config loaded, timeout=${config.timeout}`);
  }

  async authenticate(email: string, password: string): Promise<boolean> {
    logger.info(`Attempting auth for ${email}`);
    try {
      // ... auth logic
      logger.info('Auth successful');
      return true;
    } catch (err) {
      logger.error(`Auth failed: ${err}`);
      console.error(err);
      return false;
    }
  }
}
