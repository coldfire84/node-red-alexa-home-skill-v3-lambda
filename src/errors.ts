import type { WebApiResult } from './web-api.js';

/**
 * Alexa error types and how web API answers map to them. The messages are
 * for logs and troubleshooting; Alexa does not read them out.
 */

/** An Alexa error type with its message. */
export interface AlexaError {
  readonly type: string;
  readonly message: string;
}

function alexaError(type: string, message: string): AlexaError {
  return { type, message };
}

export const ACCEPT_GRANT_FAILED = alexaError(
  'ACCEPT_GRANT_FAILED',
  'Failed to handle the AcceptGrant directive',
);
export const ENDPOINT_UNREACHABLE = alexaError(
  'ENDPOINT_UNREACHABLE',
  'Target endpoint unavailable.',
);
export const INTERNAL_ERROR = alexaError(
  'INTERNAL_ERROR',
  'The web API returned an unexpected response.',
);
export const INVALID_AUTHORIZATION_CREDENTIAL = alexaError(
  'INVALID_AUTHORIZATION_CREDENTIAL',
  'Authentication failure.',
);
export const INVALID_DIRECTIVE = alexaError(
  'INVALID_DIRECTIVE',
  'Command or directive not supported by this endpoint',
);
const NO_SUCH_ENDPOINT = alexaError(
  'NO_SUCH_ENDPOINT',
  'No such device or endpoint.',
);
const RATE_LIMIT_EXCEEDED = alexaError(
  'RATE_LIMIT_EXCEEDED',
  'Too many requests for this account.',
);
const TEMPERATURE_VALUE_OUT_OF_RANGE = alexaError(
  'TEMPERATURE_VALUE_OUT_OF_RANGE',
  'The requested temperature is out of range.',
);
const VALUE_OUT_OF_RANGE = alexaError(
  'VALUE_OUT_OF_RANGE',
  'The requested value is out of range.',
);

/** The web API's status codes, as it uses them today. */
const WEB_STATUS = {
  unauthorised: 401,
  notFound: 404,
  temperatureOutOfRange: 416,
  valueOutOfRange: 417,
  unsupportedDirective: 418,
  rateLimited: 429,
  nodeRedFailed: 503,
  nodeRedTimedOut: 504,
} as const;

/*
 * When no answer comes, the function cannot tell why: the web API may be
 * slow, Node-RED may be offline, or the device's nodes may be disabled.
 * Commands and ReportState then answer ENDPOINT_UNREACHABLE, which Alexa
 * reads as the device not responding. BRIDGE_UNREACHABLE is kept for the
 * web API's early answer, which says Node-RED is offline.
 */
const NO_ANSWER_IN_TIME = 'No answer from the web API in time.';
const NO_CONNECTION = 'Could not connect to the web API.';
const NODE_RED_TIMED_OUT = 'No answer from Node-RED in time.';

/** Commands and ReportState. */
const ENDPOINT_ERRORS: ReadonlyMap<number, AlexaError> = new Map([
  [WEB_STATUS.unauthorised, INVALID_AUTHORIZATION_CREDENTIAL],
  [WEB_STATUS.notFound, NO_SUCH_ENDPOINT],
  [WEB_STATUS.temperatureOutOfRange, TEMPERATURE_VALUE_OUT_OF_RANGE],
  [WEB_STATUS.valueOutOfRange, VALUE_OUT_OF_RANGE],
  [WEB_STATUS.unsupportedDirective, INVALID_DIRECTIVE],
  [WEB_STATUS.rateLimited, RATE_LIMIT_EXCEEDED],
  [WEB_STATUS.nodeRedFailed, ENDPOINT_UNREACHABLE],
  [
    WEB_STATUS.nodeRedTimedOut,
    alexaError('ENDPOINT_UNREACHABLE', NODE_RED_TIMED_OUT),
  ],
]);

/** Commands and ReportState, when the web API gave no answer. */
const ENDPOINT_NO_ANSWER = {
  timeout: alexaError('ENDPOINT_UNREACHABLE', NO_ANSWER_IN_TIME),
  network: alexaError('ENDPOINT_UNREACHABLE', NO_CONNECTION),
} as const;

/*
 * Discover allows only BRIDGE_UNREACHABLE, EXPIRED_AUTHORIZATION_CREDENTIAL,
 * INSUFFICIENT_PERMISSIONS, INTERNAL_ERROR and INVALID_AUTHORIZATION_CREDENTIAL
 * (Alexa.Discovery documentation). ENDPOINT_UNREACHABLE is not one of
 * them, so no answer stays BRIDGE_UNREACHABLE there.
 */
const DISCOVERY_ERRORS: ReadonlyMap<number, AlexaError> = new Map([
  [WEB_STATUS.unauthorised, INVALID_AUTHORIZATION_CREDENTIAL],
  [
    WEB_STATUS.nodeRedTimedOut,
    alexaError('BRIDGE_UNREACHABLE', NODE_RED_TIMED_OUT),
  ],
]);

const DISCOVERY_NO_ANSWER = {
  timeout: alexaError('BRIDGE_UNREACHABLE', NO_ANSWER_IN_TIME),
  network: alexaError('BRIDGE_UNREACHABLE', NO_CONNECTION),
} as const;

function errorFor(
  errors: ReadonlyMap<number, AlexaError>,
  noAnswer: Readonly<Record<'timeout' | 'network', AlexaError>>,
  result: WebApiResult,
): AlexaError {
  if (result.kind === 'failed') {
    return noAnswer[result.reason];
  }
  return errors.get(result.status) ?? INTERNAL_ERROR;
}

/**
 * The web API's early answers to a command: a 503 at once, with the body
 * exactly {"error": "<reason>"}, when the command cannot be delivered.
 */
const EARLY_ANSWERS: ReadonlyMap<string, AlexaError> = new Map([
  [
    'SERVICE',
    alexaError(
      'INTERNAL_ERROR',
      'The service could not pass the command to Node-RED.',
    ),
  ],
  [
    'BRIDGE_UNREACHABLE',
    alexaError('BRIDGE_UNREACHABLE', 'Node-RED is offline.'),
  ],
  [
    'ENDPOINT_UNREACHABLE',
    alexaError(
      'ENDPOINT_UNREACHABLE',
      'The device is not available in Node-RED.',
    ),
  ],
]);

/** The error an early answer names, or undefined for any other answer. */
function earlyAnswerOf(result: WebApiResult): AlexaError | undefined {
  if (
    result.kind !== 'response' ||
    result.status !== WEB_STATUS.nodeRedFailed ||
    typeof result.body !== 'object' ||
    result.body === null ||
    Array.isArray(result.body)
  ) {
    return undefined;
  }
  const keys = Object.keys(result.body);
  const reason = (result.body as { error?: unknown }).error;
  return keys.length === 1 && keys[0] === 'error' && typeof reason === 'string'
    ? EARLY_ANSWERS.get(reason)
    : undefined;
}

/** The error for a command or ReportState the web API did not answer with 200. */
export function endpointErrorFor(result: WebApiResult): AlexaError {
  return errorFor(ENDPOINT_ERRORS, ENDPOINT_NO_ANSWER, result);
}

/**
 * The error for a command the web API did not answer with 200: the early
 * answer's own type when it sent one, otherwise as for endpointErrorFor.
 */
export function commandErrorFor(result: WebApiResult): AlexaError {
  return earlyAnswerOf(result) ?? endpointErrorFor(result);
}

/** The error for a Discover the web API did not answer with 200. */
export function discoveryErrorFor(result: WebApiResult): AlexaError {
  return errorFor(DISCOVERY_ERRORS, DISCOVERY_NO_ANSWER, result);
}
