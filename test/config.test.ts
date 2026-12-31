import { describe, expect, it } from 'vitest';

import {
  DEFAULT_DISCOVER_TIMEOUT_MS,
  DEFAULT_WEB_API_TIMEOUT_MS,
  FUNCTION_TIMEOUT_MS,
  MAX_BUDGET_MS,
  REPLY_MARGIN_MS,
  loadConfig,
} from '../src/config.js';

const HOST = { WEB_API_HOSTNAME: 'web.example' };

describe('loadConfig', () => {
  it('reads the web API host name and defaults each budget', () => {
    expect(loadConfig({ WEB_API_HOSTNAME: ' web.example ' })).toEqual({
      webApiHostname: 'web.example',
      webApiTimeoutMs: DEFAULT_WEB_API_TIMEOUT_MS,
      discoverTimeoutMs: DEFAULT_DISCOVER_TIMEOUT_MS,
    });
    expect(DEFAULT_WEB_API_TIMEOUT_MS).toBe(1500);
    expect(DEFAULT_DISCOVER_TIMEOUT_MS).toBe(5000);
    expect(FUNCTION_TIMEOUT_MS).toBe(6000);
  });

  it('keeps a margin before the function timeout', () => {
    expect(REPLY_MARGIN_MS).toBeGreaterThan(0);
    expect(MAX_BUDGET_MS).toBe(FUNCTION_TIMEOUT_MS - REPLY_MARGIN_MS);
    expect(DEFAULT_DISCOVER_TIMEOUT_MS).toBeLessThanOrEqual(MAX_BUDGET_MS);
    expect(DEFAULT_WEB_API_TIMEOUT_MS).toBeLessThanOrEqual(MAX_BUDGET_MS);
  });

  it.each(['WEB_API_TIMEOUT_MS', 'WEB_API_DISCOVER_TIMEOUT_MS'])(
    'treats an empty %s as unset',
    (name) => {
      expect(loadConfig({ ...HOST, [name]: '' })).toEqual(loadConfig(HOST));
    },
  );

  it('takes the command budget from WEB_API_TIMEOUT_MS', () => {
    expect(loadConfig({ ...HOST, WEB_API_TIMEOUT_MS: '900' })).toMatchObject({
      webApiTimeoutMs: 900,
      discoverTimeoutMs: DEFAULT_DISCOVER_TIMEOUT_MS,
    });
  });

  it('takes the Discover budget from WEB_API_DISCOVER_TIMEOUT_MS', () => {
    expect(
      loadConfig({ ...HOST, WEB_API_DISCOVER_TIMEOUT_MS: '4000' }),
    ).toMatchObject({
      webApiTimeoutMs: DEFAULT_WEB_API_TIMEOUT_MS,
      discoverTimeoutMs: 4000,
    });
  });

  it.each(['WEB_API_TIMEOUT_MS', 'WEB_API_DISCOVER_TIMEOUT_MS'])(
    'accepts %s up to the margin before the function timeout',
    (name) => {
      expect(() =>
        loadConfig({ ...HOST, [name]: String(MAX_BUDGET_MS) }),
      ).not.toThrow();
    },
  );

  describe.each(['WEB_API_TIMEOUT_MS', 'WEB_API_DISCOVER_TIMEOUT_MS'])(
    '%s',
    (name) => {
      it.each(['0', '-5', '1.5', 'abc', '1e400'])('rejects %j', (value) => {
        expect(() => loadConfig({ ...HOST, [name]: value })).toThrow(
          `${name} must be a positive whole number of milliseconds`,
        );
      });

      it('rejects a budget that leaves no time to reply', () => {
        const value = String(MAX_BUDGET_MS + 1);
        expect(() => loadConfig({ ...HOST, [name]: value })).toThrow(
          `${name} must be at most 5500 ms, to reply before the 6000 ms function timeout`,
        );
      });
    },
  );

  it.each([
    'web.example',
    'web.example:8443',
    '127.0.0.1:1234',
    'a-b.c-d.example',
  ])('accepts the host %j', (value) => {
    expect(loadConfig({ WEB_API_HOSTNAME: value }).webApiHostname).toBe(value);
  });

  it.each([
    'web.example/api',
    'user@web.example',
    'https://web.example',
    'web.example:0',
    'web.example:65536',
    'web.example:',
    'web example',
    '-web.example',
    'web.example?x=1',
  ])('rejects the host %j', (value) => {
    expect(() => loadConfig({ WEB_API_HOSTNAME: value })).toThrow(
      'WEB_API_HOSTNAME must be a host name, optionally with :port, and nothing else',
    );
  });

  it('does not quote a rejected value in its error', () => {
    const secret = 'web.example/test-secret-value';
    expect(() => loadConfig({ WEB_API_HOSTNAME: secret })).toThrow(
      expect.not.objectContaining({
        message: expect.stringContaining('test-secret-value') as unknown,
      }) as Error,
    );
    expect(() =>
      loadConfig({ ...HOST, WEB_API_TIMEOUT_MS: 'test-secret-value' }),
    ).toThrow(
      expect.not.objectContaining({
        message: expect.stringContaining('test-secret-value') as unknown,
      }) as Error,
    );
  });

  it.each([undefined, '', '  '])('requires WEB_API_HOSTNAME (%j)', (value) => {
    expect(() => loadConfig({ WEB_API_HOSTNAME: value })).toThrow(
      'WEB_API_HOSTNAME is not set',
    );
  });
});
