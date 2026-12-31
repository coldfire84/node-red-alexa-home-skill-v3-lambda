import { describe, expect, it, vi } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';
import type { LogEntry } from '../src/log.js';
import { consoleLogger, levelOf } from '../src/log.js';
import { createKeepAliveAgent } from '../src/web-api.js';

import {
  ACCESS_TOKEN,
  REPORT_STATE,
  TURN_ON,
  UNKNOWN_DISCOVERY,
  WEB_STATE_PROPERTIES,
  webCommandResponse,
} from './directives.js';
import { invokeRewrite } from './harness.js';
import { startWebStub, type WebBehaviour } from './web-stub.js';

async function logsFor(
  directive: unknown,
  web: WebBehaviour,
): Promise<LogEntry[]> {
  const entries: LogEntry[] = [];
  const stub = await startWebStub(web);
  try {
    await invokeRewrite(directive, stub.hostname, (entry) =>
      entries.push(entry),
    ).catch(() => undefined);
  } finally {
    await stub.close();
  }
  return entries;
}

describe('logging', () => {
  it('logs one line per directive with the web status and timings', async () => {
    const entries = await logsFor(REPORT_STATE, {
      kind: 'reply',
      status: 200,
      body: WEB_STATE_PROPERTIES,
    });
    expect(entries).toEqual([
      {
        namespace: 'Alexa',
        name: 'ReportState',
        route: 'report-state',
        web: 200,
        webMs: expect.any(Number) as unknown,
        reused: false,
        retried: false,
        totalMs: expect.any(Number) as unknown,
        outcome: 'replied',
      },
    ]);
  });

  it('logs why the web API gave no answer', async () => {
    const [entry] = await logsFor(TURN_ON, { kind: 'refused' });
    expect(entry).toMatchObject({ web: 'network', outcome: 'replied' });
  });

  it('logs a directive answered without the web API', async () => {
    const [entry] = await logsFor(UNKNOWN_DISCOVERY, { kind: 'hang' });
    // Not a directive Alexa sends: its name is not logged.
    expect(entry).toEqual({
      route: 'unsupported',
      totalMs: expect.any(Number) as unknown,
      outcome: 'replied',
    });
  });

  it.each([
    ['in a forwarded namespace', 'Alexa.PowerController', 'test-secret-name'],
    ['in an unknown namespace', 'test-secret-namespace', 'TurnOn'],
  ])(
    'logs only the route for a directive name Alexa does not send: %s',
    async (_name, namespace, name) => {
      const directive = structuredClone(TURN_ON);
      Object.assign(directive.directive.header, { namespace, name });
      const entries = await logsFor(directive, {
        kind: 'reply',
        status: 200,
        body: webCommandResponse(TURN_ON),
      });
      expect(entries).toHaveLength(1);
      expect(entries[0]).not.toHaveProperty('namespace');
      expect(entries[0]).not.toHaveProperty('name');
      expect(JSON.stringify(entries)).not.toContain('test-secret');
    },
  );

  it('logs a directive the handler could not answer', async () => {
    const broken = {
      ...REPORT_STATE.directive,
      endpoint: {
        endpointId: 'test-endpoint-1',
        scope: {
          type: 'BearerToken',
          get token(): string {
            throw new Error('unreadable token');
          },
        },
      },
    };
    const [entry] = await logsFor({ directive: broken }, { kind: 'hang' });
    expect(entry).toMatchObject({ route: 'report-state', outcome: 'threw' });
  });

  it('never logs the access token', async () => {
    const lines = await Promise.all(
      [REPORT_STATE, TURN_ON].map((directive) =>
        logsFor(directive, { kind: 'reply', status: 200, body: {} }),
      ),
    );
    expect(JSON.stringify(lines)).not.toContain(ACCESS_TOKEN);
  });

  it.each([
    [{ outcome: 'replied', web: 200 }, 'info'],
    [{ outcome: 'replied', web: 404 }, 'info'],
    [{ outcome: 'replied' }, 'info'],
    [{ outcome: 'replied', web: 503 }, 'warn'],
    [{ outcome: 'replied', web: 'timeout' }, 'warn'],
    [{ outcome: 'replied', web: 'network' }, 'warn'],
    [{ outcome: 'threw' }, 'error'],
    [{ outcome: 'rejected' }, 'error'],
  ] as const)('logs %j at level %s', (fields, level) => {
    expect(
      levelOf({
        namespace: 'Alexa',
        name: 'ReportState',
        route: 'report-state',
        totalMs: 1,
        ...fields,
      }),
    ).toBe(level);
  });

  it('writes JSON lines to the console by default', () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    consoleLogger({
      namespace: 'Alexa',
      name: 'ReportState',
      route: 'report-state',
      totalMs: 1,
      outcome: 'replied',
    });
    expect(spy).toHaveBeenCalledWith(
      '{"namespace":"Alexa","name":"ReportState","route":"report-state","totalMs":1,"outcome":"replied"}',
    );
    spy.mockRestore();
  });
});

describe('redirects', () => {
  it('are not followed: the bearer token goes only to the web API host', async () => {
    const stub = await startWebStub({
      kind: 'reply',
      status: 302,
      redirect: true,
    });
    try {
      const reply = (await invokeRewrite(TURN_ON, stub.hostname)) as {
        event: { payload: { type: string } };
      };
      expect(reply.event.payload.type).toBe('INTERNAL_ERROR');
      expect(stub.requests.map((request) => request.path)).toEqual([
        '/api/v1/command2',
      ]);
    } finally {
      await stub.close();
    }
  });
});

describe('web API timeout', () => {
  it('gives up after the configured timeout', async () => {
    const stub = await startWebStub({ kind: 'hang' });
    const entries: LogEntry[] = [];
    try {
      const handler = createHandler({
        config: {
          webApiHostname: stub.hostname,
          webApiTimeoutMs: 100,
          discoverTimeoutMs: 100,
        },
        log: (entry) => entries.push(entry),
      });
      const started = performance.now();
      await handler(TURN_ON as unknown as Directive);
      expect(performance.now() - started).toBeLessThan(1000);
    } finally {
      await stub.close();
    }
    expect(entries[0]).toMatchObject({ web: 'timeout' });
  });

  it('calls the web API through the agent it is given', async () => {
    const stub = await startWebStub({
      kind: 'reply',
      status: 200,
      body: { event: { header: { namespace: 'Alexa', name: 'Response' } } },
    });
    const agent = createKeepAliveAgent();
    const createConnection = vi.spyOn(agent, 'createConnection');
    try {
      const handler = createHandler({
        config: {
          webApiHostname: stub.hostname,
          webApiTimeoutMs: 1000,
          discoverTimeoutMs: 1000,
        },
        agent,
        log: () => undefined,
      });
      await handler(TURN_ON as unknown as Directive);
      expect(createConnection).toHaveBeenCalledOnce();
    } finally {
      agent.destroy();
      await stub.close();
    }
  });
});
