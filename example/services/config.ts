/**
 * Example: a transitive dependency that also logs.
 * The test file doesn't import this directly, but auth.ts does.
 * The generator should find this through the import chain.
 */

export interface Config {
  timeout: number;
  retries: number;
}

export function getConfig(): Config {
  console.log('[Config] Reading configuration...');
  console.log('[Config] Environment: test');

  // Simulate reading config
  const config: Config = {
    timeout: 5000,
    retries: 3,
  };

  console.log(`[Config] Loaded: timeout=${config.timeout}, retries=${config.retries}`);
  return config;
}
