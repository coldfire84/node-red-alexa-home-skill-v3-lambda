import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * The handler calls the web API over HTTPS, so the stand-in web API
 * (web-stub.ts) is an HTTPS server on 127.0.0.1. This creates a throwaway
 * self-signed certificate for it and makes it trusted through
 * NODE_EXTRA_CA_CERTS, which the test workers inherit. Nothing is committed:
 * the key lives in a temporary directory for the length of the run.
 */
export default function setup(): () => void {
  const directory = mkdtempSync(path.join(tmpdir(), 'lambda-test-tls-'));
  const key = path.join(directory, 'key.pem');
  const cert = path.join(directory, 'cert.pem');
  execFileSync(
    // Test setup on a developer or CI machine, where openssl comes with the OS.
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-nodes',
      '-keyout',
      key,
      '-out',
      cert,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ],
    { stdio: 'ignore' },
  );
  process.env.LAMBDA_TEST_TLS_KEY = key;
  process.env.LAMBDA_TEST_TLS_CERT = cert;
  process.env.NODE_EXTRA_CA_CERTS = cert;
  return () => {
    rmSync(directory, { recursive: true, force: true });
  };
}
