import { readFileSync } from 'node:fs';

import { beforeAll, describe, expect, it } from 'vitest';

import { validateAlexaResponse } from './alexa-schema.js';
import { REPORT_STATE, TURN_ON, WEB_STATE_PROPERTIES } from './directives.js';
import {
  WARM_UP_TIMEOUT_MS,
  invokeRewrite,
  warmUp,
  type Invoke,
} from './harness.js';
import { invokeLegacy } from './legacy.js';
import { startWebStub, type WebBehaviour } from './web-stub.js';

/*
 * Three answers the deployed handler (legacy/index.js) gets wrong, each
 * shown against that code and against the TypeScript handler.
 */

interface Reply {
  event: {
    header: { name: string };
    endpoint?: Record<string, unknown>;
    payload?: { type?: string };
  };
  payload?: unknown;
}

async function answer(
  invoke: Invoke,
  directive: unknown,
  web: WebBehaviour,
): Promise<Reply> {
  const stub = await startWebStub(web);
  try {
    return (await invoke(directive, stub.hostname)) as Reply;
  } finally {
    await stub.close();
  }
}

const status = (code: number): WebBehaviour => ({
  kind: 'reply',
  status: code,
  body: '',
  contentType: 'text/plain',
});

beforeAll(async () => {
  await warmUp(invokeLegacy);
  await warmUp(invokeRewrite);
}, WARM_UP_TIMEOUT_MS);

describe('a command the web API refuses', () => {
  const cases = [
    [401, 'INVALID_AUTHORIZATION_CREDENTIAL'],
    [404, 'NO_SUCH_ENDPOINT'],
    [416, 'TEMPERATURE_VALUE_OUT_OF_RANGE'],
    [417, 'VALUE_OUT_OF_RANGE'],
    [418, 'INVALID_DIRECTIVE'],
    [429, 'RATE_LIMIT_EXCEEDED'],
    [500, 'INTERNAL_ERROR'],
    [504, 'ENDPOINT_UNREACHABLE'],
  ] as const;

  it.each(cases)(
    'with %i is ENDPOINT_UNREACHABLE in the deployed handler',
    async (code) => {
      const reply = await answer(invokeLegacy, TURN_ON, status(code));
      expect(reply.event.payload?.type).toBe('ENDPOINT_UNREACHABLE');
    },
  );

  it.each(cases)('with %i is %s', async (code, type) => {
    const reply = await answer(invokeRewrite, TURN_ON, status(code));
    expect(reply.event.payload?.type).toBe(type);
    expect(validateAlexaResponse(reply, TURN_ON)).toEqual([]);
  });
});

describe('a StateReport', () => {
  const properties: WebBehaviour = {
    kind: 'reply',
    status: 200,
    body: WEB_STATE_PROPERTIES,
    contentType: 'application/json',
  };

  it('has its payload beside event in the deployed handler', async () => {
    const reply = await answer(invokeLegacy, REPORT_STATE, properties);
    expect(reply.event.header.name).toBe('StateReport');
    expect(reply.payload).toEqual({});
    expect(reply.event).not.toHaveProperty('payload');
  });

  it('has its payload inside event', async () => {
    const reply = await answer(invokeRewrite, REPORT_STATE, properties);
    expect(reply.event.header.name).toBe('StateReport');
    expect(reply.event.payload).toEqual({});
    expect(reply).not.toHaveProperty('payload');
    expect(validateAlexaResponse(reply, REPORT_STATE)).toEqual([]);
  });
});

describe('an unknown endpoint (404)', () => {
  it('is written with a tab in the type and a BearerToken scope key in the deployed handler', () => {
    const source = readFileSync(
      new URL('../legacy/index.js', import.meta.url),
      'utf8',
    );
    expect(source).toContain('type: "NO_SUCH_ENDPOINT\t"');
    expect(source).toContain('BearerToken: oauth_id');
  });

  it('is NO_SUCH_ENDPOINT exactly, with no scope in the endpoint', async () => {
    const reply = await answer(invokeRewrite, TURN_ON, status(404));
    expect(reply.event.payload?.type).toBe('NO_SUCH_ENDPOINT');
    expect(reply.event.endpoint).toEqual({
      endpointId: TURN_ON.directive.endpoint?.endpointId,
    });
    expect(JSON.stringify(reply)).not.toContain('BearerToken');
    expect(validateAlexaResponse(reply, TURN_ON)).toEqual([]);
  });
});
