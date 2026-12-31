import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler, type InvocationContext } from '../src/handler.js';

import { DISCOVER, REPORT_STATE, TURN_ON } from './directives.js';
import { startWebStub, type WebBehaviour } from './web-stub.js';

/*
 * When the web API gives no answer in time, cannot be reached, or says
 * Node-RED did not answer (504), the function cannot tell why: Node-RED
 * may be offline, or only the device's nodes may be disabled. Commands
 * and ReportState answer ENDPOINT_UNREACHABLE, so Alexa says the device is
 * not responding instead of blaming the bridge. BRIDGE_UNREACHABLE is
 * kept for the web API's early answer to a command, which says Node-RED
 * is offline. Discover does not allow ENDPOINT_UNREACHABLE, so there no
 * answer stays BRIDGE_UNREACHABLE.
 */

const TIME_BUDGET_MS = 300;

async function errorFor(
  directive: unknown,
  web: WebBehaviour,
  context?: InvocationContext,
): Promise<{ type: string; message: string }> {
  const stub = await startWebStub(web);
  try {
    const handler = createHandler({
      config: {
        webApiHostname: stub.hostname,
        webApiTimeoutMs: TIME_BUDGET_MS,
        discoverTimeoutMs: TIME_BUDGET_MS,
      },
      log: () => undefined,
    });
    const reply = (await handler(directive as Directive, context)) as {
      event: {
        header: { name: string };
        payload: { type: string; message: string };
      };
    };
    expect(reply.event.header.name).toBe('ErrorResponse');
    return reply.event.payload;
  } finally {
    await stub.close();
  }
}

const reply = (
  status: number,
  body?: unknown,
): Extract<WebBehaviour, { kind: 'reply' }> => ({
  kind: 'reply',
  status,
  ...(body === undefined
    ? { body: '', contentType: 'text/plain' }
    : { body, contentType: 'application/json' }),
});

const NO_ANSWER_IN_TIME = 'No answer from the web API in time.';
const NO_CONNECTION = 'Could not connect to the web API.';
const NODE_RED_TIMED_OUT = 'No answer from Node-RED in time.';

type Case = readonly [
  name: string,
  web: WebBehaviour,
  type: string,
  message: string,
];

const HANG: WebBehaviour = { kind: 'hang' };
const LATE: WebBehaviour = { ...reply(200, {}), delayMs: TIME_BUDGET_MS + 200 };
const REFUSED: WebBehaviour = { kind: 'refused' };
const RESET: WebBehaviour = { kind: 'reset' };

/** No answer, no connection, or a 504: the same for commands and ReportState. */
function noAnswer(type: string): Case[] {
  return [
    ['its own time budget runs out', HANG, type, NO_ANSWER_IN_TIME],
    ['the answer comes after the time budget', LATE, type, NO_ANSWER_IN_TIME],
    ['the connection is refused', REFUSED, type, NO_CONNECTION],
    ['the connection is reset', RESET, type, NO_CONNECTION],
    [
      'the web API answers 504',
      reply(504, { error: 'timeout' }),
      type,
      NODE_RED_TIMED_OUT,
    ],
    [
      'the web API answers 504 without a body',
      reply(504),
      type,
      NODE_RED_TIMED_OUT,
    ],
  ];
}

/** A 503 with each early-answer body, and without a body. */
function earlyAnswers(
  types: Readonly<
    Record<
      'SERVICE' | 'BRIDGE_UNREACHABLE' | 'ENDPOINT_UNREACHABLE' | 'none',
      readonly [string, string]
    >
  >,
): Case[] {
  return [
    ...(['SERVICE', 'BRIDGE_UNREACHABLE', 'ENDPOINT_UNREACHABLE'] as const).map(
      (reason): Case => [
        `the web API answers 503 {"error":"${reason}"}`,
        reply(503, { error: reason }),
        ...types[reason],
      ],
    ),
    ['the web API answers 503 without a body', reply(503), ...types.none],
  ];
}

const TARGET_UNAVAILABLE = [
  'ENDPOINT_UNREACHABLE',
  'Target endpoint unavailable.',
] as const;
const UNEXPECTED = [
  'INTERNAL_ERROR',
  'The web API returned an unexpected response.',
] as const;

const COMMAND: Case[] = [
  ...noAnswer('ENDPOINT_UNREACHABLE'),
  ...earlyAnswers({
    SERVICE: [
      'INTERNAL_ERROR',
      'The service could not pass the command to Node-RED.',
    ],
    BRIDGE_UNREACHABLE: ['BRIDGE_UNREACHABLE', 'Node-RED is offline.'],
    ENDPOINT_UNREACHABLE: [
      'ENDPOINT_UNREACHABLE',
      'The device is not available in Node-RED.',
    ],
    none: TARGET_UNAVAILABLE,
  }),
];

/** Early answers are for commands only. */
const REPORT_STATE_CASES: Case[] = [
  ...noAnswer('ENDPOINT_UNREACHABLE'),
  ...earlyAnswers({
    SERVICE: TARGET_UNAVAILABLE,
    BRIDGE_UNREACHABLE: TARGET_UNAVAILABLE,
    ENDPOINT_UNREACHABLE: TARGET_UNAVAILABLE,
    none: TARGET_UNAVAILABLE,
  }),
];

/** Discover allows only a few types, and not ENDPOINT_UNREACHABLE. */
const DISCOVER_CASES: Case[] = [
  ...noAnswer('BRIDGE_UNREACHABLE'),
  ...earlyAnswers({
    SERVICE: UNEXPECTED,
    BRIDGE_UNREACHABLE: UNEXPECTED,
    ENDPOINT_UNREACHABLE: UNEXPECTED,
    none: UNEXPECTED,
  }),
];

describe.each([
  ['a command', TURN_ON, COMMAND],
  ['ReportState', REPORT_STATE, REPORT_STATE_CASES],
  ['Discover', DISCOVER, DISCOVER_CASES],
] as const)('%s', (_name, directive, table) => {
  it.concurrent.each(table)(
    'when %s answers %s',
    async (_case, web, type, message) => {
      expect(await errorFor(directive, web)).toEqual({ type, message });
    },
  );
});

describe('BRIDGE_UNREACHABLE', () => {
  it('is never the answer to a command or ReportState that got no answer', async () => {
    const answers = await Promise.all(
      [TURN_ON, REPORT_STATE].flatMap((directive) =>
        [
          { kind: 'hang' } as const,
          { kind: 'refused' } as const,
          reply(504),
        ].map((web) => errorFor(directive, web)),
      ),
    );
    expect(answers.map(({ type }) => type)).not.toContain('BRIDGE_UNREACHABLE');
  });

  it('is not sent when the margin leaves no time to ask', async () => {
    const payload = await errorFor(
      TURN_ON,
      { kind: 'hang' },
      {
        getRemainingTimeInMillis: () => 400,
      },
    );
    expect(payload).toEqual({
      type: 'ENDPOINT_UNREACHABLE',
      message: NO_ANSWER_IN_TIME,
    });
  });
});
