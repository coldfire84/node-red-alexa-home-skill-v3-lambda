import { beforeAll, describe, expect, it } from 'vitest';

import { rewriteOutcome } from './changes.js';
import {
  WARM_UP_TIMEOUT_MS,
  invokeRewrite,
  run,
  warmUp,
  type Invoke,
  type Observed,
} from './harness.js';
import { invokeLegacy } from './legacy.js';
import { SCENARIOS, type Outcome, type Scenario } from './scenarios.js';

/*
 * Characterisation: the deployed handler's behaviour for every directive
 * type and every way the web API can answer, with the web API replaced by a
 * local HTTPS server. The same table runs against the deployed code and
 * the TypeScript handler, which differs only by the changes in changes.ts.
 */

function expectOutcome(observed: Observed, want: Outcome): void {
  if ('rejects' in want) {
    expect(observed).toEqual({ rejected: expect.any(Error) as unknown });
  } else {
    expect(observed).toEqual(want);
  }
}

interface Implementation {
  readonly name: string;
  readonly invoke: Invoke;
  readonly expected: (scenario: Scenario) => Outcome;
}

const IMPLEMENTATIONS: readonly Implementation[] = [
  {
    name: 'deployed handler (legacy/index.js)',
    invoke: invokeLegacy,
    expected: (scenario) => scenario.production,
  },
  {
    name: 'TypeScript handler (src/)',
    invoke: (event, hostname) => invokeRewrite(event, hostname),
    expected: rewriteOutcome,
  },
];

describe.each(IMPLEMENTATIONS)('$name', ({ invoke, expected }) => {
  beforeAll(() => warmUp(invoke), WARM_UP_TIMEOUT_MS);

  it.concurrent.each(
    SCENARIOS.map((scenario) => [scenario.id, scenario] as const),
  )('%s', async (_id, scenario) => {
    const { observed, requests } = await run(invoke, scenario);
    expectOutcome(observed, expected(scenario));
    expect(requests[0]).toEqual(scenario.request);
  });
});
