import { loadConfig } from './config.js';
import { createHandler } from './handler.js';
import { createKeepAliveAgent } from './web-api.js';

/**
 * The Lambda entry point (handler "index.handler", async only). The
 * configuration and the keep-alive agent are created once per execution
 * environment, during INIT, and reused by every invocation it serves.
 */
export const handler = createHandler({
  config: loadConfig(process.env),
  agent: createKeepAliveAgent(),
});
