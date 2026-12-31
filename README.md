# Node-RED Smart Home Control: Alexa skill Lambda

This is the AWS Lambda function behind the Node-RED Smart Home Control
skill for Alexa. Alexa sends it a directive whenever someone discovers
devices, asks for a device's state, links their account or gives a
command. The function passes each directive to the service's web API and
turns the answer into a reply Alexa understands.

It holds no account or device data and makes no decisions of its own.
The web API, in
[node-red-alexa-home-skill-v3-web](https://github.com/coldfire84/node-red-alexa-home-skill-v3-web),
does the work and talks to Node-RED through the
[node-red-contrib-alexa-home-skill-v3](https://github.com/coldfire84/node-red-contrib-alexa-home-skill-v3)
nodes.

## How it works

| Directive                           | Web API call                 | Reply to Alexa                           |
| ----------------------------------- | ---------------------------- | ---------------------------------------- |
| `Alexa.Discovery` `Discover`        | `GET /api/v1/devices`        | `Discover.Response` with the device list |
| `Alexa` `ReportState`               | `GET /api/v1/getstate/<id>`  | `StateReport` with the device's state    |
| `Alexa.Authorization` `AcceptGrant` | `POST /api/v1/authorization` | `AcceptGrant.Response`, built here       |
| A command, such as `TurnOn`         | `POST /api/v1/command2`      | The web API's `Alexa.Response`           |
| Anything else                       | none                         | `ErrorResponse`, `INVALID_DIRECTIVE`     |

Each call carries the user's access token from the directive as a bearer
token. A directive without a token, or with one that is not plain text
fit for an HTTP header, is answered at once, without a call.

### Checks

The function stays a thin relay, but it checks what it relies on:

- Before routing: the directive has a version 3 header with a
  `messageId`, a namespace and a name, and a command or ReportState also
  has its `correlationToken` and an endpoint with an `endpointId`. An
  event without a usable header or `correlationToken` is refused with one
  fixed error, as Alexa could not match any reply to it. A command or
  ReportState without an endpoint is answered `INVALID_DIRECTIVE`.
- Before replying: a command's answer must be an Alexa event, and any
  `correlationToken` or `endpointId` it carries must be the directive's
  (missing ones are filled in). Discover needs a list of endpoints with
  an `endpointId` each, ReportState a list of properties with a namespace
  and a name. Anything else is `INTERNAL_ERROR`. AcceptGrant is answered
  with the function's own `AcceptGrant.Response` when the web API accepts
  the grant.
  Commands also send `X-Relay-Start`, the time the function started in
  milliseconds since 1970, so the web API can time the hop from Lambda.

When the web API does not answer with a 200, the reply is an Alexa
`ErrorResponse` with a new `messageId`, the directive's
`correlationToken` and endpoint, and the type that matches the answer:

| Web API answer                                          | Alexa error type                   |
| ------------------------------------------------------- | ---------------------------------- |
| 401                                                     | `INVALID_AUTHORIZATION_CREDENTIAL` |
| 404                                                     | `NO_SUCH_ENDPOINT`                 |
| 416                                                     | `TEMPERATURE_VALUE_OUT_OF_RANGE`   |
| 417                                                     | `VALUE_OUT_OF_RANGE`               |
| 418                                                     | `INVALID_DIRECTIVE`                |
| 429                                                     | `RATE_LIMIT_EXCEEDED`              |
| 503 to a command, body `{"error":"SERVICE"}`            | `INTERNAL_ERROR`                   |
| 503 to a command, body `{"error":"BRIDGE_UNREACHABLE"}` | `BRIDGE_UNREACHABLE`               |
| Any other 503                                           | `ENDPOINT_UNREACHABLE`             |
| 504, no answer in time, or no connection                | `ENDPOINT_UNREACHABLE`             |
| Anything else, or a 200 with an unexpected body         | `INTERNAL_ERROR`                   |

With no answer the function cannot tell whether Node-RED is offline or
only the device's nodes are disabled, so it answers `ENDPOINT_UNREACHABLE`,
which Alexa reads as the device not responding. `BRIDGE_UNREACHABLE` is
only sent when the web API says Node-RED is offline.

Discover allows fewer error types, and not `ENDPOINT_UNREACHABLE`, so
for Discover a 401 is `INVALID_AUTHORIZATION_CREDENTIAL`, a 504 or no answer is
`BRIDGE_UNREACHABLE` and anything else is `INTERNAL_ERROR`. A failed
AcceptGrant is answered `ACCEPT_GRANT_FAILED`.

### Time limits

The function waits up to 5 seconds for the device list on Discover, and
1.5 seconds for everything else. It also keeps half a second of the
invocation in hand, so it always replies before Lambda stops it.

### Connections

The function has no runtime dependencies. It calls the web API with
Node.js's own `node:https`, through one keep-alive connection that is
opened once and reused by later invocations. Redirects are never followed,
so the token only ever goes to the web API host. If a kept connection
turns out to be closed, Discover and ReportState are sent once more on a
new one; a command or AcceptGrant is never sent twice.

### Logging

Each directive writes one line of JSON: the directive's name, how it was
handled, the web API's status and how long it took. The name is logged
only for directives Alexa sends to a skill like this one; for anything
else the line has the route alone. Lines never hold tokens, directive
payloads, the web API's answers or configuration values. Failures are logged
at WARN or ERROR, everything else at INFO.

## Configuration

| Variable                      | Required | Meaning                                                                                                   |
| ----------------------------- | -------- | --------------------------------------------------------------------------------------------------------- |
| `WEB_API_HOSTNAME`            | yes      | The web API's host name, with an optional `:port`. Requests go to `https://<host>/api/v1/...`.            |
| `WEB_API_TIMEOUT_MS`          | no       | How long to wait for the web API on a command, ReportState or AcceptGrant, in milliseconds. Default 1500. |
| `WEB_API_DISCOVER_TIMEOUT_MS` | no       | How long to wait for the web API on Discover, in milliseconds. Default 5000.                              |

A missing or malformed value stops the function when it loads, with a
message that names the variable. Each time limit can be at most 5500
milliseconds.

## Deploying

The release is one zip,
`node-red-alexa-home-skill-v3-lambda-<version>.zip`, with its SHA-256 in
a `.sha256` file beside it. Check the zip against that file before you
upload it. The function needs:

| Setting      | Value                                                     |
| ------------ | --------------------------------------------------------- |
| Runtime      | `nodejs26.x`                                              |
| Architecture | `arm64` (the zip has no native code, so x86_64 works too) |
| Handler      | `index.handler`                                           |
| Timeout      | 6 seconds                                                 |
| Memory       | 128 MB                                                    |

Only the Alexa Smart Home service should be allowed to invoke it, limited
to the skill's ID. The function needs no AWS permissions beyond writing
its own logs.

## Development

Tools are pinned in `mise.toml`.

```sh
mise install
npm ci
npm test            # all tests
npm run typecheck   # TypeScript
npm run build       # the zip and its checksum, in dist/
npm run format      # Prettier
```

The tests need `openssl` on the path: a local HTTPS server with a
throwaway certificate stands in for the web API.

- `test/scenarios.ts` records what the previous handler, kept unchanged
  in `legacy/`, sends for every directive type and every way the web API
  can answer. The same table runs against that code and the TypeScript
  handler, and `test/changes.ts` lists each intended difference.
- `test/contract.test.ts` checks every reply against Amazon's Alexa Smart
  Home message schema, kept in `vendor/alexa-smarthome`.
- `legacy/test` holds the previous handler's own tests.

The build is reproducible: the same source gives the same zip, byte for
byte, so anyone can rebuild a release and compare the checksum.

`npm run benchmark` compares the previous handler with the new one on a
local machine, through a proxy that adds a network round trip. Add
`-- --cpu-quota 7%` on Linux with systemd to give each process about the
CPU of a 128 MB function. The figures show direction only; they depend on
the machine.

## Security

Please report security problems privately to support@cb-net.co.uk rather
than in a public issue.

## Licence

Apache License 2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).

`vendor/alexa-smarthome` holds Amazon's schema under the Amazon Software
License, see [its README](vendor/alexa-smarthome/README.md). The tests use
it; it is not part of the deployment package.
