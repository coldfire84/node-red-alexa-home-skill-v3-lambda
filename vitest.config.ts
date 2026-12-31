import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // A local HTTPS server stands in for the web API (test/web-stub.ts).
    globalSetup: ['test/tls-setup.ts'],
    // The scenarios wait on real sockets and a 1.5 s HTTP timeout; leave
    // room for a busy machine.
    testTimeout: 20_000,
    // One file at a time: each scenario starts its own HTTPS server, and
    // the HTTP timeout scenarios need the machine not to be starved.
    fileParallelism: false,
  },
});
