/**
 * One structured log line per directive, with the time spent waiting for the
 * web API. Entries never hold tokens, directive payloads, response bodies
 * or any text from the event other than a known directive name.
 */
export interface LogEntry {
  /** Only for a directive Alexa sends (routes.ts, isKnownDirective). */
  readonly namespace?: string;
  readonly name?: string;
  /** A fixed label: the route, or none for a rejected event. */
  readonly route: string;
  /** The web API's status code, or why there was none. */
  readonly web?: number | 'timeout' | 'network';
  readonly webMs?: number;
  /** The call used a connection kept from an earlier invocation. */
  readonly reused?: boolean;
  /** The call was sent again after a kept connection turned out closed. */
  readonly retried?: boolean;
  readonly totalMs: number;
  /**
   * replied: Alexa got an answer. threw: the handler failed. rejected: the
   * event was not an Alexa directive.
   */
  readonly outcome: 'replied' | 'threw' | 'rejected';
}

export type Logger = (entry: LogEntry) => void;

/**
 * The log level of an entry: error when the handler failed or the event
 * was not a directive, warn when the web API gave no answer or a server
 * error, info otherwise. With the function's application log level at
 * WARN, only the lines that need attention are kept.
 */
export function levelOf(entry: LogEntry): 'info' | 'warn' | 'error' {
  if (entry.outcome !== 'replied') {
    return 'error';
  }
  const { web } = entry;
  const SERVER_ERROR = 500;
  return web === 'timeout' ||
    web === 'network' ||
    (typeof web === 'number' && web >= SERVER_ERROR)
    ? 'warn'
    : 'info';
}

/** Writes each entry as one line of JSON, at its level. */
export const consoleLogger: Logger = (entry) => {
  console[levelOf(entry)](JSON.stringify(entry));
};
