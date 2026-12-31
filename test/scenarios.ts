import {
  ACCEPT_GRANT,
  ACCESS_TOKEN,
  COMMAND_DIRECTIVES,
  DISCOVER,
  REPORT_STATE,
  TURN_ON,
  UNFORWARDED_DIRECTIVES,
  UNFORWARDED_WITHOUT_ENDPOINT,
  UNKNOWN_AUTHORIZATION,
  UNKNOWN_DISCOVERY,
  WEB_ENDPOINTS,
  WEB_STATE_PROPERTIES,
  webAcceptGrantResponse,
  webCommandResponse,
  type AlexaDirective,
} from './directives.js';
import type { RecordedRequest, WebBehaviour } from './web-stub.js';

/*
 * The characterisation table: for each directive and each way the web API can
 * answer, what the deployed handler (legacy/index.js with axios 0.21.0)
 * sends to Alexa and what it sends to the web API. Every expectation here was
 * written from the deployed handler's behaviour and is checked against that
 * code on every run (characterisation.test.ts).
 */

/** What the handler resolves to, as JSON on the wire (undefined becomes null). */
export type Outcome =
  | { readonly reply: unknown }
  /** The handler throws, which the runtime reports as an invocation error. */
  | { readonly rejects: true };

/** Which part of the Lambda handles the directive. */
export type ScenarioKind =
  'command' | 'report-state' | 'discover' | 'accept-grant' | 'not-forwarded';

export interface Scenario {
  readonly id: string;
  readonly kind: ScenarioKind;
  readonly directive: AlexaDirective;
  readonly web: WebBehaviour;
  /** What production does. */
  readonly production: Outcome;
  /** The first request the web API receives; undefined when none is made. */
  readonly request:
    (Omit<RecordedRequest, 'body'> & { body: unknown }) | undefined;
}

/** Past the production 1500 ms HTTP timeout. */
const LATE_MS = 1900;
/** Inside the production 1500 ms HTTP timeout. */
const EARLY_MS = 200;

const AXIOS_ACCEPT = 'application/json, text/plain, */*';
const HTML = '<html>proxy</html>';

function header(directive: AlexaDirective): Record<string, string> {
  return directive.directive.header;
}

function messageId(directive: AlexaDirective): string {
  return header(directive).messageId ?? '';
}

function endpointId(directive: AlexaDirective): unknown {
  return directive.directive.endpoint?.endpointId;
}

// ---- What production sends to Alexa

function endpointUnreachable(directive: AlexaDirective): Outcome {
  return {
    reply: {
      event: {
        header: {
          namespace: 'Alexa',
          name: 'ErrorResponse',
          messageId: messageId(directive),
          payloadVersion: '3',
        },
        payload: {
          type: 'ENDPOINT_UNREACHABLE',
          message: 'Target endpoint unavailable.',
        },
      },
    },
  };
}

function acceptGrantFailed(directive: AlexaDirective): Outcome {
  return {
    reply: {
      event: {
        header: {
          messageId: messageId(directive),
          namespace: 'Alexa.Authorization',
          name: 'ErrorResponse',
          payloadVersion: '3',
        },
        payload: {
          type: 'ACCEPT_GRANT_FAILED',
          message: 'Failed to handle the AcceptGrant directive',
        },
      },
    },
  };
}

function discoverResponse(
  directive: AlexaDirective,
  endpoints: unknown,
): Outcome {
  return {
    reply: {
      event: {
        header: {
          namespace: 'Alexa.Discovery',
          name: 'Discover.Response',
          payloadVersion: '3',
          messageId: messageId(directive),
        },
        payload: { endpoints },
      },
    },
  };
}

function stateReport(directive: AlexaDirective, properties: unknown): Outcome {
  return {
    reply: {
      event: {
        header: {
          messageId: messageId(directive),
          correlationToken: header(directive).correlationToken,
          namespace: 'Alexa',
          name: 'StateReport',
          payloadVersion: '3',
        },
        endpoint: {
          scope: { type: 'BearerToken', token: ACCESS_TOKEN },
          endpointId: endpointId(directive),
          cookie: {},
        },
      },
      context: { properties },
      payload: {},
    },
  };
}

/** The ErrorResponse shape production uses for ReportState and unforwarded directives. */
function errorWithCorrelation(
  directive: AlexaDirective,
  endpoint: Record<string, unknown>,
  payload: { type: string; message: string },
): Outcome {
  return {
    reply: {
      event: {
        header: {
          namespace: 'Alexa',
          name: 'ErrorResponse',
          messageId: messageId(directive),
          correlationToken: header(directive).correlationToken,
          payloadVersion: '3',
        },
        endpoint,
        payload,
      },
    },
  };
}

function stateBridgeUnreachable(directive: AlexaDirective): Outcome {
  return errorWithCorrelation(
    directive,
    { endpointId: endpointId(directive) },
    {
      type: 'BRIDGE_UNREACHABLE',
      message:
        'Unable to reach endpoint because Node-RED Bridge appears to be offline',
    },
  );
}

function unsupported(directive: AlexaDirective): Outcome {
  return errorWithCorrelation(
    directive,
    {
      scope: { type: 'BearerToken', BearerToken: ACCESS_TOKEN },
      endpointId: endpointId(directive),
    },
    {
      type: 'INVALID_DIRECTIVE',
      message: 'Command or directive not supported by this endpoint',
    },
  );
}

const reply = (value: unknown): Outcome => ({ reply: value });
const NULL_REPLY: Outcome = { reply: null };

// ---- What production sends to the web API

function post(path: string, directive: AlexaDirective): Scenario['request'] {
  return {
    method: 'POST',
    path,
    authorization: `Bearer ${ACCESS_TOKEN}`,
    contentType: 'application/json',
    accept: AXIOS_ACCEPT,
    body: directive,
  };
}

function get(path: string): Scenario['request'] {
  return {
    method: 'GET',
    path,
    authorization: `Bearer ${ACCESS_TOKEN}`,
    contentType: undefined,
    accept: AXIOS_ACCEPT,
    body: undefined,
  };
}

// ---- Web behaviours

const json = (status: number, body?: unknown): WebBehaviour => ({
  kind: 'reply',
  status,
  body,
  contentType: 'application/json',
});
const text = (status: number, body = ''): WebBehaviour => ({
  kind: 'reply',
  status,
  body,
  contentType: 'text/plain',
});
const html = (status: number): WebBehaviour => ({
  kind: 'reply',
  status,
  body: HTML,
  contentType: 'text/html',
});
const late = (status: number, body?: unknown): WebBehaviour => ({
  kind: 'reply',
  status,
  body,
  contentType: 'application/json',
  delayMs: LATE_MS,
});
const early = (status: number, body?: unknown): WebBehaviour => ({
  kind: 'reply',
  status,
  body,
  contentType: 'application/json',
  delayMs: EARLY_MS,
});
const HANG: WebBehaviour = { kind: 'hang' };
const RESET: WebBehaviour = { kind: 'reset' };
const REFUSED: WebBehaviour = { kind: 'refused' };
const REDIRECT: WebBehaviour = { kind: 'reply', status: 302, redirect: true };

// ---- The table

type Case = readonly [name: string, web: WebBehaviour, production: Outcome];

/** Web answers every directive type turns into its single failure reply. */
function commonFailures(failed: Outcome): Case[] {
  return [
    ['401 invalid token', text(401, 'Unauthorized'), failed],
    ['429 rate limited', text(429), failed],
    ['500 server error', text(500), failed],
    ['no answer', HANG, failed],
    ['connection refused', REFUSED, failed],
  ];
}

function table(
  { label, kind }: { label: string; kind: ScenarioKind },
  directive: AlexaDirective,
  request: Scenario['request'],
  cases: readonly Case[],
): Scenario[] {
  return cases.map(([name, web, production]) => ({
    id: `${label}: ${name}`,
    kind,
    directive,
    web,
    production,
    request: web === REFUSED ? undefined : request,
  }));
}

function commandScenarios(): Scenario[] {
  const directive = TURN_ON;
  const request = post('/api/v1/command2', directive);
  const failed = endpointUnreachable(directive);
  const response = webCommandResponse(directive);
  const cases: Case[] = [
    ['200 with the built Alexa.Response', json(200, response), reply(response)],
    ['204 No Content', text(204), NULL_REPLY],
    ['200 with an empty body', text(200), reply('')],
    ['200 with an HTML body', html(200), reply(HTML)],
    ['302 redirect', REDIRECT, reply({ redirectedMethod: 'GET' })],
    ['401 invalid token', text(401, 'Unauthorized'), failed],
    ['404 unknown endpoint', text(404), failed],
    ['416 temperature out of range', text(416), failed],
    ['417 value out of range', text(417), failed],
    ['418 unsupported directive', text(418), failed],
    ['429 rate limited', text(429, 'Too many requests'), failed],
    ['500 server error', text(500), failed],
    ['503 Node-RED reported failure', json(503, response), failed],
    ['503 early answer SERVICE', json(503, { error: 'SERVICE' }), failed],
    [
      '503 early answer BRIDGE_UNREACHABLE',
      json(503, { error: 'BRIDGE_UNREACHABLE' }),
      failed,
    ],
    [
      '503 early answer ENDPOINT_UNREACHABLE',
      json(503, { error: 'ENDPOINT_UNREACHABLE' }),
      failed,
    ],
    [
      '503 with more than the early answer',
      json(503, { error: 'SERVICE', detail: 'maintenance' }),
      failed,
    ],
    ['503 with an unknown reason', json(503, { error: 'toString' }), failed],
    ['503 with a list', json(503, ['SERVICE']), failed],
    [
      '504 no ack, inside the HTTP timeout',
      early(504, { error: 'timeout' }),
      failed,
    ],
    [
      '504 no ack, after the HTTP timeout',
      late(504, { error: 'timeout' }),
      failed,
    ],
    ['200 ack after the HTTP timeout', late(200, response), failed],
    ['no answer', HANG, failed],
    ['connection reset', RESET, failed],
    ['connection refused', REFUSED, failed],
  ];
  const outcomes = table(
    { label: 'TurnOn', kind: 'command' },
    directive,
    request,
    cases,
  );
  const perController = COMMAND_DIRECTIVES.map((each) => {
    const built = webCommandResponse(each);
    return {
      id: `${header(each).namespace ?? ''}.${header(each).name ?? ''}: 200`,
      kind: 'command' as const,
      directive: each,
      web: json(200, built),
      production: reply(built),
      request: post('/api/v1/command2', each),
    };
  });
  return [...perController, ...outcomes];
}

function reportStateScenarios(): Scenario[] {
  const directive = REPORT_STATE;
  const request = get(`/api/v1/getstate/${String(endpointId(directive))}`);
  const failed = stateBridgeUnreachable(directive);
  const cases: Case[] = [
    [
      '200 with properties',
      json(200, WEB_STATE_PROPERTIES),
      stateReport(directive, WEB_STATE_PROPERTIES),
    ],
    ['200 with an HTML body', html(200), stateReport(directive, HTML)],
    ['204 No Content', text(204), failed],
    ['401 invalid token', text(401, 'Unauthorized'), failed],
    ['404 unknown endpoint', text(404), failed],
    ['429 rate limited', text(429), failed],
    ['500 no state', text(500), failed],
    ['503', text(503), failed],
    [
      '503 with an early answer body',
      json(503, { error: 'BRIDGE_UNREACHABLE' }),
      failed,
    ],
    ['no answer', HANG, failed],
    ['connection refused', REFUSED, failed],
  ];
  return table(
    { label: 'ReportState', kind: 'report-state' },
    directive,
    request,
    cases,
  );
}

function discoverScenarios(): Scenario[] {
  const directive = DISCOVER;
  const request = get('/api/v1/devices');
  const failed = endpointUnreachable(directive);
  const cases: Case[] = [
    [
      '200 with endpoints',
      json(200, WEB_ENDPOINTS),
      discoverResponse(directive, WEB_ENDPOINTS),
    ],
    ['200 with no endpoints', json(200, []), discoverResponse(directive, [])],
    ['200 with an HTML body', html(200), discoverResponse(directive, HTML)],
    ['204 No Content', text(204), NULL_REPLY],
    ...commonFailures(failed),
  ];
  return table(
    { label: 'Discover', kind: 'discover' },
    directive,
    request,
    cases,
  );
}

function acceptGrantScenarios(): Scenario[] {
  const directive = ACCEPT_GRANT;
  const request = post('/api/v1/authorization', directive);
  const failed = acceptGrantFailed(directive);
  const webFailure = acceptGrantFailed(directive);
  const cases: Case[] = [
    [
      '200 AcceptGrant.Response',
      json(200, webAcceptGrantResponse()),
      reply(webAcceptGrantResponse()),
    ],
    [
      '200 with the web failure body',
      json(200, (webFailure as { reply: unknown }).reply),
      webFailure,
    ],
    ['200 with an HTML body', html(200), reply(HTML)],
    ['204 No Content', text(204), failed],
    ...commonFailures(failed),
  ];
  return table(
    { label: 'AcceptGrant', kind: 'accept-grant' },
    directive,
    request,
    cases,
  );
}

function unforwardedScenarios(): Scenario[] {
  const answered = UNFORWARDED_DIRECTIVES.map((directive) => ({
    id: `${header(directive).namespace ?? ''}.${header(directive).name ?? ''}: not forwarded`,
    kind: 'not-forwarded' as const,
    directive,
    web: json(200, {}),
    production: unsupported(directive),
    request: undefined,
  }));
  return [
    ...answered,
    {
      id: 'Unknown directive without an endpoint',
      kind: 'not-forwarded',
      directive: UNFORWARDED_WITHOUT_ENDPOINT,
      web: json(200, {}),
      production: { rejects: true },
      request: undefined,
    },
    {
      id: 'Alexa.Authorization with a name other than AcceptGrant',
      kind: 'not-forwarded',
      directive: UNKNOWN_AUTHORIZATION,
      web: json(200, {}),
      production: NULL_REPLY,
      request: undefined,
    },
    {
      id: 'Alexa.Discovery with a name other than Discover',
      kind: 'not-forwarded',
      directive: UNKNOWN_DISCOVERY,
      web: json(200, {}),
      production: NULL_REPLY,
      request: undefined,
    },
  ];
}

export const SCENARIOS: readonly Scenario[] = [
  ...commandScenarios(),
  ...reportStateScenarios(),
  ...discoverScenarios(),
  ...acceptGrantScenarios(),
  ...unforwardedScenarios(),
];
