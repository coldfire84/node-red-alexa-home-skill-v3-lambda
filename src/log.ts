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
  readonly outcome: 'replied' | 'threw';
}

export type Logger = (entry: LogEntry) => void;

export const consoleLogger: Logger = (entry) => {
  console.log(JSON.stringify(entry));
};