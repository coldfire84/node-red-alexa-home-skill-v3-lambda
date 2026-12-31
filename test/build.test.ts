import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  buildLambda,
  formatSizeReport,
  zipFiles,
  type SizeReport,
} from '../scripts/build.js';

import { validateAlexaResponse } from './alexa-schema.js';
import { REPORT_STATE, WEB_STATE_PROPERTIES } from './directives.js';
import { startWebStub } from './web-stub.js';

/** Reads the entries of a zip written by zipFiles (deflate, no extras). */
function unzip(zip: Buffer): Map<string, Buffer> {
  const entries = new Map<string, Buffer>();
  let offset = 0;
  while (zip.readUInt32LE(offset) === 0x04_03_4b_50) {
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    const name = zip.toString('utf8', offset + 30, offset + 30 + nameLength);
    const start = offset + 30 + nameLength;
    entries.set(
      name,
      inflateRawSync(zip.subarray(start, start + compressedSize)),
    );
    offset = start + compressedSize;
  }
  return entries;
}

/** The size budget for the bundle; it has no dependencies. */
const BUNDLE_BUDGET_BYTES = 64 * 1024;
const BUILD_TIMEOUT_MS = 60_000;

describe('the deployment package', () => {
  const directories: string[] = [];
  let report: SizeReport;
  let zip: Buffer;

  function outDirectory(): string {
    const directory = mkdtempSync(path.join(tmpdir(), 'lambda-build-'));
    directories.push(directory);
    return directory;
  }

  beforeAll(async () => {
    const directory = outDirectory();
    report = await buildLambda(directory);
    zip = readFileSync(path.join(directory, report.zipName));
  }, BUILD_TIMEOUT_MS);

  afterAll(() => {
    for (const directory of directories) {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('is one ES module for nodejs26.x on arm64, with no node_modules', () => {
    expect(report).toMatchObject({
      runtime: 'nodejs26.x',
      architecture: 'arm64',
      handler: 'index.handler',
      files: ['index.mjs'],
    });
    expect([...unzip(zip).keys()]).toEqual(['index.mjs']);
  });

  it('imports only Node.js built-in modules', () => {
    const code = unzip(zip).get('index.mjs')?.toString('utf8') ?? '';
    const imports = [...code.matchAll(/^import .* from "([^"]+)";$/gmu)].map(
      (match) => match[1],
    );
    expect(imports.length).toBeGreaterThan(0);
    for (const specifier of imports) {
      expect(specifier).toMatch(/^node:/u);
    }
  });

  it('stays within its size budget', () => {
    expect(report.bundleBytes).toBeLessThan(BUNDLE_BUDGET_BYTES);
    expect(report.zipBytes).toBe(zip.length);
  });

  it(
    'is reproducible: the same source gives the same zip',
    async () => {
      const again = await buildLambda(outDirectory());
      expect(again.zipSha256).toBe(report.zipSha256);
    },
    BUILD_TIMEOUT_MS,
  );

  it(
    'answers a directive when loaded as the Lambda runtime would',
    async () => {
      const directory = outDirectory();
      await buildLambda(directory);
      const stub = await startWebStub({
        kind: 'reply',
        status: 200,
        body: WEB_STATE_PROPERTIES,
      });
      vi.stubEnv('WEB_API_HOSTNAME', stub.hostname);
      try {
        const entry = (await import(
          pathToFileURL(path.join(directory, 'index.mjs')).href
        )) as { handler: (event: unknown) => Promise<unknown> };
        const log = vi
          .spyOn(console, 'info')
          .mockImplementation(() => undefined);
        const reply = await entry.handler(REPORT_STATE);
        log.mockRestore();
        expect(validateAlexaResponse(reply, REPORT_STATE)).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
        await stub.close();
      }
    },
    BUILD_TIMEOUT_MS,
  );

  it('is named after the package version, with its checksum beside it', () => {
    const { version } = JSON.parse(
      readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
    ) as { version: string };
    expect(report.version).toBe(version);
    expect(report.zipName).toBe(
      `node-red-alexa-home-skill-v3-lambda-${version}.zip`,
    );
    expect(
      readFileSync(
        path.join(directories[0] ?? '', `${report.zipName}.sha256`),
        'utf8',
      ),
    ).toBe(`${report.zipSha256}  ${report.zipName}\n`);
  });

  it('summarises the sizes for the CI job summary', () => {
    const summary = formatSizeReport(report);
    expect(summary).toContain('| Runtime | `nodejs26.x`, arm64 |');
    expect(summary).toContain(`| Zip SHA-256 | \`${report.zipSha256}\` |`);
  });
});

describe('zipFiles', () => {
  it('writes entries in name order, with their contents', () => {
    const zip = zipFiles([
      { name: 'b.txt', content: Buffer.from('second') },
      { name: 'a.txt', content: Buffer.from('first') },
    ]);
    const entries = unzip(zip);
    expect([...entries.keys()]).toEqual(['a.txt', 'b.txt']);
    expect(entries.get('a.txt')?.toString()).toBe('first');
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06_05_4b_50);
  });
});
