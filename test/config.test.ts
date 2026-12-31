import { describe, expect, it } from 'vitest';

import {
  DEFAULT_WEB_API_TIMEOUT_MS as LAMBDA_BRIDGE_HTTP_TIMEOUT_MS,
  loadConfig,
} from '../src/config.js';

describe('loadConfig', () => {
  it('reads the web API host name and defaults the timeout to the budget', () => {
    expect(loadConfig({ WEB_API_HOSTNAME: ' web.example ' })).toEqual({
      webApiHostname: 'web.example',
      webApiTimeoutMs: LAMBDA_BRIDGE_HTTP_TIMEOUT_MS,
    });
    expect(LAMBDA_BRIDGE_HTTP_TIMEOUT_MS).toBe(1500);
  });

  it('treats an empty timeout as unset', () => {
    expect(
      loadConfig({ WEB_API_HOSTNAME: 'web.example', WEB_API_TIMEOUT_MS: '' })
        .webApiTimeoutMs,
    ).toBe(LAMBDA_BRIDGE_HTTP_TIMEOUT_MS);
  });

  it('takes the timeout from WEB_API_TIMEOUT_MS', () => {
    expect(
      loadConfig({ WEB_API_HOSTNAME: 'web.example', WEB_API_TIMEOUT_MS: '900' })
        .webApiTimeoutMs,
    ).toBe(900);
  });

  it.each(['0', '-5', '1.5', 'abc', '1e400'])(
    'rejects the timeout %j',
    (value) => {
      expect(() =>
        loadConfig({
          WEB_API_HOSTNAME: 'web.example',
          WEB_API_TIMEOUT_MS: value,
        }),
      ).toThrow(
        `WEB_API_TIMEOUT_MS must be a positive whole number of milliseconds; got "${value}"`,
      );
    },
  );

  it.each([undefined, '', '  '])('requires WEB_API_HOSTNAME (%j)', (value) => {
    expect(() => loadConfig({ WEB_API_HOSTNAME: value })).toThrow(
      'WEB_API_HOSTNAME is not set',
    );
  });
});