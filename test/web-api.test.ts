import type { Agent } from 'node:https';

import { afterEach, describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';
import {
  KEEP_ALIVE_IDLE_MS,
  MAX_RESPONSE_BYTES,
  createKeepAliveAgent,
  createWebApi,
  type WebApi,
  type WebApiRequest,
} from '../src/web-api.js';

import { ACCEPT_GRANT, DISCOVER, REPORT_STATE, TURN_ON } from './directives.js';
import { startWebStub, type WebBehaviour, type WebStub } from './web-stub.js';

const TIMEOUT_MS = 1500;

const GET: WebApiRequest = {
  method: 'GET',
  path: '/api/v1/devices',
  token: 'token',
  isSafeToRepeat: true,
  timeoutMs: TIMEOUT_MS,
};

const POST: WebApiRequest = {
  method: 'POST',
  path: '/api/v1/command2',
  token: 'token',
  body: { directive: {} },
  isSafeToRepeat: false,
  timeoutMs: TIMEOUT_MS,
};

const OK: WebBehaviour = { kind: 'reply', status: 200, body: [] };

/** A web server that has closed every idle keep-alive connection. */
const CLOSES_REUSED: WebBehaviour = { ...OK, closeReusedConnections: true };

const opened: { stub: WebStub; agent: Agent }[] = [];

async function setUp(
  behaviour: WebBehaviour,
  options: { timeoutMs?: number; now?: () => number } = {},
): Promise<{ stub: WebStub; agent: Agent; webApi: WebApi }> {
  const stub = await startWebStub(behaviour);
  const agent = createKeepAliveAgent();
  opened.push({ stub, agent });
  const callWebApi = createWebApi({
    hostname: stub.hostname,
    agent,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  const webApi: WebApi = (request) =>
    callWebApi({
      ...request,
      timeoutMs: options.timeoutMs ?? request.timeoutMs,
    });
  return { stub, agent, webApi };
}

afterEach(async () => {
  for (const { stub, agent } of opened.splice(0)) {
    agent.destroy();
    await stub.close();
  }
});

describe('connection reuse', () => {
  it('sends calls in one environment over one TLS connection', async () => {
    const { stub, webApi } = await setUp(OK);
    const results = [];
    for (const request of [GET, POST, GET]) {
      results.push(await webApi(request));
    }
    expect(results.map((result) => result.reused)).toEqual([
      undefined,
      true,
      true,
    ]);
    expect(stub.connections()).toBe(1);
  });

  it('opens a new connection after a long idle gap instead of reusing one', async () => {
    let clock = 0;
    const { stub, webApi } = await setUp(CLOSES_REUSED, { now: () => clock });
    await webApi(POST);
    clock += KEEP_ALIVE_IDLE_MS + 1;
    await expect(webApi(POST)).resolves.toMatchObject({ status: 200 });
    expect(stub.connections()).toBe(2);
    expect(stub.requests).toHaveLength(2);
  });
});

describe('a reused connection closed by the server', () => {
  it('repeats a request that is safe to repeat, once, on a new connection', async () => {
    const { stub, webApi } = await setUp(CLOSES_REUSED);
    await webApi(GET);
    const result = await webApi(GET);
    expect(result).toMatchObject({ status: 200, retried: true });
    expect(result).not.toHaveProperty('reused');
    expect(stub.requests).toHaveLength(3);
    expect(stub.connections()).toBe(2);
  });

  it('never repeats a request that is not safe to repeat', async () => {
    const { stub, webApi } = await setUp(CLOSES_REUSED);
    await webApi(GET);
    await expect(webApi(POST)).resolves.toEqual({
      kind: 'failed',
      reason: 'network',
      reused: true,
    });
    expect(stub.requests).toHaveLength(2);
  });

  it('does not repeat once the time budget is spent', async () => {
    let clock = 0;
    const tick = (): number => (clock += 1000);
    const { stub, webApi } = await setUp(CLOSES_REUSED, {
      timeoutMs: 500,
      now: tick,
    });
    await webApi(GET);
    await expect(webApi(GET)).resolves.toEqual({
      kind: 'failed',
      reason: 'timeout',
      reused: true,
    });
    expect(stub.requests).toHaveLength(2);
  });

  it.each([
    ['Discover', DISCOVER, 2],
    ['ReportState', REPORT_STATE, 2],
    ['a command', TURN_ON, 1],
    ['AcceptGrant', ACCEPT_GRANT, 1],
  ])('sends %s this many times', async (_name, directive, times) => {
    const stub = await startWebStub(CLOSES_REUSED);
    const agent = createKeepAliveAgent();
    opened.push({ stub, agent });
    const handler = createHandler({
      config: {
        webApiHostname: stub.hostname,
        webApiTimeoutMs: TIMEOUT_MS,
        discoverTimeoutMs: TIMEOUT_MS,
      },
      agent,
      log: () => undefined,
    });
    await handler(TURN_ON as unknown as Directive);
    const before = stub.requests.length;
    await handler(directive as unknown as Directive);
    expect(stub.requests.length - before).toBe(times);
  });
});

describe('timeout', () => {
  it('gives up after the time budget', async () => {
    const { webApi } = await setUp({ kind: 'hang' }, { timeoutMs: 100 });
    const started = performance.now();
    await expect(webApi(GET)).resolves.toEqual({
      kind: 'failed',
      reason: 'timeout',
    });
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('sends nothing when no time is left', async () => {
    const { stub, webApi } = await setUp(OK, { timeoutMs: 0 });
    await expect(webApi(POST)).resolves.toEqual({
      kind: 'failed',
      reason: 'timeout',
    });
    expect(stub.requests).toHaveLength(0);
  });

  it('stops reading an answer larger than the limit', async () => {
    const { webApi } = await setUp({
      kind: 'reply',
      status: 200,
      body: 'x'.repeat(MAX_RESPONSE_BYTES + 1),
      contentType: 'text/plain',
    });
    await expect(webApi(GET)).resolves.toEqual({
      kind: 'failed',
      reason: 'network',
    });
  });

  it('reads an answer of exactly the limit', async () => {
    const { webApi } = await setUp({
      kind: 'reply',
      status: 200,
      body: 'x'.repeat(MAX_RESPONSE_BYTES),
      contentType: 'text/plain',
    });
    await expect(webApi(GET)).resolves.toMatchObject({ status: 200 });
  });

  it('reports an answer cut off part-way as a network failure', async () => {
    const { webApi } = await setUp({ kind: 'cut' });
    await expect(webApi(GET)).resolves.toEqual({
      kind: 'failed',
      reason: 'network',
    });
  });

  it('counts a slow body against the time budget', async () => {
    const { webApi } = await setUp(
      { kind: 'reply', status: 200, body: [], delayMs: 2000 },
      { timeoutMs: 100 },
    );
    await expect(webApi(GET)).resolves.toEqual({
      kind: 'failed',
      reason: 'timeout',
    });
  });

  it('reports a server that closes a new connection as a network failure', async () => {
    const { stub, webApi } = await setUp({ kind: 'reset' });
    await expect(webApi(GET)).resolves.toEqual({
      kind: 'failed',
      reason: 'network',
    });
    expect(stub.requests).toHaveLength(1);
  });
});

describe('the keep-alive agent', () => {
  it('checks the web API certificate', () => {
    const agent = createKeepAliveAgent();
    expect(agent.options.rejectUnauthorized).toBe(true);
    agent.destroy();
  });
});
