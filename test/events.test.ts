import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';
import type { LogEntry } from '../src/log.js';

/* Events that are not Alexa directives. */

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

describe('an event that is not an Alexa directive', () => {
  it.each([
    ['null', null],
    ['an empty object', {}],
    ['a directive without a header', { directive: {} }],
    ['a header without a name', { directive: { header: { namespace: 'Alexa' } } }],
    ['a header that is text', { directive: { header: 'Alexa' } }],
  ])('is rejected with one clear error and one log line: %s', async (_name, event) => {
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
  });
});
