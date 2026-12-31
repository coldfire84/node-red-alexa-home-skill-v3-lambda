/**
 * The parts of an Alexa directive this Lambda reads. Alexa sends the full
 * directive; the web API receives it unchanged.
 */
export interface Directive {
  readonly directive: {
    readonly header: DirectiveHeader;
    readonly endpoint?: DirectiveEndpoint;
    readonly payload?: DirectivePayload;
  };
}

export interface DirectiveHeader {
  readonly namespace: string;
  readonly name: string;
  readonly messageId: string;
  readonly payloadVersion?: string;
  readonly correlationToken?: string;
}

export interface DirectiveEndpoint {
  readonly endpointId: string;
  readonly scope?: BearerScope;
  readonly cookie?: Record<string, unknown>;
}

export interface BearerScope {
  readonly type: string;
  readonly token: string;
}

interface DirectivePayload {
  /** Discover. */
  readonly scope?: BearerScope;
  /** AcceptGrant. */
  readonly grantee?: BearerScope;
  readonly [key: string]: unknown;
}

/** Whether a value is an endpoint the handler can use: an object with an endpointId. */
export function isEndpoint(value: unknown): value is DirectiveEndpoint {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const { endpointId } = value as Record<string, unknown>;
  return typeof endpointId === 'string' && endpointId !== '';
}

/** The endpoint of a directive that must have one. */
export function endpointOf(directive: Directive): DirectiveEndpoint {
  const { endpoint } = directive.directive;
  if (!isEndpoint(endpoint)) {
    throw new TypeError('The directive has no usable endpoint');
  }
  return endpoint;
}

/** The scope types that carry the user's access token. */
const BEARER_TYPES: ReadonlySet<string> = new Set([
  'BearerToken',
  'BearerTokenWithPartition',
]);

/**
 * Visible ASCII characters only: what an OAuth bearer token is made of, and
 * safe in an Authorization header (no spaces, CR, LF or other controls).
 */
const HEADER_SAFE_TOKEN = /^[\x21-\x7e]+$/u;

/**
 * The access token in a scope, or '' when there is none the handler can
 * send: a missing scope, another scope type, a token that is not text, or
 * one with characters a header cannot carry.
 */
function tokenOf(scope: unknown): string {
  if (typeof scope !== 'object' || scope === null) {
    return '';
  }
  const { type, token } = scope as Record<string, unknown>;
  return typeof type === 'string' &&
    BEARER_TYPES.has(type) &&
    typeof token === 'string' &&
    HEADER_SAFE_TOKEN.test(token)
    ? token
    : '';
}

/** The part of a directive's payload named key, if the payload is an object. */
function payloadPart(directive: Directive, key: string): unknown {
  const { payload } = directive.directive as { payload?: unknown };
  return typeof payload === 'object' && payload !== null
    ? (payload as Record<string, unknown>)[key]
    : undefined;
}

/** The user's access token for a directive that targets an endpoint. */
export function endpointToken(directive: Directive): string {
  return tokenOf(endpointOf(directive).scope);
}

/** The user's access token for Discover. */
export function discoveryToken(directive: Directive): string {
  return tokenOf(payloadPart(directive, 'scope'));
}

/** The user's access token for AcceptGrant. */
export function granteeToken(directive: Directive): string {
  return tokenOf(payloadPart(directive, 'grantee'));
}
