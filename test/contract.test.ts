import { beforeAll, describe, expect, it } from 'vitest';

import {
  validateAlexaMessage,
  validateAlexaResponse,
  vendoredSchemaDigest,
} from './alexa-schema.js';
import {
  WARM_UP_TIMEOUT_MS,
  invokeRewrite,
  run,
  warmUp,
  type Observed,
} from './harness.js';
import { SCENARIOS, type Scenario } from './scenarios.js';

/*
 * Contract: every reply the handler sends to Alexa, in every
 * characterisation scenario, is valid against Amazon's schema
 * (vendor/alexa-smarthome) and echoes the directive as Alexa requires.
 */

function issuesOf(observed: Observed, scenario: Scenario): string[] {
  if ('rejected' in observed) {
    return [`threw ${observed.rejected.message}`];
  }
  return validateAlexaResponse(observed.reply, scenario.directive).map(
    (issue) => `${issue.path}: ${issue.message}`,
  );
}

/** Compiling the schema takes a few seconds; do it once, before the timed tests. */
const SCHEMA_COMPILE_TIMEOUT_MS = 60_000;

describe('the vendored schema', () => {
  it('is the file Amazon published', () => {
    const { expected, actual } = vendoredSchemaDigest();
    expect(actual).toBe(expected);
  });

  it('refuses a reply that breaks it', () => {
    expect(
      validateAlexaMessage({
        event: {
          header: {
            namespace: 'Alexa',
            name: 'ErrorResponse',
            payloadVersion: '3',
          },
          payload: { type: 'NO_SUCH_ENDPOINT\t' },
        },
      }),
    ).not.toEqual([]);
  });
});

describe('every reply meets the Alexa contract', () => {
  beforeAll(() => {
    validateAlexaMessage({});
  }, SCHEMA_COMPILE_TIMEOUT_MS);
  beforeAll(() => warmUp(invokeRewrite), WARM_UP_TIMEOUT_MS);

  it.concurrent.each(
    SCENARIOS.map((scenario) => [scenario.id, scenario] as const),
  )('%s', async (_id, scenario) => {
    const { observed } = await run(invokeRewrite, scenario);
    expect(issuesOf(observed, scenario)).toEqual([]);
  });
});
