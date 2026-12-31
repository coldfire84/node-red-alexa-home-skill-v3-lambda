import { describe, expect, it } from 'vitest';

import { loadConfig, type Environment } from '../src/config.js';
import type { Directive } from '../src/directive.js';
import { createHandler, type InvocationContext } from '../src/handler.js';
import type { LogEntry } from '../src/log.js';

import {
  ACCEPT_GRANT,
  DISCOVER,
  REPORT_STATE,
  TURN_ON,
  WEB_ENDPOINTS,
} from './directives.js';
import { startWebStub, type WebBehaviour } from './web-stub.js';

/*
 * The time budget for each request type: Discover waits up to
 * 5 s for the web API, everything else 1.5 s, and the function keeps a
 * margin so it replies before its own 6 s timeout.
 */

/** Timers fire a little late on a busy machine; never early. */
const LATE_TIMER_SLACK_MS = 150;

/** A Lambda context with this much time left in the invocation. */
function timeLeft(ms: number): InvocationContext {
  return { getRemainingTimeInMillis: () => ms };
}

interface Run {
  readonly reply: unknown;
  readonly entry: LogEntry | undefined;
  readonly requests: number;
}

async function invoke(
  directive: unknown,
  web: WebBehaviour,
  options: { env?: Environment; context?: InvocationContext } = {},
): Promise<Run> {
  const stub = await startWebStub(web);
  const entries: LogEntry[] = [];
  try {
    const handler = createHandler({
      config: loadConfig({ WEB_API_HOSTNAME: stub.hostname, ...options.env }),
      log: (entry) => entries.push(entry),
    });
    const reply = await handler(directive as Directive, options.context);
    return { reply, entry: entries[0], requests: stub.requests.length };
  } finally {
    await stub.close();
  }
}

function eventName(reply: unknown): unknown {
  return (reply as { event: { header: { name: string } } }).event.header.name;
}

function errorType(reply: unknown): unknown {
  return (reply as { event: { payload: { type?: string } } }).event.payload
    .type;
}

const HANG: WebBehaviour = { kind: 'hang' };

function answerAfter(delayMs: number, body: unknown): WebBehaviour {
  return { kind: 'reply', status: 200, body, delayMs };
}

describe('Discover', () => {
  it('waits longer than a command for the device list', async () => {
    const { reply } = await invoke(DISCOVER, answerAfter(3000, WEB_ENDPOINTS));
    expect(eventName(reply)).toBe('Discover.Response');
  });

  it('gives up after 5 s', async () => {
    const { reply, entry } = await invoke(
      DISCOVER,
      answerAfter(5500, WEB_ENDPOINTS),
    );
    expect(errorType(reply)).toBe('BRIDGE_UNREACHABLE');
    expect(entry).toMatchObject({ web: 'timeout' });
    expect(entry?.webMs).toBeGreaterThanOrEqual(4990);
    expect(entry?.totalMs).toBeLessThan(5000 + LATE_TIMER_SLACK_MS);
  });

  it('takes its budget from WEB_API_DISCOVER_TIMEOUT_MS', async () => {
    const { reply, entry } = await invoke(DISCOVER, HANG, {
      env: { WEB_API_DISCOVER_TIMEOUT_MS: '300' },
    });
    expect(errorType(reply)).toBe('BRIDGE_UNREACHABLE');
    expect(entry?.webMs).toBeGreaterThanOrEqual(290);
    expect(entry?.totalMs).toBeLessThan(300 + LATE_TIMER_SLACK_MS);
  });
});

describe('commands, ReportState and AcceptGrant', () => {
  it.concurrent.each([
    ['a command', TURN_ON],
    ['ReportState', REPORT_STATE],
    ['AcceptGrant', ACCEPT_GRANT],
  ])(
    'never wait longer than 1.5 s for %s, whatever the Discover budget',
    async (_name, directive) => {
      const { entry } = await invoke(directive, HANG, {
        env: { WEB_API_DISCOVER_TIMEOUT_MS: '5500' },
        context: timeLeft(6000),
      });
      expect(entry).toMatchObject({ web: 'timeout' });
      expect(entry?.webMs).toBeGreaterThanOrEqual(1490);
      expect(entry?.totalMs).toBeLessThan(1500 + LATE_TIMER_SLACK_MS);
    },
  );

  it('treat an answer after 1.5 s as no answer', async () => {
    const { reply } = await invoke(
      TURN_ON,
      answerAfter(1700, { event: { header: { name: 'Response' } } }),
    );
    expect(errorType(reply)).toBe('ENDPOINT_UNREACHABLE');
  });

  it('take their budget from WEB_API_TIMEOUT_MS', async () => {
    const { reply, entry } = await invoke(
      TURN_ON,
      answerAfter(500, { event: { header: { name: 'Response' } } }),
      { env: { WEB_API_TIMEOUT_MS: '300' } },
    );
    expect(errorType(reply)).toBe('ENDPOINT_UNREACHABLE');
    expect(entry?.webMs).toBeGreaterThanOrEqual(290);
    expect(entry?.totalMs).toBeLessThan(300 + LATE_TIMER_SLACK_MS);
  });
});

describe('the margin before the function timeout', () => {
  it('cuts a budget short to reply before the function is stopped', async () => {
    const { reply, entry } = await invoke(DISCOVER, HANG, {
      context: timeLeft(1000),
    });
    expect(errorType(reply)).toBe('BRIDGE_UNREACHABLE');
    expect(entry?.webMs).toBeGreaterThanOrEqual(490);
    expect(entry?.totalMs).toBeLessThan(500 + LATE_TIMER_SLACK_MS);
  });

  it('does not send a request when the margin is all that is left', async () => {
    const { reply, entry, requests } = await invoke(TURN_ON, HANG, {
      context: timeLeft(400),
    });
    expect(errorType(reply)).toBe('ENDPOINT_UNREACHABLE');
    expect(entry).toMatchObject({ web: 'timeout' });
    expect(requests).toBe(0);
  });
});
