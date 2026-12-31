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
  webAcceptGrantResponse,
  webCommandResponse,
} from './directives.js';
import { startWebStub } from './web-stub.js';

/*
 * The web API's 200 answers are checked before they reach Alexa: only the
 * fields the reply depends on, not the whole schema. An answer that fails
 * the check is INTERNAL_ERROR (ACCEPT_GRANT_FAILED for AcceptGrant).
 */

type Json = Record<string, unknown>;

async function answer(directive: unknown, body: unknown): Promise<Json> {
  const stub = await startWebStub({ kind: 'reply', status: 200, body });
  try {
    return (await createHandler({
      config: {
        webApiHostname: stub.hostname,
        webApiTimeoutMs: 1000,
        discoverTimeoutMs: 1000,
      },
      log: () => undefined,
    })(directive as Directive)) as Json;
  } finally {
    await stub.close();
  }
}

function event(reply: Json): Json {
  return reply.event as Json;
}

function typeOf(reply: Json): unknown {
  return (event(reply).payload as Json).type;
}

/** The web API's reply to TurnOn, changed by edit. */
function webReply(edit: (event: Json) => void): Json {
  const body = structuredClone(webCommandResponse(TURN_ON)) as Json;
  edit(body.event as Json);
  return body;
}

const directiveHeader = TURN_ON.directive.header;
const directiveEndpointId = (TURN_ON.directive.endpoint as Json).endpointId;

describe('a command answered with 200', () => {
  it('is passed through when it echoes the directive', async () => {
    const body = webCommandResponse(TURN_ON);
    expect(await answer(TURN_ON, body)).toEqual(body);
  });

  it('gets the correlationToken and endpointId when the web API leaves them out', async () => {
    const reply = await answer(
      TURN_ON,
      webReply((e) => {
        delete (e.header as Json).correlationToken;
        delete e.endpoint;
      }),
    );
    expect(event(reply).header).toMatchObject({
      name: 'Response',
      correlationToken: directiveHeader.correlationToken,
    });
    expect(event(reply).endpoint).toEqual({ endpointId: directiveEndpointId });
  });

  it.each([
    [
      'another correlationToken',
      (e: Json) => {
        (e.header as Json).correlationToken = 'test-other-correlation';
      },
    ],
    [
      'another endpointId',
      (e: Json) => {
        (e.endpoint as Json).endpointId = 'test-endpoint-2';
      },
    ],
    [
      'an endpoint that is text',
      (e: Json) => {
        e.endpoint = 'test-endpoint-1';
      },
    ],
  ] as const)('is INTERNAL_ERROR with %s', async (_name, edit) => {
    const reply = await answer(TURN_ON, webReply(edit));
    expect(event(reply).header).toMatchObject({
      name: 'ErrorResponse',
      correlationToken: directiveHeader.correlationToken,
    });
    expect(typeOf(reply)).toBe('INTERNAL_ERROR');
  });

  it.each([
    ['Alexa', 'Response'],
    ['Alexa', 'ErrorResponse'],
    ['Alexa.SceneController', 'ActivationStarted'],
    ['Alexa.SceneController', 'DeactivationStarted'],
  ])('is passed through as %s %s', async (namespace, name) => {
    const body = webReply((e) => {
      Object.assign(e.header as Json, { namespace, name });
    });
    expect(await answer(TURN_ON, body)).toEqual(body);
  });

  it.each([
    ['Alexa.Discovery', 'Discover.Response'],
    ['Alexa', 'StateReport'],
    ['Alexa', 'DeferredResponse'],
    ['Alexa.Authorization', 'AcceptGrant.Response'],
    ['Alexa.PowerController', 'Response'],
    ['Alexa.SceneController', 'Response'],
  ])(
    'is INTERNAL_ERROR as %s %s, without the directive filled in',
    async (namespace, name) => {
      const reply = await answer(
        TURN_ON,
        webReply((e) => {
          Object.assign(e.header as Json, { namespace, name });
          delete (e.header as Json).correlationToken;
          delete e.endpoint;
        }),
      );
      expect(event(reply).header).toMatchObject({
        namespace: 'Alexa',
        name: 'ErrorResponse',
        correlationToken: directiveHeader.correlationToken,
      });
      expect(typeOf(reply)).toBe('INTERNAL_ERROR');
    },
  );

  it('is INTERNAL_ERROR without a header name that is text', async () => {
    const reply = await answer(
      TURN_ON,
      webReply((e) => {
        (e.header as Json).name = 7;
      }),
    );
    expect(typeOf(reply)).toBe('INTERNAL_ERROR');
  });
});

describe('Discover answered with 200', () => {
  it('keeps an empty device list', async () => {
    const reply = await answer(DISCOVER, []);
    expect(event(reply).header).toMatchObject({ name: 'Discover.Response' });
    expect(event(reply).payload).toEqual({ endpoints: [] });
  });

  it('passes a valid device list on', async () => {
    const reply = await answer(DISCOVER, WEB_ENDPOINTS);
    expect(event(reply).payload).toEqual({ endpoints: WEB_ENDPOINTS });
  });

  it.each([
    ['a null entry', [null]],
    ['an entry without an endpointId', [{ friendlyName: 'Lamp' }]],
    ['a numeric endpointId', [{ endpointId: 1 }]],
    ['an entry that is a list', [['1']]],
  ])('is INTERNAL_ERROR with %s', async (_name, body) => {
    const reply = await answer(DISCOVER, body);
    expect(event(reply).header).toMatchObject({ name: 'ErrorResponse' });
    expect(typeOf(reply)).toBe('INTERNAL_ERROR');
  });
});

describe('ReportState answered with 200', () => {
  it('passes valid properties on', async () => {
    const reply = await answer(REPORT_STATE, WEB_STATE_PROPERTIES);
    expect(event(reply).header).toMatchObject({ name: 'StateReport' });
    expect((reply.context as Json).properties).toEqual(WEB_STATE_PROPERTIES);
  });

  it.each([
    ['a null entry', [null]],
    ['an entry without a name', [{ namespace: 'Alexa.PowerController' }]],
    ['a numeric namespace', [{ namespace: 1, name: 'powerState' }]],
  ])('is INTERNAL_ERROR with %s', async (_name, body) => {
    const reply = await answer(REPORT_STATE, body);
    expect(typeOf(reply)).toBe('INTERNAL_ERROR');
  });
});

describe('AcceptGrant answered with 200', () => {
  it("gets the Lambda's own AcceptGrant.Response", async () => {
    const web = webAcceptGrantResponse() as Json;
    ((web.event as Json).payload as Json).extra = 'not passed on';
    const reply = await answer(ACCEPT_GRANT, web);
    expect(reply).toEqual({
      event: {
        header: {
          messageId: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
          ) as unknown,
          namespace: 'Alexa.Authorization',
          name: 'AcceptGrant.Response',
          payloadVersion: '3',
        },
        payload: {},
      },
    });
  });

  it('is ACCEPT_GRANT_FAILED when the response is in another namespace', async () => {
    const web = webAcceptGrantResponse() as Json;
    ((web.event as Json).header as Json).namespace = 'Alexa';
    expect(typeOf(await answer(ACCEPT_GRANT, web))).toBe('ACCEPT_GRANT_FAILED');
  });
});
