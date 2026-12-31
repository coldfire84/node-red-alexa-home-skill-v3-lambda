import { Agent, request as httpsRequest } from 'node:https';
import type { ClientRequest, IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

/**
 * The client for the web API (/api/v1/...). The paths, headers and bodies
 * are the web API's existing contract and must not change.
 *
 * It uses node:https with one keep-alive agent per execution environment,
 * created when the module loads, so warm invocations reuse the TLS
 * connection and the first call loads nothing lazily.
 */

/** What came back from the web API. */
export type WebApiResult =
  | {
      readonly kind: 'response';
      readonly status: number;
      /** Parsed JSON, or the raw text when the body is not JSON. */
      readonly body: unknown;
      /** The answer came over a connection kept from an earlier call. */
      readonly reused?: true;
      /** The request was sent again after a reused connection closed. */
      readonly retried?: true;
    }
  | {
      readonly kind: 'failed';
      /** No answer within the timeout, or no connection at all. */
      readonly reason: 'timeout' | 'network';
      readonly reused?: true;
      readonly retried?: true;
    };

export interface WebApiRequest {
  readonly method: 'GET' | 'POST';
  readonly path: string;
  /** The user's access token, sent as a bearer token. */
  readonly token: string;
  /** Sent as JSON. */
  readonly body?: unknown;
  /** More headers to send with the request. */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * Whether the request may be sent again when a reused keep-alive
   * connection turns out to be closed before any answer. Only for requests
   * that change nothing (Discover, ReportState): a command or AcceptGrant
   * may already have been delivered, so it is never repeated.
   */
  readonly isSafeToRepeat: boolean;
  /**
   * The time budget for the whole call, including a repeat after a closed
   * connection. With no time left the request is not sent.
   */
  readonly timeoutMs: number;
}

export interface WebApiOptions {
  /** host or host:port */
  readonly hostname: string;
  readonly agent: Agent;
  readonly now?: () => number;
}

export type WebApi = (request: WebApiRequest) => Promise<WebApiResult>;

/** The Accept header the web API has always received. */
const ACCEPT = 'application/json, text/plain, */*';

/**
 * How long an idle connection is kept. Proxies in front of a web server
 * close idle connections after a few minutes, and the network path out of
 * Lambda may close them sooner. One minute keeps bursts of commands on one
 * connection while staying well clear of both.
 */
export const KEEP_ALIVE_IDLE_MS = 60_000;

/**
 * Lambda handles one invocation at a time per execution environment, so
 * one connection is in use at a time; a small bound guards against leaks.
 */
const MAX_SOCKETS = 4;
const MAX_FREE_SOCKETS = 1;

/** The agent for the execution environment. */
export function createKeepAliveAgent(): Agent {
  return new Agent({
    keepAlive: true,
    maxSockets: MAX_SOCKETS,
    maxFreeSockets: MAX_FREE_SOCKETS,
    // Idle (free) sockets are closed after this long. While the
    // environment is frozen no timer runs, so createWebApi also drops
    // connections that sat idle for longer before reusing one.
    timeout: KEEP_ALIVE_IDLE_MS,
    scheduling: 'lifo',
    // Node's default, set here so it cannot be lost: the web API's
    // certificate must be valid for its host name.
    rejectUnauthorized: true,
  });
}

function parseBody(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function headersFor(request: WebApiRequest, body: string | undefined) {
  const headers: Record<string, string> = {
    ...request.headers,
    Accept: ACCEPT,
    Authorization: `Bearer ${request.token}`,
  };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(Buffer.byteLength(body));
  }
  return headers;
}

/** One attempt: an answer, or why there was none. */
type Attempt =
  WebApiResult | { readonly kind: 'stale-connection'; readonly retried?: true };

const STALE_CONNECTION_CODES: ReadonlySet<string> = new Set([
  'ECONNRESET',
  'EPIPE',
]);

/** A reused keep-alive connection the server had already closed. */
function isStaleConnection(request: ClientRequest, error: unknown): boolean {
  const code = String((error as NodeJS.ErrnoException).code);
  return request.reusedSocket && STALE_CONNECTION_CODES.has(code);
}

/**
 * The largest answer read from the web API: Lambda's limit for the reply
 * to a synchronous invocation. A larger one could not be passed on, and
 * reading it could exhaust a small function's memory.
 */
export const MAX_RESPONSE_BYTES = 6 * 1024 * 1024;

function readResponse(response: IncomingMessage): Promise<WebApiResult> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    response.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_RESPONSE_BYTES) {
        response.destroy();
        reject(new Error('The answer is larger than MAX_RESPONSE_BYTES'));
        return;
      }
      chunks.push(chunk);
    });
    response.on('error', reject);
    response.on('end', () => {
      resolve({
        kind: 'response',
        status: Number(response.statusCode),
        body: parseBody(Buffer.concat(chunks).toString('utf8')),
      });
    });
  });
}

interface Target {
  readonly host: string;
  readonly port: number | undefined;
}

function targetOf(hostname: string): Target {
  const url = new URL(`https://${hostname}`);
  return {
    host: url.hostname,
    port: url.port === '' ? undefined : Number(url.port),
  };
}

function attempt(
  options: WebApiOptions & Target,
  request: WebApiRequest,
  timeLeftMs: number,
): Promise<Attempt> {
  const body =
    request.body === undefined ? undefined : JSON.stringify(request.body);
  return new Promise((resolve) => {
    const outgoing = httpsRequest({
      host: options.host,
      port: options.port,
      path: request.path,
      method: request.method,
      headers: headersFor(request, body),
      agent: options.agent,
    });
    // node:https never follows redirects: a 3xx is returned like any other
    // status, and the bearer token goes to the web API host only.
    const settle = (result: Attempt): void => {
      clearTimeout(timer);
      resolve(result);
    };
    // The budget covers the whole exchange, body included.
    const timer = setTimeout(() => {
      settle({ kind: 'failed', reason: 'timeout' });
      outgoing.destroy();
    }, timeLeftMs);
    let hasResponse = false;
    outgoing.on('response', (response) => {
      hasResponse = true;
      const reused = outgoing.reusedSocket;
      readResponse(response).then(
        (result) => {
          settle(reused ? { ...result, reused: true } : result);
        },
        () => {
          settle({ kind: 'failed', reason: 'network' });
          outgoing.destroy();
        },
      );
    });
    outgoing.on('error', (error) => {
      settle(
        !hasResponse && isStaleConnection(outgoing, error)
          ? { kind: 'stale-connection' }
          : { kind: 'failed', reason: 'network' },
      );
    });
    outgoing.end(body);
  });
}

/** Closes idle connections, so the next request opens a fresh one. */
function dropIdleConnections(agent: Agent): void {
  const idle = Object.values(agent.freeSockets)
    .flat()
    .filter((socket): socket is Socket => socket !== undefined);
  for (const socket of idle) {
    socket.destroy();
  }
}

export function createWebApi(options: WebApiOptions): WebApi {
  const target = { ...options, ...targetOf(options.hostname) };
  const now = options.now ?? (() => performance.now());
  let lastAnswerAt = Number.NEGATIVE_INFINITY;
  return async (request) => {
    if (request.timeoutMs <= 0) {
      return { kind: 'failed', reason: 'timeout' };
    }
    const started = now();
    if (started - lastAnswerAt > KEEP_ALIVE_IDLE_MS) {
      // The environment may have been frozen with an idle connection that
      // the network has since closed; don't reuse it.
      dropIdleConnections(options.agent);
    }
    let result = await attempt(target, request, request.timeoutMs);
    if (result.kind === 'stale-connection' && request.isSafeToRepeat) {
      const timeLeftMs = request.timeoutMs - (now() - started);
      result =
        timeLeftMs > 0
          ? { ...(await attempt(target, request, timeLeftMs)), retried: true }
          : { kind: 'failed', reason: 'timeout', reused: true };
    }
    if (result.kind === 'stale-connection') {
      return {
        kind: 'failed',
        reason: 'network',
        reused: true,
        ...(result.retried === true ? { retried: true } : {}),
      };
    }
    if (result.kind === 'response') {
      lastAnswerAt = now();
    }
    return result;
  };
}
