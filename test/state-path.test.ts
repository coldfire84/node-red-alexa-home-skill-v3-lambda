import { describe, expect, it } from 'vitest';

import type { Directive } from '../src/directive.js';
import { createHandler } from '../src/handler.js';

import { REPORT_STATE, WEB_STATE_PROPERTIES } from './directives.js';
import { startWebStub } from './web-stub.js';

async function statePathFor(endpointId: string): Promise<string | undefined> {
  const stub = await startWebStub({
    kind: 'reply',
    status: 200,
    body: WEB_STATE_PROPERTIES,
  });
  try {
    const directive = structuredClone(REPORT_STATE) as unknown as {
      directive: { endpoint: { endpointId: string } };
    };
    directive.directive.endpoint.endpointId = endpointId;
    await createHandler({
      config: {
        webApiHostname: stub.hostname,
        webApiTimeoutMs: 1000,
        discoverTimeoutMs: 1000,
      },
      log: () => undefined,
    })(directive as unknown as Directive);
    return stub.requests[0]?.path;
  } finally {
    await stub.close();
  }
}

describe('the ReportState path', () => {
  it('carries a plain endpoint ID as it is', async () => {
    await expect(statePathFor('42')).resolves.toBe('/api/v1/getstate/42');
  });

  it('encodes the characters Alexa allows in an endpoint ID', async () => {
    await expect(statePathFor('lamp 1?x=y&z;#a/b')).resolves.toBe(
      '/api/v1/getstate/lamp%201%3Fx%3Dy%26z%3B%23a%2Fb',
    );
  });
});
