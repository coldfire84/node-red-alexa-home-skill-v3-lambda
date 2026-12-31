import { afterEach, describe, expect, it, vi } from 'vitest';

describe('the Lambda entry point', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it('exports an async handler configured from the environment', async () => {
    vi.stubEnv('WEB_API_HOSTNAME', 'web.example');
    const entry = await import('../src/index.js');
    expect(entry.handler).toBeTypeOf('function');
  });

  it('fails at start-up when WEB_API_HOSTNAME is missing', async () => {
    vi.stubEnv('WEB_API_HOSTNAME', '');
    await expect(import('../src/index.js')).rejects.toThrow(
      'WEB_API_HOSTNAME is not set',
    );
  });
});
