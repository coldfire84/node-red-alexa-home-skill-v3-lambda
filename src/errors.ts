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
export const BRIDGE_UNREACHABLE = alexaError(
  'BRIDGE_UNREACHABLE',
  'Unable to reach endpoint because Node-RED Bridge appears to be offline',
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

/** Commands and ReportState. */
const ENDPOINT_ERRORS: ReadonlyMap<number, AlexaError> = new Map([
  [WEB_STATUS.unauthorised, INVALID_AUTHORIZATION_CREDENTIAL],
  [WEB_STATUS.notFound, NO_SUCH_ENDPOINT],
  [WEB_STATUS.temperatureOutOfRange, TEMPERATURE_VALUE_OUT_OF_RANGE],
  [WEB_STATUS.valueOutOfRange, VALUE_OUT_OF_RANGE],
  [WEB_STATUS.unsupportedDirective, INVALID_DIRECTIVE],
  [WEB_STATUS.rateLimited, RATE_LIMIT_EXCEEDED],
  [WEB_STATUS.nodeRedFailed, ENDPOINT_UNREACHABLE],
  [WEB_STATUS.nodeRedTimedOut, BRIDGE_UNREACHABLE],
]);

/** Discover allows only a few error types (Alexa.Discovery documentation). */
const DISCOVERY_ERRORS: ReadonlyMap<number, AlexaError> = new Map([
  [WEB_STATUS.unauthorised, INVALID_AUTHORIZATION_CREDENTIAL],
  [WEB_STATUS.nodeRedTimedOut, BRIDGE_UNREACHABLE],
]);

function errorFor(
  errors: ReadonlyMap<number, AlexaError>,
  result: WebApiResult,
): AlexaError {
  if (result.kind === 'failed') {
    return BRIDGE_UNREACHABLE;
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
  return errorFor(ENDPOINT_ERRORS, result);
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
  return errorFor(DISCOVERY_ERRORS, result);
}
