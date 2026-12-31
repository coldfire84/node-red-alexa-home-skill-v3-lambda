import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';

import {
  ACCEPT_GRANT,
  DISCOVER,
  REPORT_STATE,
  TURN_ON,
  WEB_ENDPOINTS,
  WEB_STATE_PROPERTIES,
} from './directives.js';
import { startWebStub, type WebBehaviour, type WebStub } from './web-stub.js';

/*
 * The web API answers a command at once, with a 503 and the body exactly
 * {"error": "<reason>"}, when it knows the command cannot be delivered.
 * The handler answers Alexa with the error type that reason names, and
 * sends X-Relay-Start with each command so the web API can time the hop
 * from the handler to it.
 */

const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

/** A fixed time of day for X-Relay-Start, in epoch milliseconds. */
const STARTED_AT = 1_767_225_600_123;

async function withStub<T>(
  web: WebBehaviour,
  run: (stub: WebStub) => Promise<T>,
): Promise<T> {
  const stub = await startWebStub(web);
  try {
    return await run(stub);
  } finally {
    await stub.close();
  }
}

function handlerFor(stub: WebStub, wallClock: () => number = () => STARTED_AT) {
  return createHandler({
    config: {
      webApiHostname: stub.hostname,
      webApiTimeoutMs: 1500,
      discoverTimeoutMs: 1500,
    },
    log: () => undefined,
    wallClock,
  });
}

function earlyAnswer(error: unknown): WebBehaviour {
  return {
    kind: 'reply',
    status: 503,
    body: { error },
    contentType: 'application/json',
  };
}

interface ErrorReply {
  event: {
    header: Record<string, unknown>;
    endpoint?: unknown;
    payload: { type: string; message: string };
  };
}

describe('early answers to a command', () => {
  it.each([
    [
      'SERVICE',
      'INTERNAL_ERROR',
      'The service could not pass the command to Node-RED.',
    ],
    ['BRIDGE_UNREACHABLE', 'BRIDGE_UNREACHABLE', 'Node-RED is offline.'],
    [
      'ENDPOINT_UNREACHABLE',
      'ENDPOINT_UNREACHABLE',
      'The device is not available in Node-RED.',
    ],
  ])('%s answers %s', async (error, type, message) => {
    const reply = (await withStub(earlyAnswer(error), (stub) =>
      handlerFor(stub)(TURN_ON as unknown as Directive),
    )) as ErrorReply;
    const { header, endpoint } = TURN_ON.directive;
    expect(reply.event.header.messageId).toMatch(UUID);
    expect(reply.event.header.messageId).not.toBe(header.messageId);
    expect(reply).toEqual({
      event: {
        header: {
          namespace: 'Alexa',
          name: 'ErrorResponse',
          messageId: reply.event.header.messageId,
          correlationToken: header.correlationToken,
          payloadVersion: '3',
        },
        endpoint: { endpointId: endpoint?.endpointId },
        payload: { type, message },
      },
    });
  });

  it('gives each reply its own messageId', async () => {
    const replies = (await withStub(
      earlyAnswer('BRIDGE_UNREACHABLE'),
      (stub) => {
        const handler = handlerFor(stub);
        return Promise.all([
          handler(TURN_ON as unknown as Directive),
          handler(TURN_ON as unknown as Directive),
        ]);
      },
    )) as ErrorReply[];
    expect(replies[0]?.event.header.messageId).not.toBe(
      replies[1]?.event.header.messageId,
    );
  });

  it.each([
    ['more fields than error', { error: 'SERVICE', detail: 'maintenance' }],
    ['a reason it does not know', { error: 'toString' }],
    ['a reason that is not text', { error: 1 }],
    ['a list', ['SERVICE']],
  ])('is not read from a 503 body with %s', async (_name, body) => {
    const reply = (await withStub(
      { kind: 'reply', status: 503, body, contentType: 'application/json' },
      (stub) => handlerFor(stub)(TURN_ON as unknown as Directive),
    )) as ErrorReply;
    expect(reply.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
  });

  it('is not read from any status but 503', async () => {
    const reply = (await withStub(
      { kind: 'reply', status: 500, body: { error: 'BRIDGE_UNREACHABLE' } },
      (stub) => handlerFor(stub)(TURN_ON as unknown as Directive),
    )) as ErrorReply;
    expect(reply.event.payload.type).toBe('INTERNAL_ERROR');
  });

  it('applies to commands only', async () => {
    const reply = (await withStub(earlyAnswer('BRIDGE_UNREACHABLE'), (stub) =>
      handlerFor(stub)(REPORT_STATE as unknown as Directive),
    )) as ErrorReply;
    expect(reply.event.payload.type).toBe('ENDPOINT_UNREACHABLE');
  });
});

describe('X-Relay-Start', () => {
  it('is the time the handler started, in epoch milliseconds', async () => {
    let clock = STARTED_AT;
    const sent = await withStub(
      {
        kind: 'reply',
        status: 200,
        body: { event: { header: { namespace: 'Alexa', name: 'Response' } } },
      },
      async (stub) => {
        const tick = (): number => {
          const at = clock;
          clock += 500;
          return at;
        };
        await handlerFor(stub, tick)(TURN_ON as unknown as Directive);
        return stub.headers[0];
      },
    );
    expect(sent?.['x-relay-start']).toBe(String(STARTED_AT));
    expect(sent?.['x-relay-start']).toMatch(/^\d+$/u);
  });

  it('uses the clock of day by default', async () => {
    const before = Date.now();
    const sent = await withStub(earlyAnswer('SERVICE'), async (stub) => {
      await createHandler({
        config: {
          webApiHostname: stub.hostname,
          webApiTimeoutMs: 1500,
          discoverTimeoutMs: 1500,
        },
        log: () => undefined,
      })(TURN_ON as unknown as Directive);
      return Number(stub.headers[0]?.['x-relay-start']);
    });
    expect(sent).toBeGreaterThanOrEqual(before);
    expect(sent).toBeLessThanOrEqual(Date.now());
  });

  it.each([
    ['Discover', DISCOVER, WEB_ENDPOINTS],
    ['ReportState', REPORT_STATE, WEB_STATE_PROPERTIES],
    ['AcceptGrant', ACCEPT_GRANT, {}],
  ])('is sent with commands only, not %s', async (_name, directive, body) => {
    const sent = await withStub(
      { kind: 'reply', status: 200, body },
      async (stub) => {
        await handlerFor(stub)(directive as unknown as Directive);
        return stub.headers[0];
      },
    );
    expect(sent).toBeDefined();
    expect(sent).not.toHaveProperty('x-relay-start');
  });
});
