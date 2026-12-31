import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';

import { ACCEPT_GRANT, DISCOVER, REPORT_STATE, TURN_ON } from './directives.js';
import { startWebStub } from './web-stub.js';

/*
 * The handler checks each event before it routes it or calls the web API.
 * A directive it can identify and answer gets the matching Alexa error; an
 * event it cannot is rejected with one fixed error.
 */

type Json = Record<string, unknown>;

/** A copy of the directive, changed by edit. */
function changed(directive: unknown, edit: (copy: Json) => void): Json {
  const copy = structuredClone(directive) as { directive: Json };
  edit(copy.directive);
  return copy;
}

async function answer(
  event: unknown,
): Promise<{ reply?: unknown; error?: unknown; requests: number }> {
  const stub = await startWebStub({ kind: 'reply', status: 200, body: [] });
  try {
    const handler = createHandler({
      config: {
        webApiHostname: stub.hostname,
        webApiTimeoutMs: 1000,
        discoverTimeoutMs: 1000,
      },
      log: () => undefined,
    });
    try {
      return {
        reply: await handler(event as Directive),
        requests: stub.requests.length,
      };
    } catch (error) {
      return { error, requests: stub.requests.length };
    }
  } finally {
    await stub.close();
  }
}

function header(reply: unknown): Json {
  return (reply as { event: { header: Json } }).event.header;
}

function typeOf(reply: unknown): unknown {
  return (reply as { event: { payload: { type: string } } }).event.payload.type;
}

const endpoint = (directive: Json): Json => directive.endpoint as Json;
const scope = (holder: Json): Json => holder.scope as Json;

describe('a directive with an endpoint the handler cannot use', () => {
  it.each([
    [
      'a command with a null endpoint',
      TURN_ON,
      (d: Json) => {
        d.endpoint = null;
      },
    ],
    [
      'a command with an endpoint that is text',
      TURN_ON,
      (d: Json) => {
        d.endpoint = 'test-endpoint-1';
      },
    ],
    [
      'ReportState without an endpointId',
      REPORT_STATE,
      (d: Json) => {
        delete endpoint(d).endpointId;
      },
    ],
    [
      'ReportState with a numeric endpointId',
      REPORT_STATE,
      (d: Json) => {
        endpoint(d).endpointId = 7;
      },
    ],
  ] as const)(
    'is answered INVALID_DIRECTIVE without calling the web API: %s',
    async (_name, directive, edit) => {
      const source = directive as unknown as { directive: { header: Json } };
      const { reply, requests } = await answer(changed(directive, edit));
      expect(typeOf(reply)).toBe('INVALID_DIRECTIVE');
      expect(header(reply).correlationToken).toBe(
        source.directive.header.correlationToken,
      );
      expect((reply as { event: Json }).event).not.toHaveProperty('endpoint');
      expect(requests).toBe(0);
    },
  );
});

describe('a directive with a token the handler cannot send', () => {
  const badTokens = [
    ['a numeric token', 12_345],
    ['a token with CR and LF', 'test-access-token\r\nX-Injected: 1'],
    ['a token with a space', 'test access token'],
    ['a token that is an object', { token: 'test-access-token' }],
  ] as const;

  it.each(badTokens)(
    'is answered INVALID_AUTHORIZATION_CREDENTIAL for a command: %s',
    async (_name, token) => {
      const { reply, requests } = await answer(
        changed(TURN_ON, (d) => {
          scope(endpoint(d)).token = token;
        }),
      );
      expect(typeOf(reply)).toBe('INVALID_AUTHORIZATION_CREDENTIAL');
      expect(requests).toBe(0);
    },
  );

  it.each(badTokens)(
    'is answered INVALID_AUTHORIZATION_CREDENTIAL for ReportState and Discover: %s',
    async (_name, token) => {
      for (const event of [
        changed(REPORT_STATE, (d) => {
          scope(endpoint(d)).token = token;
        }),
        changed(DISCOVER, (d) => {
          scope(d.payload as Json).token = token;
        }),
      ]) {
        const { reply, requests } = await answer(event);
        expect(typeOf(reply)).toBe('INVALID_AUTHORIZATION_CREDENTIAL');
        expect(requests).toBe(0);
      }
    },
  );

  it.each(badTokens)(
    'is answered ACCEPT_GRANT_FAILED for AcceptGrant: %s',
    async (_name, token) => {
      const { reply, requests } = await answer(
        changed(ACCEPT_GRANT, (d) => {
          ((d.payload as Json).grantee as Json).token = token;
        }),
      );
      expect(typeOf(reply)).toBe('ACCEPT_GRANT_FAILED');
      expect(requests).toBe(0);
    },
  );

  it('is answered when the scope is not a bearer token', async () => {
    const { reply, requests } = await answer(
      changed(TURN_ON, (d) => {
        scope(endpoint(d)).type = 'Basic';
      }),
    );
    expect(typeOf(reply)).toBe('INVALID_AUTHORIZATION_CREDENTIAL');
    expect(requests).toBe(0);
  });

  it('is answered when the payload is null', async () => {
    const { reply, requests } = await answer(
      changed(DISCOVER, (d) => {
        d.payload = null;
      }),
    );
    expect(typeOf(reply)).toBe('INVALID_AUTHORIZATION_CREDENTIAL');
    expect(requests).toBe(0);
  });
});

describe('an event the handler cannot answer', () => {
  const headerOf = (d: Json): Json => d.header as Json;
  it.each([
    [
      'a command without a correlationToken',
      TURN_ON,
      (d: Json) => {
        delete headerOf(d).correlationToken;
      },
    ],
    [
      'ReportState without a correlationToken',
      REPORT_STATE,
      (d: Json) => {
        delete headerOf(d).correlationToken;
      },
    ],
    [
      'a command with a numeric correlationToken',
      TURN_ON,
      (d: Json) => {
        headerOf(d).correlationToken = 1;
      },
    ],
    [
      'a directive without a messageId',
      DISCOVER,
      (d: Json) => {
        delete headerOf(d).messageId;
      },
    ],
    [
      'a directive of another payload version',
      DISCOVER,
      (d: Json) => {
        headerOf(d).payloadVersion = '2';
      },
    ],
    [
      'a directive with a numeric name',
      TURN_ON,
      (d: Json) => {
        headerOf(d).name = 1;
      },
    ],
  ] as const)(
    'is rejected with one fixed error, without calling the web API: %s',
    async (_name, directive, edit) => {
      const { error, requests } = await answer(changed(directive, edit));
      expect(error).toBeInstanceOf(TypeError);
      expect((error as Error).message).toMatch(
        /^The event is not an Alexa directive this function can answer/u,
      );
      expect(requests).toBe(0);
    },
  );
});
