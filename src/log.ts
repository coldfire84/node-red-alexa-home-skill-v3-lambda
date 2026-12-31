/**
 * One structured log line per directive, with the time spent waiting for the
 * web API. Entries never hold tokens, directive payloads or response bodies.
 */
export interface LogEntry {
  readonly namespace: string;
  readonly name: string;
  readonly route: string;
  /** The web API's status code, or why there was none. */
  readonly web?: number | 'timeout' | 'network';
  readonly webMs?: number;
  readonly totalMs: number;
  /**
   * replied: Alexa got an answer. threw: the handler failed. rejected: the
   * event was not an Alexa directive.
   */
  readonly outcome: 'replied' | 'threw' | 'rejected';
}

export type Logger = (entry: LogEntry) => void;

export const consoleLogger: Logger = (entry) => {
  console.log(JSON.stringify(entry));
};