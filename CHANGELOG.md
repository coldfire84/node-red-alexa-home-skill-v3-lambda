# Changelog

## 0.3.1

### Fixed

- A command or ReportState that gets no answer in time, cannot reach the
  web API, or gets a 504 from it is now answered `ENDPOINT_UNREACHABLE`,
  as before 0.3.0. 0.3.0 answered `BRIDGE_UNREACHABLE`, so Alexa said the
  hub may be offline when Node-RED was online and only the device's nodes
  were disabled. The function cannot tell why no answer came, so it no
  longer blames the bridge. `BRIDGE_UNREACHABLE` is only sent when the
  web API answers a command with a 503 and `{"error":"BRIDGE_UNREACHABLE"}`.
- Discover keeps `BRIDGE_UNREACHABLE` in these cases, because Alexa does
  not allow `ENDPOINT_UNREACHABLE` for Discover.
- The error messages say what happened: no answer from the web API in
  time, no connection to the web API, or no answer from Node-RED in time.
  Alexa does not read them out.

## 0.3.0

The handler is rewritten in TypeScript for the `nodejs26.x` runtime on
arm64. The web API sees the same requests as before, apart from the new
`X-Relay-Start` header on commands.

### Changed

- Each answer from the web API now gets the Alexa error type that matches
  it. Before, every answer to a command other than 2xx became
  `ENDPOINT_UNREACHABLE`. The full list is in the README.
- When the web API answers a command at once with a 503 and
  `{"error":"SERVICE"}`, `{"error":"BRIDGE_UNREACHABLE"}` or
  `{"error":"ENDPOINT_UNREACHABLE"}`, the reply is `INTERNAL_ERROR`,
  `BRIDGE_UNREACHABLE` or `ENDPOINT_UNREACHABLE`.
- Commands send `X-Relay-Start`, the time the function started, so the
  web API can time the hop from Lambda.
- Discover waits up to 5 seconds for the device list
  (`WEB_API_DISCOVER_TIMEOUT_MS`). Everything else keeps 1.5 seconds
  (`WEB_API_TIMEOUT_MS`). The function keeps half a second of the
  invocation in hand to reply. It needs a 6 second function timeout.
- Every reply the function builds has a new `messageId` and echoes the
  directive's `correlationToken` and endpoint.
- A StateReport has its `payload` inside `event`, where Alexa expects it.
- An unknown device is answered `NO_SUCH_ENDPOINT`, without the trailing
  tab and the wrongly named token field the old code had.
- A directive without a usable access token (missing, not text, or with
  characters a header cannot carry), or a command or ReportState without
  an endpoint, is answered at once without calling the web API.
  Directives the function does not handle get `INVALID_DIRECTIVE`. An
  event without a version 3 header, or a command or ReportState without
  its `correlationToken`, is refused with one fixed error.
- The web API's answers are checked before they reach Alexa: a command's
  reply must belong to the directive, Discover needs endpoints with an
  `endpointId`, ReportState properties with a namespace and a name.
  Anything else is `INTERNAL_ERROR`.
- AcceptGrant is answered with the function's own `AcceptGrant.Response`
  when the web API accepts the grant.
- One JSON log line per directive, at INFO, WARN or ERROR, with no tokens,
  bodies, or names Alexa does not send.

### Hardening

- No runtime dependencies. axios and follow-redirects are no longer
  deployed. Redirects are never followed, so the token only goes to the
  web API host.
- Answers from the web API larger than 6 MB are not read.
- `WEB_API_HOSTNAME` must be a host name with an optional port, checked
  when the function loads. Time limits are checked there too.
- The endpoint ID is encoded in the ReportState path.
- Configuration errors do not quote the rejected value.
- Certificate checks on the web API connection are set explicitly.
- CI scans for secrets before it installs or runs anything.

### Development

- Tests run every directive type against every way the web API can
  answer, against both the previous handler (kept in `legacy/`) and the
  new one, and check each reply against Amazon's schema.
- CI on every pull request: format, typecheck, tests, a secrets scan,
  and the build with its checksum.
- The release zip is reproducible and named after its version, with a
  `.sha256` file beside it.

## 0.2.0 (2020-11-30)

- Calls the web API with axios instead of request.

## 0.1.0

- First release, using request.
