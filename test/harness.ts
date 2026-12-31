import {
  DEFAULT_DISCOVER_TIMEOUT_MS,
  DEFAULT_WEB_API_TIMEOUT_MS,
} from '../src/config.js';
import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';
import type { Logger } from '../src/log.js';

import { TURN_ON } from './directives.js';
import type { Scenario } from './scenarios.js';
import { startWebStub, type RecordedRequest } from './web-stub.js';

export type Invoke = (event: unknown, hostname: string) => Promise<unknown>;

/** What a handler did: its reply as JSON on the wire, or the error it threw. */
export type Observed =
  { readonly reply: unknown } | { readonly rejected: Error };

/** The value as the Lambda runtime puts it on the wire (undefined is null). */
function onTheWire(value: unknown): unknown {
  return value === undefined ? null : JSON.parse(JSON.stringify(value));
}

/** Runs one scenario against a fresh stand-in web API. */
export async function run(
  invoke: Invoke,
  scenario: Scenario,
): Promise<{ observed: Observed; requests: readonly RecordedRequest[] }> {
  const stub = await startWebStub(scenario.web);
  try {
    const observed = await invoke(scenario.directive, stub.hostname).then(
      (value): Observed => ({ reply: onTheWire(value) }),
      (error: unknown): Observed => ({ rejected: error as Error }),
    );
    return { observed, requests: stub.requests };
  } finally {
    await stub.close();
  }
}

/** Generous: the first call loads the HTTP client and TLS, which is slow on a busy machine. */
export const WARM_UP_TIMEOUT_MS = 60_000;

/**
 * Makes one call so the HTTP client and TLS are loaded before the timed
 * scenarios run: their 1.5 s timeout must not include that one-off cost.
 */
export async function warmUp(invoke: Invoke): Promise<void> {
  const stub = await startWebStub({ kind: 'reply', status: 200, body: {} });
  try {
    await invoke(TURN_ON, stub.hostname);
  } finally {
    await stub.close();
  }
}

/** Invokes the TypeScript handler with the default budgets. */
export function invokeRewrite(
  event: unknown,
  hostname: string,
  log: Logger = () => undefined,
): Promise<unknown> {
  const handler = createHandler({
    config: {
      webApiHostname: hostname,
      webApiTimeoutMs: DEFAULT_WEB_API_TIMEOUT_MS,
      discoverTimeoutMs: DEFAULT_DISCOVER_TIMEOUT_MS,
    },
    log,
  });
  return handler(event as Directive);
}
