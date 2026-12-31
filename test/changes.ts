import { expect } from 'vitest';

import type { Outcome, Scenario } from './scenarios.js';

/*
 * The intended differences between the deployed handler and the TypeScript
 * handler. Each change is a function from a scenario and the outcome so far
 * to the new outcome; the TypeScript handler must produce the deployed
 * outcome with every change applied, in order.
 */

type Change = (scenario: Scenario, outcome: Outcome) => Outcome;

interface Message {
  event?: {
    header?: Record<string, unknown>;
    endpoint?: unknown;
    payload?: unknown;
  };
  payload?: unknown;
}

/**
 * A deep copy of plain objects and arrays that keeps anything else, such as
 * the asymmetric matchers earlier changes put in, as it is.
 */
function copy<Value>(value: Value): Value {
  return copyUnknown(value) as Value;
}

function copyUnknown(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => copyUnknown(item));
  }
  if (
    value instanceof Object &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, copyUnknown(item)]),
    );
  }
  return value;
}

function replyOf(outcome: Outcome): Message | undefined {
  return 'reply' in outcome && typeof outcome.reply === 'object'
    ? ((outcome.reply as Message | null) ?? undefined)
    : undefined;
}

/**
 * A messageId the Lambda generated: anything but the directive's own
 * messageId (the contract test checks it is a string).
 */
function newMessageId(scenario: Scenario): unknown {
  const reused = scenario.directive.directive.header.messageId ?? '';
  return expect.not.stringMatching(new RegExp(`^${reused}$`, 'u'));
}

/** Whether the production reply is the web API's body, passed through. */
function isPassThrough(scenario: Scenario): boolean {
  return (
    scenario.web.kind === 'reply' &&
    'reply' in scenario.production &&
    JSON.stringify(scenario.production.reply) ===
      JSON.stringify(scenario.web.body)
  );
}

/** Every message the Lambda builds has a new messageId. */
const newMessageIds: Change = (scenario, outcome) => {
  const message = copy(replyOf(outcome));
  const header = message?.event?.header;
  if (
    header === undefined ||
    isPassThrough(scenario) ||
    header.messageId !== scenario.directive.directive.header.messageId
  ) {
    return outcome;
  }
  header.messageId = newMessageId(scenario);
  return { reply: message };
};

/** A StateReport carries its payload inside the event. */
const stateReportPayloadInEvent: Change = (_scenario, outcome) => {
  const message = copy(replyOf(outcome));
  if (message?.event?.header?.name !== 'StateReport') {
    return outcome;
  }
  message.event.payload = message.payload;
  delete message.payload;
  return { reply: message };
};

/**
 * Every Alexa.ErrorResponse comes from one builder: it echoes the
 * directive's correlationToken and endpointId when the directive has them,
 * and carries no scope.
 */
const errorResponsesEchoTheDirective: Change = (scenario, outcome) => {
  const message = copy(replyOf(outcome));
  const event = message?.event;
  if (
    event?.header?.namespace !== 'Alexa' ||
    event.header.name !== 'ErrorResponse'
  ) {
    return outcome;
  }
  const { header, endpoint } = scenario.directive.directive;
  delete event.header.correlationToken;
  delete event.endpoint;
  if (header.correlationToken !== undefined) {
    event.header.correlationToken = header.correlationToken;
  }
  if (endpoint !== undefined) {
    event.endpoint = { endpointId: endpoint.endpointId };
  }
  return { reply: message };
};

/**
 * A directive the Lambda does not forward is answered with INVALID_DIRECTIVE
 * even when it has no endpoint, instead of failing the invocation.
 */
const unforwardedWithoutEndpointIsAnswered: Change = (scenario, outcome) => {
  if (!('rejects' in outcome) || scenario.kind !== 'not-forwarded') {
    return outcome;
  }
  return invalidDirectiveWithoutEndpoint(scenario);
};

/**
 * Every directive gets a reply: an Alexa.Authorization or Alexa.Discovery
 * directive other than AcceptGrant or Discover is answered with
 * INVALID_DIRECTIVE instead of no reply (null).
 */
const unknownNamesAreAnswered: Change = (scenario, outcome) =>
  scenario.kind === 'not-forwarded' &&
  'reply' in outcome &&
  outcome.reply === null
    ? invalidDirectiveWithoutEndpoint(scenario)
    : outcome;

function invalidDirectiveWithoutEndpoint(scenario: Scenario): Outcome {
  return {
    reply: {
      event: {
        header: {
          namespace: 'Alexa',
          name: 'ErrorResponse',
          messageId: newMessageId(scenario),
          payloadVersion: '3',
        },
        payload: {
          type: 'INVALID_DIRECTIVE',
          message: 'Command or directive not supported by this endpoint',
        },
      },
    },
  };
}

/**
 * The HTTP budgets; later answers count as no answer. Production waits
 * 1500 ms for every call; Discover now has its own, longer budget, and no
 * scenario answers between the two.
 */
const HTTP_TIMEOUT_MS = 1500;
const DISCOVER_TIMEOUT_MS = 5000;

/** How the web API answered: a status, or no usable answer at all. */
type WebAnswer =
  | { readonly kind: 'status'; readonly status: number }
  | { readonly kind: 'unreachable' | 'redirect' };

function webAnswer(scenario: Scenario): WebAnswer {
  const { web } = scenario;
  const budget =
    scenario.kind === 'discover' ? DISCOVER_TIMEOUT_MS : HTTP_TIMEOUT_MS;
  if (web.kind !== 'reply' || (web.delayMs ?? 0) > budget) {
    return { kind: 'unreachable' };
  }
  return web.redirect === true
    ? { kind: 'redirect' }
    : { kind: 'status', status: web.status };
}

/** Web API status → Alexa error type, for commands and ReportState. */
const ERROR_BY_STATUS: Readonly<Record<number, string>> = {
  401: 'INVALID_AUTHORIZATION_CREDENTIAL',
  404: 'NO_SUCH_ENDPOINT',
  416: 'TEMPERATURE_VALUE_OUT_OF_RANGE',
  417: 'VALUE_OUT_OF_RANGE',
  418: 'INVALID_DIRECTIVE',
  429: 'RATE_LIMIT_EXCEEDED',
  503: 'ENDPOINT_UNREACHABLE',
  504: 'ENDPOINT_UNREACHABLE',
};

/** Discover allows fewer error types. */
const DISCOVER_ERROR_BY_STATUS: Readonly<Record<number, string>> = {
  401: 'INVALID_AUTHORIZATION_CREDENTIAL',
  504: 'BRIDGE_UNREACHABLE',
};

function expectedErrorType(scenario: Scenario): string | undefined {
  const answer = webAnswer(scenario);
  if (answer.kind === 'unreachable') {
    // Discover does not allow ENDPOINT_UNREACHABLE.
    return scenario.kind === 'discover'
      ? 'BRIDGE_UNREACHABLE'
      : 'ENDPOINT_UNREACHABLE';
  }
  if (answer.kind === 'redirect') {
    return undefined;
  }
  const { status } = answer as { status: number };
  if (status === 200) {
    return undefined;
  }
  const table =
    scenario.kind === 'discover' ? DISCOVER_ERROR_BY_STATUS : ERROR_BY_STATUS;
  return table[status] ?? 'INTERNAL_ERROR';
}

/** An ErrorResponse of the given type, as the one builder makes it. */
function errorReply(scenario: Scenario, type: string): Outcome {
  const { header, endpoint } = scenario.directive.directive;
  return {
    reply: {
      event: {
        header: {
          namespace: 'Alexa',
          name: 'ErrorResponse',
          messageId: newMessageId(scenario),
          ...(header.correlationToken === undefined
            ? {}
            : { correlationToken: header.correlationToken }),
          payloadVersion: '3',
        },
        ...(endpoint === undefined
          ? {}
          : { endpoint: { endpointId: endpoint.endpointId } }),
        payload: { type, message: expect.any(String) as unknown },
      },
    },
  };
}

const MAPPED_KINDS: ReadonlySet<Scenario['kind']> = new Set([
  'command',
  'report-state',
  'discover',
]);

/**
 * Each web API status maps to the Alexa error type that describes it,
 * instead of one type for every failure. Any status other than 200,
 * including other 2xx statuses, is an error.
 */
const statusesMapToErrorTypes: Change = (scenario, outcome) => {
  const type = MAPPED_KINDS.has(scenario.kind)
    ? expectedErrorType(scenario)
    : undefined;
  return type === undefined ? outcome : errorReply(scenario, type);
};

/** The Alexa error type of each early answer the web API sends to a command. */
const EARLY_ANSWER_TYPES: Readonly<Record<string, string>> = {
  SERVICE: 'INTERNAL_ERROR',
  BRIDGE_UNREACHABLE: 'BRIDGE_UNREACHABLE',
  ENDPOINT_UNREACHABLE: 'ENDPOINT_UNREACHABLE',
};

function earlyAnswerType(scenario: Scenario): string | undefined {
  const { web } = scenario;
  if (
    scenario.kind !== 'command' ||
    web.kind !== 'reply' ||
    web.status !== 503
  ) {
    return undefined;
  }
  const { body } = web;
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return undefined;
  }
  const keys = Object.keys(body);
  const reason = (body as { error?: unknown }).error;
  return keys.length === 1 &&
    keys[0] === 'error' &&
    typeof reason === 'string' &&
    Object.hasOwn(EARLY_ANSWER_TYPES, reason)
    ? EARLY_ANSWER_TYPES[reason]
    : undefined;
}

/**
 * A command the web API answers at once with a 503 and exactly
 * {"error": "<reason>"} gets the Alexa error type that reason names:
 * SERVICE is INTERNAL_ERROR, BRIDGE_UNREACHABLE and ENDPOINT_UNREACHABLE
 * keep their names. Any other 503 stays ENDPOINT_UNREACHABLE.
 */
const earlyAnswersKeepTheirType: Change = (scenario, outcome) => {
  const type = earlyAnswerType(scenario);
  return type === undefined ? outcome : errorReply(scenario, type);
};

/** The body the Lambda received with its 200, after any redirect. */
function receivedBody(scenario: Scenario): unknown {
  const { web } = scenario;
  if (web.kind !== 'reply') {
    return undefined;
  }
  return web.redirect === true ? { redirectedMethod: 'GET' } : web.body;
}

function isAlexaEvent(body: unknown): boolean {
  const header = (body as Message | undefined)?.event?.header;
  return (
    typeof header?.namespace === 'string' && typeof header.name === 'string'
  );
}

function isObjectList(body: unknown, keys: readonly string[]): boolean {
  return (
    Array.isArray(body) &&
    body.every(
      (item: unknown) =>
        typeof item === 'object' &&
        item !== null &&
        keys.every(
          (key) => typeof (item as Record<string, unknown>)[key] === 'string',
        ),
    )
  );
}

/**
 * A 200 is used only when its body has the expected shape: an Alexa event
 * for commands and AcceptGrant, a list of endpoints with an endpointId for
 * Discover, a list of properties with a namespace and name for ReportState.
 * Anything else (an empty or HTML body, say) is INTERNAL_ERROR, or
 * ACCEPT_GRANT_FAILED for AcceptGrant.
 */
const unexpectedBodiesAreErrors: Change = (scenario, outcome) => {
  const answer = webAnswer(scenario);
  const isOk =
    answer.kind === 'redirect' ||
    (answer.kind === 'status' && (answer as { status: number }).status === 200);
  if (!isOk || scenario.kind === 'not-forwarded') {
    return outcome;
  }
  const isExpected = (body: unknown): boolean => {
    if (scenario.kind === 'command' || scenario.kind === 'accept-grant') {
      return isAlexaEvent(body);
    }
    return scenario.kind === 'discover'
      ? isObjectList(body, ['endpointId'])
      : isObjectList(body, ['namespace', 'name']);
  };
  if (isExpected(receivedBody(scenario))) {
    return outcome;
  }
  return scenario.kind === 'accept-grant'
    ? acceptGrantFailed(scenario)
    : errorReply(scenario, 'INTERNAL_ERROR');
};

function acceptGrantFailed(scenario: Scenario): Outcome {
  return {
    reply: {
      event: {
        header: {
          messageId: newMessageId(scenario),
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

/**
 * Redirects are not followed; the 3xx is an unexpected status
 * (INTERNAL_ERROR). handler.test.ts checks that only one request is made.
 */
const redirectsAreNotFollowed: Change = (scenario, outcome) =>
  webAnswer(scenario).kind === 'redirect' && scenario.kind === 'command'
    ? errorReply(scenario, 'INTERNAL_ERROR')
    : outcome;

/**
 * The web API's own AcceptGrant failure body (a 200 with an ErrorResponse)
 * is replaced by the Lambda's ACCEPT_GRANT_FAILED, which has a new
 * messageId; only an AcceptGrant.Response is passed through.
 */
const acceptGrantFailuresAreBuiltHere: Change = (scenario, outcome) => {
  const body = receivedBody(scenario) as Message | undefined;
  return scenario.kind === 'accept-grant' &&
    isAlexaEvent(body) &&
    body?.event?.header?.name !== 'AcceptGrant.Response'
    ? acceptGrantFailed(scenario)
    : outcome;
};

/**
 * The web API's AcceptGrant.Response is not passed through: the Lambda
 * answers with its own, with a new messageId and an empty payload.
 */
const acceptGrantResponsesAreBuiltHere: Change = (scenario, outcome) => {
  const reply = replyOf(outcome);
  return scenario.kind === 'accept-grant' &&
    reply?.event?.header?.name === 'AcceptGrant.Response'
    ? {
        reply: {
          event: {
            header: {
              messageId: newMessageId(scenario),
              namespace: 'Alexa.Authorization',
              name: 'AcceptGrant.Response',
              payloadVersion: '3',
            },
            payload: {},
          },
        },
      }
    : outcome;
};

const CHANGES: readonly Change[] = [
  newMessageIds,
  stateReportPayloadInEvent,
  errorResponsesEchoTheDirective,
  unforwardedWithoutEndpointIsAnswered,
  unknownNamesAreAnswered,
  statusesMapToErrorTypes,
  earlyAnswersKeepTheirType,
  unexpectedBodiesAreErrors,
  redirectsAreNotFollowed,
  acceptGrantFailuresAreBuiltHere,
  acceptGrantResponsesAreBuiltHere,
];

/** What the TypeScript handler does in a scenario. */
export function rewriteOutcome(scenario: Scenario): Outcome {
  return CHANGES.reduce(
    (outcome, change) => change(scenario, outcome),
    scenario.production,
  );
}
