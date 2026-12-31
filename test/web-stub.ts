import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:https';
import type { AddressInfo } from 'node:net';

/**
 * What the stand-in web API does with the request.
 *
 * - `reply`: answer with a status and body, optionally after a delay.
 *   `redirect` turns it into a 302 to `/redirected`, which answers
 *   `{ redirectedMethod }`. `closeReusedConnections` closes, without an
 *   answer, any connection on its second request, as a web server does
 *   when it has timed out an idle keep-alive connection.
 * - `hang`: never answer.
 * - `reset`: close the connection without answering.
 * - `cut`: start a 200 answer, then close the connection part-way.
 * - `refused`: nothing listens on the port.
 */
export type WebBehaviour =
  | {
      readonly kind: 'reply';
      readonly status: number;
      /** A string is sent as-is; anything else as JSON. */
      readonly body?: unknown;
      readonly contentType?: string;
      readonly delayMs?: number;
      readonly redirect?: boolean;
      readonly closeReusedConnections?: boolean;
    }
  | { readonly kind: 'hang' }
  | { readonly kind: 'reset' }
  | { readonly kind: 'cut' }
  | { readonly kind: 'refused' };

/** A request as the web API saw it. */
export interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly authorization: string | undefined;
  readonly contentType: string | undefined;
  readonly accept: string | undefined;
  /** The JSON body, or undefined when there was none. */
  readonly body: unknown;
}

export interface WebStub {
  /** host:port, as WEB_API_HOSTNAME. */
  readonly hostname: string;
  readonly requests: readonly RecordedRequest[];
  /** Every header of each request, in the same order as requests. */
  readonly headers: readonly Readonly<Record<string, unknown>>[];
  /** TLS connections opened so far. */
  connections(): number;
  close(): Promise<void>;
}

const REDIRECT_TARGET = '/redirected';
const HTTP_FOUND = 302;
const HTTP_OK = 200;

function tlsOptions(): { key: Buffer; cert: Buffer } {
  const key = process.env.LAMBDA_TEST_TLS_KEY;
  const cert = process.env.LAMBDA_TEST_TLS_CERT;
  if (key === undefined || cert === undefined) {
    throw new Error('test/tls-setup.ts did not run');
  }
  return { key: readFileSync(key), cert: readFileSync(cert) };
}

function serialise(body: unknown): string {
  if (body === undefined) {
    return '';
  }
  return typeof body === 'string' ? body : JSON.stringify(body);
}

function parseBody(text: string): unknown {
  return text === '' ? undefined : JSON.parse(text);
}

type Reply = Extract<WebBehaviour, { kind: 'reply' }>;

/** Answers as described; returns the timer of a delayed answer. */
function sendReply(
  behaviour: Reply,
  response: import('node:http').ServerResponse,
): NodeJS.Timeout[] {
  const headers: Record<string, string> = {};
  if (behaviour.contentType !== undefined) {
    headers['content-type'] = behaviour.contentType;
  }
  if (behaviour.redirect === true) {
    headers.location = REDIRECT_TARGET;
  }
  const status = behaviour.redirect === true ? HTTP_FOUND : behaviour.status;
  const send = (): void => {
    response.writeHead(status, headers);
    response.end(serialise(behaviour.body));
  };
  if (behaviour.delayMs === undefined) {
    send();
    return [];
  }
  return [setTimeout(send, behaviour.delayMs)];
}

/** Starts an answer and closes the connection before it is complete. */
function cutOff(response: import('node:http').ServerResponse): void {
  response.writeHead(HTTP_OK, { 'content-length': '100' });
  response.write('[');
  setImmediate(() => response.socket?.destroy());
}

/** Whether the stub closes the connection instead of answering. */
function closesWithoutAnswer(
  behaviour: WebBehaviour,
  isReused: boolean,
): boolean {
  return (
    behaviour.kind === 'reset' ||
    (behaviour.kind === 'reply' &&
      behaviour.closeReusedConnections === true &&
      isReused)
  );
}

async function listen(server: Server): Promise<string> {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return `127.0.0.1:${String((server.address() as AddressInfo).port)}`;
}

async function stop(server: Server): Promise<void> {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
}

/** Starts a stand-in web API that behaves as described for every request. */
export async function startWebStub(behaviour: WebBehaviour): Promise<WebStub> {
  const requests: RecordedRequest[] = [];
  const headers: Record<string, unknown>[] = [];
  const served = new WeakSet<object>();
  let connections = 0;
  const timers: NodeJS.Timeout[] = [];
  const reply = (
    response: import('node:http').ServerResponse,
    status: number,
    headers: Record<string, string>,
    body: string,
  ): void => {
    response.writeHead(status, headers);
    response.end(body);
  };
  const server = createServer(tlsOptions(), (request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const path = request.url ?? '';
      requests.push({
        method: request.method ?? '',
        path,
        authorization: request.headers.authorization,
        contentType: request.headers['content-type'],
        accept: request.headers.accept,
        body: parseBody(Buffer.concat(chunks).toString('utf8')),
      });
      headers.push({ ...request.headers });
      if (path === REDIRECT_TARGET) {
        reply(
          response,
          HTTP_OK,
          { 'content-type': 'application/json' },
          JSON.stringify({ redirectedMethod: request.method }),
        );
        return;
      }
      const isReused = served.has(request.socket);
      served.add(request.socket);
      if (behaviour.kind === 'cut') {
        cutOff(response);
        return;
      }
      if (closesWithoutAnswer(behaviour, isReused)) {
        request.socket.destroy();
        return;
      }
      if (behaviour.kind === 'reply') {
        timers.push(...sendReply(behaviour, response));
      }
    });
  });
  server.on('secureConnection', () => {
    connections += 1;
  });
  const hostname = await listen(server);
  if (behaviour.kind === 'refused') {
    await stop(server);
  }
  return {
    hostname,
    requests,
    headers,
    connections: () => connections,
    close: async () => {
      for (const timer of timers) {
        clearTimeout(timer);
      }
      if (server.listening) {
        await stop(server);
      }
    },
  };
}
