/**
 * Compares the deployed handler (legacy/index.js with axios 0.21.0) with
 * the TypeScript bundle (dist/index.mjs), on the Node.js that runs
 * this script. Not part of CI: timings depend on the machine.
 *
 * Each run starts a fresh Node process per implementation, as a cold start
 * does, and measures:
 *
 * - init: loading the handler module (the INIT phase);
 * - first call: the first invocation, which opens the TLS connection;
 * - warm call: the median of the invocations after it;
 * - TLS connections: how many the web API saw from that process.
 *
 * The web API is a local HTTPS stand-in behind a TCP proxy that delays
 * data by half the round-trip time each way, and holds a new connection's
 * first data for one extra round trip (the TCP handshake), so each round
 * trip costs what it would between Lambda and the web API.
 *
 * Usage: node test/benchmark.ts [--runs 7] [--warm 20] [--rtt 80]
 *        [--cpu-quota 7%]
 *
 * --cpu-quota runs each process in a systemd scope with that CPU quota
 * (Linux with systemd only). Lambda gives a function CPU in proportion to
 * its memory, a full vCPU at 1,769 MB, so 128 MB is about 7%.
 */
import { execFile } from 'node:child_process';
import { createServer as createHttpsServer, type Server } from 'node:https';
import { readFileSync } from 'node:fs';
import {
  createServer as createTcpServer,
  connect,
  type Socket,
} from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, promisify } from 'node:util';

import { buildLambda } from '../scripts/build.ts';

import setupTls from './tls-setup.ts';

const HTTP_OK = 200;
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));
const BUNDLE = path.join(PACKAGE_ROOT, 'dist/index.mjs');
const SELF = fileURLToPath(import.meta.url);

type Implementation = 'deployed' | 'rewrite';
const IMPLEMENTATIONS: readonly Implementation[] = ['deployed', 'rewrite'];

/** A TurnOn directive, as Alexa sends it. */
const TURN_ON = {
  directive: {
    header: {
      namespace: 'Alexa.PowerController',
      name: 'TurnOn',
      payloadVersion: '3',
      messageId: 'benchmark-message',
      correlationToken: 'benchmark-correlation',
    },
    endpoint: {
      scope: { type: 'BearerToken', token: 'benchmark-token' },
      endpointId: 'benchmark-endpoint',
      cookie: {},
    },
    payload: {},
  },
};

const COMMAND_REPLY = JSON.stringify({
  event: {
    header: {
      namespace: 'Alexa',
      name: 'Response',
      payloadVersion: '3',
      messageId: 'benchmark-reply',
    },
    endpoint: { endpointId: 'benchmark-endpoint' },
    payload: {},
  },
  context: { properties: [] },
});

/** What one process measured, in milliseconds. */
interface ProcessResult {
  readonly initMs: number;
  readonly firstMs: number;
  readonly warmMs: number;
}

interface RunResult extends ProcessResult {
  readonly connections: number;
}

function median(values: readonly number[]): number {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle] ?? Number.NaN;
  const lower = sorted[middle - 1] ?? Number.NaN;
  return sorted.length % 2 === 0 ? (lower + upper) / 2 : upper;
}

type Invoke = (event: unknown) => Promise<unknown>;

async function loadHandler(
  implementation: Implementation,
  hostname: string,
): Promise<Invoke> {
  if (implementation === 'deployed') {
    const { invokeLegacy } = await import('./legacy.ts');
    return (event) => invokeLegacy(event, hostname);
  }
  const module = (await import(pathToFileURL(BUNDLE).href)) as {
    handler: Invoke;
  };
  return module.handler;
}

/** Runs in the child process: measures one cold start and warm calls. */
async function measure(
  implementation: Implementation,
  hostname: string,
  warmCalls: number,
): Promise<ProcessResult> {
  const loading = performance.now();
  const invoke = await loadHandler(implementation, hostname);
  const loaded = performance.now();
  await invoke(TURN_ON);
  const firstDone = performance.now();
  const warm: number[] = [];
  for (let call = 0; call < warmCalls; call += 1) {
    const started = performance.now();
    await invoke(TURN_ON);
    warm.push(performance.now() - started);
  }
  return {
    initMs: loaded - loading,
    firstMs: firstDone - loaded,
    warmMs: median(warm),
  };
}

/** The stand-in web API; counts the TLS connections it accepts. */
async function startWebApi(): Promise<{
  server: Server;
  port: number;
  connections: () => number;
}> {
  const server = createHttpsServer(
    {
      key: readFileSync(process.env.LAMBDA_TEST_TLS_KEY ?? ''),
      cert: readFileSync(process.env.LAMBDA_TEST_TLS_CERT ?? ''),
    },
    (request, response) => {
      request.resume();
      request.on('end', () => {
        response.writeHead(HTTP_OK, { 'content-type': 'application/json' });
        response.end(COMMAND_REPLY);
      });
    },
  );
  let connections = 0;
  server.on('secureConnection', () => {
    connections += 1;
  });
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    server,
    port: (server.address() as AddressInfo).port,
    connections: () => connections,
  };
}

/**
 * Forwards data after a delay, keeping its order. Nothing is forwarded
 * before `holdMs`: the proxy accepts the TCP connection at once, so the
 * client's handshake round trip is added here instead.
 */
function delayed(
  from: Socket,
  to: Socket,
  delays: { readonly delayMs: number; readonly holdMs: number },
): void {
  const opened = performance.now();
  let lastDue = 0;
  const later = (action: () => void): void => {
    const now = performance.now();
    const due = Math.max(now + delays.delayMs, opened + delays.holdMs, lastDue);
    lastDue = due;
    setTimeout(action, due - now);
  };
  from.on('data', (chunk) => {
    later(() => to.write(chunk));
  });
  from.on('end', () => {
    later(() => to.end());
  });
  from.on('error', () => to.destroy());
}

/** A TCP proxy that adds `rttMs` to every round trip. */
async function startLatencyProxy(
  targetPort: number,
  rttMs: number,
): Promise<{ close: () => void; port: number }> {
  const oneWayMs = rttMs / 2;
  const sockets = new Set<Socket>();
  const proxy = createTcpServer((client) => {
    const upstream = connect(targetPort, '127.0.0.1');
    sockets.add(client).add(upstream);
    // The TCP handshake: one round trip before the client's first byte
    // can reach the server.
    delayed(client, upstream, { delayMs: oneWayMs, holdMs: rttMs + oneWayMs });
    delayed(upstream, client, { delayMs: oneWayMs, holdMs: 0 });
  });
  await new Promise<void>((resolve) => {
    proxy.listen(0, '127.0.0.1', resolve);
  });
  return {
    port: (proxy.address() as AddressInfo).port,
    close: () => {
      for (const socket of sockets) {
        socket.destroy();
      }
      proxy.close();
    },
  };
}

interface Options {
  readonly runs: number;
  readonly warm: number;
  readonly rtt: number;
  readonly cpuQuota: string | undefined;
}

const run = promisify(execFile);

async function runProcess(
  implementation: Implementation,
  hostname: string,
  options: Options,
): Promise<ProcessResult> {
  const child = [
    SELF,
    '--child',
    implementation,
    '--hostname',
    hostname,
    '--warm',
    String(options.warm),
  ];
  const [command, args] =
    options.cpuQuota === undefined
      ? [process.execPath, child]
      : [
          'systemd-run',
          [
            '--user',
            '--scope',
            '--quiet',
            '-p',
            `CPUQuota=${options.cpuQuota}`,
            '--',
            process.execPath,
            ...child,
          ],
        ];
  const { stdout } = await run(command, args, {
    env: { ...process.env, WEB_API_HOSTNAME: hostname },
  });
  // The handlers log to stdout too; the measurement is the last line.
  return JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as ProcessResult;
}

function formatMs(value: number): string {
  return `${value.toFixed(0)} ms`;
}

function formatResults(
  results: Readonly<Record<Implementation, readonly RunResult[]>>,
  options: Options,
): string {
  const rows: [string, (result: RunResult) => number, boolean][] = [
    ['Init', (result) => result.initMs, true],
    ['First call', (result) => result.firstMs, true],
    [
      'Cold start (init + first call)',
      (result) => result.initMs + result.firstMs,
      true,
    ],
    ['Warm call (median)', (result) => result.warmMs, true],
    ['TLS connections per process', (result) => result.connections, false],
  ];
  const lines = [
    `Node.js ${process.version}, ${String(options.runs)} cold starts each, ${String(options.warm)} warm calls each, ${String(options.rtt)} ms round trip, CPU quota ${options.cpuQuota ?? 'none'}`,
    '',
    '| Median | Deployed | Rewrite | Rewrite / deployed |',
    '| --- | --- | --- | --- |',
  ];
  for (const [label, pick, isTime] of rows) {
    const deployed = median(results.deployed.map(pick));
    const rewrite = median(results.rewrite.map(pick));
    const show = isTime ? formatMs : String;
    lines.push(
      `| ${label} | ${show(deployed)} | ${show(rewrite)} | ${(rewrite / deployed).toFixed(2)} |`,
    );
  }
  return `${lines.join('\n')}\n`;
}

async function benchmark(options: Options): Promise<string> {
  const cleanUp = setupTls();
  await buildLambda();
  const webApi = await startWebApi();
  const proxy = await startLatencyProxy(webApi.port, options.rtt);
  const hostname = `127.0.0.1:${String(proxy.port)}`;
  const results: Record<Implementation, RunResult[]> = {
    deployed: [],
    rewrite: [],
  };
  try {
    for (let index = 0; index < options.runs; index += 1) {
      // Alternate, so drift in machine load affects both alike.
      for (const implementation of IMPLEMENTATIONS) {
        const before = webApi.connections();
        const result = await runProcess(implementation, hostname, options);
        results[implementation].push({
          ...result,
          connections: webApi.connections() - before,
        });
      }
    }
  } finally {
    proxy.close();
    webApi.server.closeAllConnections();
    webApi.server.close();
    cleanUp();
  }
  return formatResults(results, options);
}

const ARGUMENTS = {
  child: { type: 'string' },
  hostname: { type: 'string', default: '' },
  runs: { type: 'string', default: '7' },
  warm: { type: 'string', default: '20' },
  rtt: { type: 'string', default: '80' },
  'cpu-quota': { type: 'string' },
} as const;

if (import.meta.main) {
  const { values } = parseArgs({ options: ARGUMENTS });
  if (values.child === undefined) {
    process.stdout.write(
      await benchmark({
        runs: Number(values.runs),
        warm: Number(values.warm),
        rtt: Number(values.rtt),
        cpuQuota: values['cpu-quota'],
      }),
    );
  } else {
    const result = await measure(
      values.child as Implementation,
      values.hostname,
      Number(values.warm),
    );
    process.stdout.write(`\n${JSON.stringify(result)}\n`);
  }
}
