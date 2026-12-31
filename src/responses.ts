import { randomUUID } from 'node:crypto';

import {
  endpointOf,
  endpointToken,
  isEndpoint,
  type Directive,
} from './directive.js';
import { ACCEPT_GRANT_FAILED, type AlexaError } from './errors.js';

/**
 * The messages this Lambda builds itself. Each has a new messageId; Alexa
 * requires one per message. Successful command replies come from the web
 * API and are passed through, with the directive's correlationToken and
 * endpointId.
 */

/** The Alexa Smart Home API version of every message. */
const ALEXA_PAYLOAD_VERSION = '3';

function header(directive: Directive) {
  return directive.directive.header;
}

export function discoverResponse(endpoints: unknown) {
  return {
    event: {
      header: {
        namespace: 'Alexa.Discovery',
        name: 'Discover.Response',
        payloadVersion: ALEXA_PAYLOAD_VERSION,
        messageId: randomUUID(),
      },
      payload: { endpoints },
    },
  };
}

export function stateReport(directive: Directive, properties: unknown) {
  const endpoint = endpointOf(directive);
  return {
    event: {
      header: {
        messageId: randomUUID(),
        correlationToken: header(directive).correlationToken,
        namespace: 'Alexa',
        name: 'StateReport',
        payloadVersion: ALEXA_PAYLOAD_VERSION,
      },
      endpoint: {
        scope: { type: 'BearerToken', token: endpointToken(directive) },
        endpointId: endpoint.endpointId,
        cookie: {},
      },
      payload: {},
    },
    context: { properties },
  };
}

/** The reply to an AcceptGrant the web API accepted. */
export function acceptGrantResponse() {
  return {
    event: {
      header: {
        messageId: randomUUID(),
        namespace: 'Alexa.Authorization',
        name: 'AcceptGrant.Response',
        payloadVersion: ALEXA_PAYLOAD_VERSION,
      },
      payload: {},
    },
  };
}

/** The ErrorResponse for AcceptGrant, in the Alexa.Authorization namespace. */
export function acceptGrantError() {
  return {
    event: {
      header: {
        messageId: randomUUID(),
        namespace: 'Alexa.Authorization',
        name: 'ErrorResponse',
        payloadVersion: ALEXA_PAYLOAD_VERSION,
      },
      payload: { ...ACCEPT_GRANT_FAILED },
    },
  };
}

/**
 * An Alexa.ErrorResponse to a directive. It echoes the directive's
 * correlationToken and endpointId when the directive has usable ones, as
 * Alexa requires of a synchronous reply.
 */
export function errorResponse(directive: Directive, error: AlexaError) {
  const { correlationToken } = header(directive) as {
    correlationToken?: unknown;
  };
  const { endpoint } = directive.directive as { endpoint?: unknown };
  return {
    event: {
      header: {
        namespace: 'Alexa',
        name: 'ErrorResponse',
        messageId: randomUUID(),
        ...(typeof correlationToken === 'string' ? { correlationToken } : {}),
        payloadVersion: ALEXA_PAYLOAD_VERSION,
      },
      ...(isEndpoint(endpoint)
        ? { endpoint: { endpointId: endpoint.endpointId } }
        : {}),
      payload: { ...error },
    },
  };
}
