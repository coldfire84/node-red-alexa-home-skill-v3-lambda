/**
 * Settings from the function's environment variables, read once at INIT.
 *
 * - WEB_API_HOSTNAME (required): the web API's host name, optionally with a
 *   port. Requests go to https://<WEB_API_HOSTNAME>/api/v1/...
 * - WEB_API_TIMEOUT_MS: how long to wait for the web API on a command,
 *   ReportState or AcceptGrant, in milliseconds. Defaults to 1500.
 * - WEB_API_DISCOVER_TIMEOUT_MS: how long to wait for the web API on
 *   Discover, in milliseconds. Defaults to 5000.
 *
 * Each budget must leave REPLY_MARGIN_MS before the function timeout, so the
 * function always has time to reply.
 */
export interface LambdaConfig {
  readonly webApiHostname: string;
  readonly webApiTimeoutMs: number;
  readonly discoverTimeoutMs: number;
}

export type Environment = Readonly<Record<string, string | undefined>>;

/** How long to wait for the web API on a command, ReportState or AcceptGrant. */
export const DEFAULT_WEB_API_TIMEOUT_MS = 1500;

/** How long to wait for the web API's device list on Discover. */
export const DEFAULT_DISCOVER_TIMEOUT_MS = 5000;

/**
 * The function timeout this handler is deployed with. Each budget must fit
 * inside it with REPLY_MARGIN_MS to spare.
 */
export const FUNCTION_TIMEOUT_MS = 6000;

/**
 * Time kept back from the function timeout to build the reply and log it.
 * Also kept back from the time Lambda reports as left in an invocation.
 */
export const REPLY_MARGIN_MS = 500;

/** The longest budget a variable may set. */
export const MAX_BUDGET_MS = FUNCTION_TIMEOUT_MS - REPLY_MARGIN_MS;

function budget(
  environment: Environment,
  name: string,
  defaultMs: number,
): number {
  const value = environment[name];
  if (value === undefined || value === '') {
    return defaultMs;
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive whole number of milliseconds`);
  }
  if (parsed > MAX_BUDGET_MS) {
    throw new Error(
      `${name} must be at most ${String(MAX_BUDGET_MS)} ms, to reply before the ${String(FUNCTION_TIMEOUT_MS)} ms function timeout`,
    );
  }
  return parsed;
}

/** A DNS name or IPv4 address, with an optional port. */
const HOST_AND_PORT =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::(\d{1,5}))?$/iu;
const MAX_PORT = 65_535;

function checkedHostname(value: string): string {
  const match = HOST_AND_PORT.exec(value);
  const port = match?.[1] === undefined ? undefined : Number(match[1]);
  if (match === null || (port !== undefined && (port < 1 || port > MAX_PORT))) {
    // The value is not quoted: a credential pasted here by mistake would
    // otherwise reach the logs.
    throw new Error(
      'WEB_API_HOSTNAME must be a host name, optionally with :port, and nothing else',
    );
  }
  return value;
}

export function loadConfig(environment: Environment): LambdaConfig {
  const hostname = environment.WEB_API_HOSTNAME?.trim() ?? '';
  if (hostname === '') {
    throw new Error('WEB_API_HOSTNAME is not set');
  }
  checkedHostname(hostname);
  return {
    webApiHostname: hostname,
    webApiTimeoutMs: budget(
      environment,
      'WEB_API_TIMEOUT_MS',
      DEFAULT_WEB_API_TIMEOUT_MS,
    ),
    discoverTimeoutMs: budget(
      environment,
      'WEB_API_DISCOVER_TIMEOUT_MS',
      DEFAULT_DISCOVER_TIMEOUT_MS,
    ),
  };
}
