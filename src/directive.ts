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

/** The endpoint of a directive that must have one. */
export function endpointOf(directive: Directive): DirectiveEndpoint {
  const { endpoint, header } = directive.directive;
  if (endpoint === undefined) {
    throw new TypeError(`${header.namespace}.${header.name} has no endpoint`);
  }
  return endpoint;
}

/** The user's access token for a directive that targets an endpoint. */
export function endpointToken(directive: Directive): string {
  return endpointOf(directive).scope?.token ?? '';
}

/** The user's access token for Discover. */
export function discoveryToken(directive: Directive): string {
  return directive.directive.payload?.scope?.token ?? '';
}

/** The user's access token for AcceptGrant. */
export function granteeToken(directive: Directive): string {
  return directive.directive.payload?.grantee?.token ?? '';
}
