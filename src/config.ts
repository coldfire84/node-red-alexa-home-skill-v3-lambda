/**
 * Settings from the function's environment variables.
 *
 * - WEB_API_HOSTNAME (required): the web API's host name, optionally with a
 *   port. Requests go to https://<WEB_API_HOSTNAME>/api/v1/...
 * - WEB_API_TIMEOUT_MS: how long to wait for the web API, in milliseconds.
 *   Defaults to 1500. It must stay below the function timeout, which is set
 *   where the function is deployed.
 */
export interface LambdaConfig {
  readonly webApiHostname: string;
  readonly webApiTimeoutMs: number;
}

/** How long to wait for the web API by default, in milliseconds. */
export const DEFAULT_WEB_API_TIMEOUT_MS = 1500;

export type Environment = Readonly<Record<string, string | undefined>>;

function positiveInteger(name: string, value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(
      `${name} must be a positive whole number of milliseconds; got "${value}"`,
    );
  }
  return parsed;
}

export function loadConfig(environment: Environment): LambdaConfig {
  const hostname = environment.WEB_API_HOSTNAME?.trim() ?? '';
  if (hostname === '') {
    throw new Error('WEB_API_HOSTNAME is not set');
  }
  const timeout = environment.WEB_API_TIMEOUT_MS;
  return {
    webApiHostname: hostname,
    webApiTimeoutMs:
      timeout === undefined || timeout === ''
        ? DEFAULT_WEB_API_TIMEOUT_MS
        : positiveInteger('WEB_API_TIMEOUT_MS', timeout),
  };
}