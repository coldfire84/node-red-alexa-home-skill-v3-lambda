import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';

import { ACCEPT_GRANT, DISCOVER, REPORT_STATE, TURN_ON } from './directives.js';
import { startWebStub } from './web-stub.js';

/*
 * A directive without an access token is answered at once: the web API
 * could only refuse it.
 */

type Json = Record<string, unknown>;

/** The directive with its token taken out of the given object. */
function withoutToken(
  directive: unknown,
  where: 'endpoint' | 'payload',
  key: string,
  token?: string,
): Json {
  const copy = structuredClone(directive) as {
    directive: Record<string, Json>;
  };
  const holder = copy.directive[where]?.[key] as Json;
  if (token === undefined) {
    delete holder.token;
  } else {
    holder.token = token;
  }
  return copy;
}

async function answer(
  directive: unknown,
): Promise<{ reply: unknown; requests: number }> {
  const stub = await startWebStub({ kind: 'reply', status: 200, body: [] });
  try {
    const reply = await createHandler({
      config: {
        webApiHostname: stub.hostname,
        webApiTimeoutMs: 1000,
        discoverTimeoutMs: 1000,
      },
      log: () => undefined,
    })(directive as Directive);
    return { reply, requests: stub.requests.length };
  } finally {
    await stub.close();
  }
}

function typeOf(reply: unknown): unknown {
  return (reply as { event: { payload: { type: string } } }).event.payload.type;
}

describe('a directive without an access token', () => {
  it.each([
    ['a command', TURN_ON, 'endpoint', 'scope'],
    ['ReportState', REPORT_STATE, 'endpoint', 'scope'],
    ['Discover', DISCOVER, 'payload', 'scope'],
  ] as const)(
    'is answered INVALID_AUTHORIZATION_CREDENTIAL: %s',
    async (_name, directive, where, key) => {
      for (const token of [undefined, '', '  ']) {
        const { reply, requests } = await answer(
          withoutToken(directive, where, key, token),
        );
        expect(typeOf(reply)).toBe('INVALID_AUTHORIZATION_CREDENTIAL');
        expect(requests).toBe(0);
      }
    },
  );

  it('is answered ACCEPT_GRANT_FAILED for AcceptGrant', async () => {
    const { reply, requests } = await answer(
      withoutToken(ACCEPT_GRANT, 'payload', 'grantee', ''),
    );
    expect(reply).toMatchObject({
      event: {
        header: { namespace: 'Alexa.Authorization', name: 'ErrorResponse' },
        payload: { type: 'ACCEPT_GRANT_FAILED' },
      },
    });
    expect(requests).toBe(0);
  });

  it('is answered when the scope itself is missing', async () => {
    const copy = structuredClone(TURN_ON) as { directive: { endpoint: Json } };
    delete copy.directive.endpoint.scope;
    const { reply, requests } = await answer(copy);
    expect(typeOf(reply)).toBe('INVALID_AUTHORIZATION_CREDENTIAL');
    expect(requests).toBe(0);
  });
});
