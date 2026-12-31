import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';
import type { LogEntry } from '../src/log.js';

import { REPORT_STATE, TURN_ON } from './directives.js';
import { startWebStub } from './web-stub.js';

/* Events that are not Alexa directives, or not ones the handler can forward. */

function handlerWithLog(entries: LogEntry[]) {
  return createHandler({
    // Nothing listens here: these events must not reach the web API.
    config: {
      webApiHostname: '127.0.0.1:9',
      webApiTimeoutMs: 100,
      discoverTimeoutMs: 100,
    },
    log: (entry) => entries.push(entry),
  });
}

describe('a directive that must name its endpoint and does not', () => {
  it.each([
    ['a command', TURN_ON],
    ['ReportState', REPORT_STATE],
  ])(
    'is answered INVALID_DIRECTIVE without calling the web API: %s',
    async (_name, directive) => {
      const stub = await startWebStub({ kind: 'reply', status: 200, body: [] });
      const entries: LogEntry[] = [];
      try {
        const { endpoint: _endpoint, ...withoutEndpoint } = directive.directive;
        const reply = await createHandler({
          config: {
            webApiHostname: stub.hostname,
            webApiTimeoutMs: 1000,
            discoverTimeoutMs: 1000,
          },
          log: (entry) => entries.push(entry),
        })({ directive: withoutEndpoint } as unknown as Directive);
        expect(reply).toEqual({
          event: {
            header: {
              namespace: 'Alexa',
              name: 'ErrorResponse',
              messageId: expect.any(String) as unknown,
              correlationToken: directive.directive.header.correlationToken,
              payloadVersion: '3',
            },
            payload: {
              type: 'INVALID_DIRECTIVE',
              message: 'Command or directive not supported by this endpoint',
            },
          },
        });
        expect(stub.requests).toHaveLength(0);
        expect(entries[0]).toMatchObject({
          route: 'unsupported',
          outcome: 'replied',
        });
      } finally {
        await stub.close();
      }
    },
  );
});

describe('an event that is not an Alexa directive', () => {
  it.each([
    ['null', null],
    ['an empty object', {}],
    ['a directive without a header', { directive: {} }],
    [
      'a header without a name',
      { directive: { header: { namespace: 'Alexa' } } },
    ],
    ['a header that is text', { directive: { header: 'Alexa' } }],
  ])(
    'is rejected with one clear error and one log line: %s',
    async (_name, event) => {
      const entries: LogEntry[] = [];
      await expect(
        handlerWithLog(entries)(event as unknown as Directive),
      ).rejects.toThrow('The event is not an Alexa directive');
      expect(entries).toEqual([
        {
          namespace: '',
          name: '',
          route: 'none',
          totalMs: expect.any(Number) as unknown,
          outcome: 'rejected',
        },
      ]);
    },
  );
});
