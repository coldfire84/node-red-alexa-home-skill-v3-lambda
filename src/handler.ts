import type { Agent } from 'node:https';

import { REPLY_MARGIN_MS, type LambdaConfig } from './config.js';
import {
  discoveryToken,
  endpointOf,
  endpointToken,
  granteeToken,
  isEndpoint,
  type Directive,
} from './directive.js';
import {
  INTERNAL_ERROR,
  INVALID_AUTHORIZATION_CREDENTIAL,
  INVALID_DIRECTIVE,
  commandErrorFor,
  discoveryErrorFor,
  endpointErrorFor,
} from './errors.js';
import { consoleLogger, type LogEntry, type Logger } from './log.js';
import {
  acceptGrantError,
  acceptGrantResponse,
  discoverResponse,
  errorResponse,
  stateReport,
} from './responses.js';
import { isKnownDirective, routeOf, type Route } from './routes.js';
import {
  createKeepAliveAgent,
  createWebApi,
  type WebApiRequest,
  type WebApiResult,
} from './web-api.js';

/** The part of the Lambda context object the handler reads. */
export interface InvocationContext {
  getRemainingTimeInMillis(): number;
}

export type AlexaHandler = (
  event: Directive,
  context?: InvocationContext,
) => Promise<unknown>;

export interface HandlerDependencies {
  readonly config: LambdaConfig;
  /** The keep-alive agent; one per execution environment. */
  readonly agent?: Agent;
  readonly log?: Logger;
  readonly now?: () => number;
  /** The time of day in epoch milliseconds, for X-Relay-Start. */
  readonly wallClock?: () => number;
}

const HTTP_OK = 200;

/** A message to Alexa, as far as the handler reads it. */
interface AlexaEvent {
  readonly event: {
    readonly header: { readonly namespace: string; readonly name: string };
  };
}

/** Whether a body looks like a message to Alexa: it has event.header. */
function isAlexaEvent(body: unknown): body is AlexaEvent {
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
function isAcceptGrantResponse(body: unknown): body is AlexaEvent {
  return (
    isAlexaEvent(body) &&
    body.event.header.namespace === 'Alexa.Authorization' &&
    body.event.header.name === 'AcceptGrant.Response'
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Discover: a list of endpoints, each with an endpointId. May be empty. */
function isEndpointList(body: unknown): boolean {
  return (
    Array.isArray(body) &&
    body.every(
      (endpoint) =>
        isObject(endpoint) &&
        typeof endpoint.endpointId === 'string' &&
        endpoint.endpointId !== '',
    )
  );
}

/** ReportState: a list of properties, each with a namespace and a name. */
function isPropertyList(body: unknown): boolean {
  return (
    Array.isArray(body) &&
    body.every(
      (property) =>
        isObject(property) &&
        typeof property.namespace === 'string' &&
        typeof property.name === 'string',
    )
  );
}

/**
 * The messages Alexa accepts as the synchronous reply to a command, as
 * namespace/name. The web API sends Alexa.Response, and
 * Alexa.SceneController.ActivationStarted for scenes; ErrorResponse and
 * DeactivationStarted are the other documented replies. It does not send
 * DeferredResponse.
 */
const COMMAND_REPLY_TYPES: ReadonlySet<string> = new Set([
  'Alexa/Response',
  'Alexa/ErrorResponse',
  'Alexa.SceneController/ActivationStarted',
  'Alexa.SceneController/DeactivationStarted',
]);

/**
 * The web API's reply to a command, for this directive. Its type must be
 * one Alexa accepts for a command; the correlationToken and endpointId the
 * web API echoes must be the directive's, and are filled in when it leaves
 * them out. Undefined for any other reply; that is INTERNAL_ERROR.
 */
function commandReply(body: AlexaEvent, directive: Directive): unknown {
  const { namespace, name } = body.event.header;
  if (!COMMAND_REPLY_TYPES.has(`${namespace}/${name}`)) {
    return undefined;
  }
  const { correlationToken } = directive.directive.header;
  const { endpointId } = endpointOf(directive);
  const event = body.event as AlexaEvent['event'] & {
    readonly header: Record<string, unknown>;
    readonly endpoint?: unknown;
  };
  const echoedToken = event.header.correlationToken;
  if (echoedToken !== undefined && echoedToken !== correlationToken) {
    return undefined;
  }
  const { endpoint } = event;
  if (
    endpoint !== undefined &&
    (!isObject(endpoint) ||
      (endpoint.endpointId !== undefined && endpoint.endpointId !== endpointId))
  ) {
    return undefined;
  }
  return {
    ...body,
    event: {
      ...event,
      header: { ...event.header, correlationToken },
      endpoint: { ...endpoint, endpointId },
    },
  };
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

/**
 * Whether the directive carries an access token the handler can send.
 * Without one the web API can only refuse the request, so it is not sent.
 */
function hasToken(token: string): boolean {
  return token !== '';
}

/** The web API as a route calls it; the handler sets the time budget. */
type RouteWebApi = (
  request: Omit<WebApiRequest, 'timeoutMs'>,
) => Promise<WebApiResult>;

/**
 * A route: the directive, the web API, and when the handler started, in
 * epoch milliseconds.
 */
type RouteHandler = (
  directive: Directive,
  webApi: RouteWebApi,
  startedAtMs: number,
) => Promise<unknown>;

const ROUTES: Readonly<Record<Route, RouteHandler>> = {
  'accept-grant': async (directive, webApi) => {
    const token = granteeToken(directive);
    if (!hasToken(token)) {
      return acceptGrantError();
    }
    const result = await webApi({
      method: 'POST',
      path: '/api/v1/authorization',
      token,
      body: directive,
      isSafeToRepeat: false,
    });
    // The web API's success is answered with the Lambda's own
    // AcceptGrant.Response; nothing else from its body is passed on.
    const ok = okBody(result, isAcceptGrantResponse);
    return ok === undefined ? acceptGrantError() : acceptGrantResponse();
  },
  discover: async (directive, webApi) => {
    const token = discoveryToken(directive);
    if (!hasToken(token)) {
      return errorResponse(directive, INVALID_AUTHORIZATION_CREDENTIAL);
    }
    const result = await webApi({
      method: 'GET',
      path: '/api/v1/devices',
      token,
      isSafeToRepeat: true,
    });
    const ok = okBody(result, isEndpointList);
    return ok === undefined
      ? errorResponse(directive, discoveryErrorFor(result))
      : discoverResponse(ok.body);
  },
  command: async (directive, webApi, startedAtMs) => {
    const token = endpointToken(directive);
    if (!hasToken(token)) {
      return errorResponse(directive, INVALID_AUTHORIZATION_CREDENTIAL);
    }
    const result = await webApi({
      method: 'POST',
      path: '/api/v1/command2',
      token,
      body: directive,
      // When the handler started, so the web API can time the hop from
      // here to it. The web API does not need it to answer.
      headers: { 'X-Relay-Start': String(startedAtMs) },
      isSafeToRepeat: false,
    });
    const ok = okBody(result, isAlexaEvent);
    if (ok === undefined) {
      return errorResponse(directive, commandErrorFor(result));
    }
    return (
      commandReply(ok.body as AlexaEvent, directive) ??
      errorResponse(directive, INTERNAL_ERROR)
    );
  },
  'report-state': async (directive, webApi) => {
    const token = endpointToken(directive);
    if (!hasToken(token)) {
      return errorResponse(directive, INVALID_AUTHORIZATION_CREDENTIAL);
    }
    const result = await webApi({
      method: 'GET',
      // Alexa allows characters such as ?, # and spaces in an endpoint ID.
      path: `/api/v1/getstate/${encodeURIComponent(endpointOf(directive).endpointId)}`,
      token,
      isSafeToRepeat: true,
    });
    const ok = okBody(result, isPropertyList);
    return ok === undefined
      ? errorResponse(directive, endpointErrorFor(result))
      : stateReport(directive, ok.body);
  },
  unsupported: (directive) =>
    Promise.resolve(errorResponse(directive, INVALID_DIRECTIVE)),
};

/** The Alexa Smart Home API version the handler answers. */
const PAYLOAD_VERSION = '3';

/**
 * The directive's header, when the event has a version 3 header with a
 * messageId, a namespace and a name. Alexa always sends one; anything else
 * did not come from Alexa.
 */
function headerOf(
  event: unknown,
): Directive['directive']['header'] | undefined {
  const directive = (event as { directive?: unknown } | null)?.directive;
  const header = (directive as { header?: unknown } | null | undefined)?.header;
  if (typeof header !== 'object' || header === null) {
    return undefined;
  }
  const { namespace, name, messageId, payloadVersion } = header as Record<
    string,
    unknown
  >;
  return typeof namespace === 'string' &&
    typeof name === 'string' &&
    typeof messageId === 'string' &&
    messageId !== '' &&
    payloadVersion === PAYLOAD_VERSION
    ? (header as Directive['directive']['header'])
    : undefined;
}

/** Routes whose reply Alexa matches to the directive by correlationToken. */
function needsCorrelation(route: Route): boolean {
  return route === 'command' || route === 'report-state';
}

/**
 * The route for a directive. A command or ReportState must name its
 * endpoint; one that does not is answered INVALID_DIRECTIVE, as any other
 * directive the handler cannot forward.
 */
function routeFor(
  header: Directive['directive']['header'],
  event: Directive,
): Route {
  const route = routeOf(header);
  return needsCorrelation(route) && !isEndpoint(event.directive.endpoint)
    ? 'unsupported'
    : route;
}

/**
 * Whether the directive can be answered at all: Alexa discards a reply to
 * a command or ReportState that does not carry its correlationToken.
 */
function canCorrelate(header: Directive['directive']['header']): boolean {
  const { correlationToken } = header as { correlationToken?: unknown };
  return (
    !needsCorrelation(routeOf(header)) ||
    (typeof correlationToken === 'string' && correlationToken !== '')
  );
}

/**
 * The time budget for a web API call: the route's own budget, cut short so
 * that REPLY_MARGIN_MS is left before the function timeout.
 */
function budgetFor(
  route: Route,
  config: LambdaConfig,
  context: InvocationContext | undefined,
): number {
  const routeBudget =
    route === 'discover' ? config.discoverTimeoutMs : config.webApiTimeoutMs;
  if (context === undefined) {
    return routeBudget;
  }
  return Math.min(
    routeBudget,
    context.getRemainingTimeInMillis() - REPLY_MARGIN_MS,
  );
}

/**
 * Builds the Lambda handler: it routes each directive, calls the web API
 * where needed with the budget for its request type, and logs one line per
 * directive.
 */
export function createHandler(dependencies: HandlerDependencies): AlexaHandler {
  const log = dependencies.log ?? consoleLogger;
  const now = dependencies.now ?? (() => performance.now());
  const wallClock = dependencies.wallClock ?? Date.now;
  const { config } = dependencies;
  const callWebApi = createWebApi({
    hostname: config.webApiHostname,
    agent: dependencies.agent ?? createKeepAliveAgent(),
    now,
  });
  return async (event, context) => {
    const startedAtMs = wallClock();
    const started = now();
    const header = headerOf(event);
    if (header === undefined || !canCorrelate(header)) {
      log({
        route: 'none',
        totalMs: Math.round(now() - started),
        outcome: 'rejected',
      });
      throw new TypeError(
        'The event is not an Alexa directive this function can answer: it needs a version 3 directive.header with a messageId, a namespace and a name, and a correlationToken for a command or ReportState',
      );
    }
    // Only a known directive's name is logged: any other came from the event.
    const named = isKnownDirective(header)
      ? { namespace: header.namespace, name: header.name }
      : {};
    const route = routeFor(header, event);
    let web: Pick<LogEntry, 'web' | 'webMs' | 'reused' | 'retried'> = {};
    const timedWebApi: RouteWebApi = async (request) => {
      const sent = now();
      const result = await callWebApi({
        ...request,
        timeoutMs: budgetFor(route, config, context),
      });
      web = {
        web: result.kind === 'response' ? result.status : result.reason,
        webMs: Math.round(now() - sent),
        reused: result.reused === true,
        retried: result.retried === true,
      };
      return result;
    };
    const finish = (outcome: LogEntry['outcome']): void => {
      log({
        ...named,
        route,
        ...web,
        totalMs: Math.round(now() - started),
        outcome,
      });
    };
    try {
      const reply = await ROUTES[route](event, timedWebApi, startedAtMs);
      finish('replied');
      return reply;
    } catch (error) {
      finish('threw');
      throw error;
    }
  };
}
