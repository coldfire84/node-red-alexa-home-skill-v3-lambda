/**
 * Builds the Lambda deployment package: src/index.ts bundled into one ES
 * module (dist/index.mjs, handler "index.handler") and zipped into
 * dist/node-red-alexa-home-skill-v3-lambda-<version>.zip, with its SHA-256
 * in <zip>.sha256 (sha256sum format) and a size report. The package has no dependencies and
 * no native code, so the same zip runs on arm64 and x86_64; it is built for
 * the nodejs26.x runtime on arm64. The build is reproducible: the same
 * source gives a byte-identical zip. It makes no AWS calls.
 *
 * Usage: npm run build
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

import { build } from 'esbuild';

const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

export const LAMBDA_RUNTIME = 'nodejs26.x';
export const LAMBDA_ARCHITECTURE = 'arm64';
export const LAMBDA_HANDLER = 'index.handler';
const BUNDLE_NAME = 'index.mjs';
const PACKAGE_NAME = 'node-red-alexa-home-skill-v3-lambda';

/** The version in package.json, which names the zip. */
export function packageVersion(): string {
  const { version } = JSON.parse(
    readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8'),
  ) as { version: string };
  return version;
}

/** The zip's file name for a version. */
export function zipName(version: string): string {
  return `${PACKAGE_NAME}-${version}.zip`;
}

export interface SizeReport {
  readonly version: string;
  readonly zipName: string;
  readonly runtime: string;
  readonly architecture: string;
  readonly handler: string;
  readonly files: readonly string[];
  readonly bundleBytes: number;
  readonly zipBytes: number;
  readonly zipSha256: string;
}

// ---- A minimal, deterministic zip writer (PKZIP APPNOTE 6.3.10, deflate only)

/** Field widths, in bytes; every zip field is little-endian. */
const U16 = 2;
const U32 = 4;

const ZIP = {
  localHeaderSignature: 0x04_03_4b_50,
  centralHeaderSignature: 0x02_01_4b_50,
  endSignature: 0x06_05_4b_50,
  versionNeeded: 20,
  /** Made by Unix (3), so the external attributes carry the file mode. */
  versionMadeBy: 0x03_14,
  methodDeflate: 8,
  /** 1980-01-01 00:00:00, the earliest DOS date: fixed for reproducibility. */
  dosTime: 0,
  dosDate: 0x00_21,
  /** -rw-r--r-- regular file (0o100644), in the high 16 bits. */
  externalAttributes: 0x81_a4_00_00,
  maxCompression: 9,
} as const;

interface ZipEntry {
  readonly name: Buffer;
  readonly crc: number;
  readonly compressed: Buffer;
  readonly size: number;
  readonly offset: number;
}

type Field = readonly [width: typeof U16 | typeof U32, value: number];

/** Writes fields one after the other, little-endian. */
function pack(fields: readonly Field[]): Buffer {
  const buffer = Buffer.alloc(
    fields.reduce((total, [width]) => total + width, 0),
  );
  let offset = 0;
  for (const [width, value] of fields) {
    offset =
      width === U16
        ? buffer.writeUInt16LE(value, offset)
        : buffer.writeUInt32LE(value, offset);
  }
  return buffer;
}

/** The fields local and central headers share, from "version needed" on. */
function commonFields(entry: ZipEntry): Field[] {
  return [
    [U16, ZIP.versionNeeded],
    [U16, 0],
    [U16, ZIP.methodDeflate],
    [U16, ZIP.dosTime],
    [U16, ZIP.dosDate],
    [U32, entry.crc],
    [U32, entry.compressed.length],
    [U32, entry.size],
    [U16, entry.name.length],
    [U16, 0],
  ];
}

function localHeader(entry: ZipEntry): Buffer {
  return Buffer.concat([
    pack([[U32, ZIP.localHeaderSignature], ...commonFields(entry)]),
    entry.name,
  ]);
}

function centralHeader(entry: ZipEntry): Buffer {
  return Buffer.concat([
    pack([
      [U32, ZIP.centralHeaderSignature],
      [U16, ZIP.versionMadeBy],
      ...commonFields(entry),
      // Comment length, disk number, internal attributes.
      [U16, 0],
      [U16, 0],
      [U16, 0],
      [U32, ZIP.externalAttributes],
      [U32, entry.offset],
    ]),
    entry.name,
  ]);
}

function endRecord(count: number, size: number, offset: number): Buffer {
  return pack([
    [U32, ZIP.endSignature],
    [U16, 0],
    [U16, 0],
    [U16, count],
    [U16, count],
    [U32, size],
    [U32, offset],
    [U16, 0],
  ]);
}

/** A zip archive of the given files, identical for identical input. */
export function zipFiles(
  files: readonly { name: string; content: Buffer }[],
): Buffer {
  const locals: Buffer[] = [];
  const entries: ZipEntry[] = [];
  let offset = 0;
  for (const file of [...files].sort((left, right) =>
    left.name.localeCompare(right.name),
  )) {
    const entry: ZipEntry = {
      name: Buffer.from(file.name, 'utf8'),
      crc: crc32(file.content),
      compressed: deflateRawSync(file.content, { level: ZIP.maxCompression }),
      size: file.content.length,
      offset,
    };
    const local = Buffer.concat([localHeader(entry), entry.compressed]);
    locals.push(local);
    entries.push(entry);
    offset += local.length;
  }
  const central = Buffer.concat(entries.map((entry) => centralHeader(entry)));
  return Buffer.concat([
    ...locals,
    central,
    endRecord(entries.length, central.length, offset),
  ]);
}

// ---- The build

async function bundle(): Promise<Buffer> {
  const result = await build({
    entryPoints: [path.join(PACKAGE_ROOT, 'src/index.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node26',
    write: false,
    legalComments: 'none',
    logLevel: 'warning',
  });
  const [output] = result.outputFiles;
  if (output === undefined) {
    throw new Error('esbuild produced no output');
  }
  return Buffer.from(output.contents);
}

/**
 * Writes dist/index.mjs, the versioned zip, its .sha256 file and
 * dist/size-report.json.
 */
export async function buildLambda(
  outDirectory = path.join(PACKAGE_ROOT, 'dist'),
): Promise<SizeReport> {
  const code = await bundle();
  const zip = zipFiles([{ name: BUNDLE_NAME, content: code }]);
  const version = packageVersion();
  const name = zipName(version);
  const sha256 = createHash('sha256').update(zip).digest('hex');
  mkdirSync(outDirectory, { recursive: true });
  writeFileSync(path.join(outDirectory, BUNDLE_NAME), code);
  writeFileSync(path.join(outDirectory, name), zip);
  writeFileSync(
    path.join(outDirectory, `${name}.sha256`),
    `${sha256}  ${name}\n`,
  );
  const report: SizeReport = {
    version,
    zipName: name,
    runtime: LAMBDA_RUNTIME,
    architecture: LAMBDA_ARCHITECTURE,
    handler: LAMBDA_HANDLER,
    files: [BUNDLE_NAME],
    bundleBytes: code.length,
    zipBytes: zip.length,
    zipSha256: sha256,
  };
  writeFileSync(
    path.join(outDirectory, 'size-report.json'),
    `${JSON.stringify(report, undefined, 2)}\n`,
  );
  return report;
}

/** The report as a Markdown table, for the CI job summary. */
const BYTES_PER_KIB = 1024;

export function formatSizeReport(report: SizeReport): string {
  const kib = (bytes: number): string =>
    `${(bytes / BYTES_PER_KIB).toFixed(1)} KiB`;
  return [
    '### Lambda package',
    '',
    '| | |',
    '| --- | --- |',
    `| Zip | \`${report.zipName}\` |`,
    `| Runtime | \`${report.runtime}\`, ${report.architecture} |`,
    `| Handler | \`${report.handler}\` |`,
    `| Files | ${report.files.join(', ')} |`,
    `| Bundle | ${kib(report.bundleBytes)} |`,
    `| Zip size | ${kib(report.zipBytes)} |`,
    `| Zip SHA-256 | \`${report.zipSha256}\` |`,
    '',
  ].join('\n');
}

if (import.meta.main) {
  const report = await buildLambda();
  process.stdout.write(formatSizeReport(report));
}
