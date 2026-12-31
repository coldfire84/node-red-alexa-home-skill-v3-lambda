import {
  discoveryToken,
  endpointOf,
  endpointToken,
  granteeToken,
  type Directive,
} from './directive.js';
import {
  INVALID_DIRECTIVE,
  discoveryErrorFor,
  endpointErrorFor,
} from './errors.js';
import { consoleLogger, type LogEntry, type Logger } from './log.js';
import {
  acceptGrantError,
  discoverResponse,
  errorResponse,
  stateReport,
} from './responses.js';
import { routeOf, type Route } from './routes.js';
import type { Agent } from 'node:https';

import {
  createKeepAliveAgent,
  createWebApi,
  type WebApi,
  type WebApiRequest,
  type WebApiResult,
} from './web-api.js';
import type { LambdaConfig } from './config.js';

export type AlexaHandler = (event: Directive) => Promise<unknown>;

export interface HandlerDependencies {
  readonly config: LambdaConfig;
  /** The keep-alive agent; one per execution environment. */
  readonly agent?: Agent;
  readonly log?: Logger;
  readonly now?: () => number;
}

const HTTP_OK = 200;

/** Whether a body looks like a message to Alexa: it has event.header. */
function isAlexaEvent(body: unknown): boolean {
  if (typeof body !== 'object' || body === null) {
    return false;
  }
  const header = (body as { event?: { header?: Record<string, unknown> } })
    .event?.header;
  return (
    typeof header?.namespace === 'string' && typeof header.name === 'string'
  );
}

/** Whether a body is the web API's AcceptGrant.Response. */
function isAcceptGrantResponse(body: unknown): boolean {
  return (
    isAlexaEvent(body) &&
    (body as { event: { header: { name: string } } }).event.header.name ===
      'AcceptGrant.Response'
  );
}

/**
 * The body of a 200 response, when it has the shape the caller expects.
 * Undefined for any other answer; a 200 with an unexpected body then maps to
 * INTERNAL_ERROR, as no error type is listed for 200.
 */
function okBody(
  result: WebApiResult,
  isExpected: (body: unknown) => boolean,
): { body: unknown } | undefined {
  return result.kind === 'response' &&
    result.status === HTTP_OK &&
    isExpected(result.body)
    ? { body: result.body }
    : undefined;
}

type RouteHandler = (directive: Directive, webApi: WebApi) => Promise<unknown>;

const ROUTES: Readonly<Record<Route, RouteHandler>> = {
  'accept-grant': async (directive, webApi) => {
    const result = await webApi({
      method: 'POST',
      path: '/api/v1/authorization',
      token: granteeToken(directive),
      body: directive,
      isSafeToRepeat: false,
    });
    const ok = okBody(result, isAcceptGrantResponse);
    return ok === undefined ? acceptGrantError() : ok.body;
  },
  discover: async (directive, webApi) => {
    const result = await webApi({
      method: 'GET',
      path: '/api/v1/devices',
      token: discoveryToken(directive),
      isSafeToRepeat: true,
    });
    const ok = okBody(result, Array.isArray);
    return ok === undefined
      ? errorResponse(directive, discoveryErrorFor(result))
      : discoverResponse(directive, ok.body);
  },
  command: async (directive, webApi) => {
    const result = await webApi({
      method: 'POST',
      path: '/api/v1/command2',
      token: endpointToken(directive),
      body: directive,
      isSafeToRepeat: false,
    });
    const ok = okBody(result, isAlexaEvent);
    return ok === undefined
      ? errorResponse(directive, endpointErrorFor(result))
      : ok.body;
  },
  'report-state': async (directive, webApi) => {
    const result = await webApi({
      method: 'GET',
      path: `/api/v1/getstate/${endpointOf(directive).endpointId}`,
      token: endpointToken(directive),
      isSafeToRepeat: true,
    });
    const ok = okBody(result, Array.isArray);
    return ok === undefined
      ? errorResponse(directive, endpointErrorFor(result))
      : stateReport(directive, ok.body);
  },
  unsupported: (directive) =>
    Promise.resolve(errorResponse(directive, INVALID_DIRECTIVE)),
};

/**
 * Builds the Lambda handler: it routes each directive, calls the web API
 * where needed, and logs one line per directive.
 */
export function createHandler(dependencies: HandlerDependencies): AlexaHandler {
  const log = dependencies.log ?? consoleLogger;
  const now = dependencies.now ?? (() => performance.now());
  const callWebApi = createWebApi({
    hostname: dependencies.config.webApiHostname,
    timeoutMs: dependencies.config.webApiTimeoutMs,
    agent: dependencies.agent ?? createKeepAliveAgent(),
    now,
  });
  return async (event) => {
    const started = now();
    const { namespace, name } = event.directive.header;
    const route = routeOf(event.directive.header);
    let web: Pick<LogEntry, 'web' | 'webMs'> = {};
    const timedWebApi: WebApi = async (request: WebApiRequest) => {
      const sent = now();
      const result = await callWebApi(request);
      web = {
        web: result.kind === 'response' ? result.status : result.reason,
        webMs: Math.round(now() - sent),
      };
      return result;
    };
    const finish = (outcome: LogEntry['outcome']): void => {
      log({
        namespace,
        name,
        route,
        ...web,
        totalMs: Math.round(now() - started),
        outcome,
      });
    };
    try {
      const reply = await ROUTES[route](event, timedWebApi);
      finish('replied');
      return reply;
    } catch (error) {
      finish('threw');
      throw error;
    }
  };
}