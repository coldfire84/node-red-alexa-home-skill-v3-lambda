import { readFileSync } from 'node:fs';
import { createRequire, Module } from 'node:module';
import { fileURLToPath } from 'node:url';
import { runInThisContext } from 'node:vm';

/**
 * Loads the deployed handler (legacy/index.js, unchanged) with the axios
 * version it is deployed with (0.21.0, a development dependency for that
 * purpose only).
 */

type LegacyHandler = (event: unknown, context: unknown) => Promise<unknown>;

const LEGACY_SOURCE = fileURLToPath(
  new URL('../legacy/index.js', import.meta.url),
);

function loadLegacyHandler(): LegacyHandler {
  const source = readFileSync(LEGACY_SOURCE, 'utf8');
  // Loads the unchanged deployed file, as Node's own CommonJS loader would.
  const wrapper = runInThisContext(Module.wrap(source), {
    filename: LEGACY_SOURCE,
  }) as (
    exports: Record<string, unknown>,
    require: NodeJS.Require,
    module: { exports: Record<string, unknown> },
  ) => void;
  const legacyModule = { exports: {} as Record<string, unknown> };
  wrapper(legacyModule.exports, createRequire(import.meta.url), legacyModule);
  return legacyModule.exports.handler as LegacyHandler;
}

const legacyHandler = loadLegacyHandler();

/**
 * Invokes the deployed handler against a web API at `hostname`. The
 * handler reads WEB_API_HOSTNAME synchronously before its first await, so
 * concurrent invocations with different hostnames don't interfere.
 */
export function invokeLegacy(
  event: unknown,
  hostname: string,
): Promise<unknown> {
  process.env.WEB_API_HOSTNAME = hostname;
  return legacyHandler(event, {});
}
