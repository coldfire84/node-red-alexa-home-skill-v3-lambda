// Tests for the skill handler. axios is real; only its transport is
// replaced, so status handling (which statuses throw) is axios's own.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const settle = require('axios/lib/core/settle');
const createError = require('axios/lib/core/createError');

process.env.WEB_API_HOSTNAME = 'web.example.test';
const { handler } = require('../index.js');

const TOKEN = 'access-token';
const MESSAGE_ID = 'directive-message-id';
const CORRELATION = 'correlation-token';
const ENDPOINT = '42';
const NOW = 1767225600123;

// What the next request gets, and what it was sent
let answer;
let requests = [];
axios.defaults.adapter = (config) => {
  requests.push(config);
  return new Promise((resolve, reject) => {
    const a = answer(config);
    if (a.timeout) {
      reject(createError('timeout of ' + config.timeout + 'ms exceeded', config, 'ECONNABORTED'));
      return;
    }
    if (a.network) {
      reject(createError('connect ECONNREFUSED', config, 'ECONNREFUSED'));
      return;
    }
    settle(resolve, reject, {
      data: a.body === undefined ? '' : typeof a.body === 'string' ? a.body : JSON.stringify(a.body),
      status: a.status,
      statusText: String(a.status),
      headers: { 'content-type': 'application/json' },
      config,
      request: {},
    });
  });
};

// A fixed clock for the whole file (beforeEach needs Node.js 16.18)
const fixedNow = () => NOW;
Date.now = fixedNow;

async function run(event, a) {
  requests = [];
  answer = typeof a === 'function' ? a : () => a;
  return handler(event, {});
}

function powerOn() {
  return {
    directive: {
      header: {
        namespace: 'Alexa.PowerController',
        name: 'TurnOn',
        payloadVersion: '3',
        messageId: MESSAGE_ID,
        correlationToken: CORRELATION,
      },
      endpoint: {
        scope: { type: 'BearerToken', token: TOKEN },
        endpointId: ENDPOINT,
        cookie: {},
      },
      payload: {},
    },
  };
}

function reportState() {
  const e = powerOn();
  e.directive.header.namespace = 'Alexa';
  e.directive.header.name = 'ReportState';
  return e;
}

function discover() {
  return {
    directive: {
      header: { namespace: 'Alexa.Discovery', name: 'Discover', payloadVersion: '3', messageId: MESSAGE_ID },
      payload: { scope: { type: 'BearerToken', token: TOKEN } },
    },
  };
}

function acceptGrant() {
  return {
    directive: {
      header: { namespace: 'Alexa.Authorization', name: 'AcceptGrant', payloadVersion: '3', messageId: MESSAGE_ID },
      payload: {
        grant: { type: 'OAuth2.AuthorizationCode', code: 'code' },
        grantee: { type: 'BearerToken', token: TOKEN },
      },
    },
  };
}

// The answer the command path gives for every failure today: no
// correlationToken and no endpoint
const UNREACHABLE = {
  event: {
    header: { namespace: 'Alexa', name: 'ErrorResponse', messageId: MESSAGE_ID, payloadVersion: '3' },
    payload: { type: 'ENDPOINT_UNREACHABLE', message: 'Target endpoint unavailable.' },
  },
};

const ALEXA_RESPONSE = {
  event: {
    header: {
      namespace: 'Alexa',
      name: 'Response',
      payloadVersion: '3',
      messageId: 'web-message-id',
      correlationToken: CORRELATION,
    },
    endpoint: { endpointId: ENDPOINT },
    payload: {},
  },
  context: {
    properties: [{ namespace: 'Alexa.PowerController', name: 'powerState', value: 'ON' }],
  },
};

test('command: the request sent to the web API', async () => {
  await run(powerOn(), { status: 200, body: ALEXA_RESPONSE });
  assert.equal(requests.length, 1);
  const r = requests[0];
  assert.equal(r.method, 'post');
  assert.equal(r.url, 'https://web.example.test/api/v1/command2');
  assert.equal(r.timeout, 1500);
  assert.equal(r.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(r.headers['Content-Type'], 'application/json');
  assert.deepEqual(JSON.parse(r.data), powerOn());
  assert.equal(r.headers['X-Relay-Start'], undefined);
});

test('command: 200 passes the web answer through', async () => {
  assert.deepEqual(await run(powerOn(), { status: 200, body: ALEXA_RESPONSE }), ALEXA_RESPONSE);
});

test('command: 200 with an empty body returns the empty body', async () => {
  assert.equal(await run(powerOn(), { status: 200 }), '');
});

test('command: 204 returns nothing', async () => {
  assert.equal(await run(powerOn(), { status: 204 }), undefined);
});

// Every non-2xx status throws in axios, so the status branches in the
// command path are never reached: each answers ENDPOINT_UNREACHABLE
const failures = [
  ['401', { status: 401 }],
  ['404', { status: 404 }],
  ['416', { status: 416 }],
  ['417', { status: 417 }],
  ['418', { status: 418 }],
  ['429', { status: 429 }],
  ['500', { status: 500 }],
  ['503 from a Node-RED failure, with its Alexa answer', { status: 503, body: ALEXA_RESPONSE }],
  ['503 with no body', { status: 503 }],
  ['503 with an unknown error', { status: 503, body: { error: 'SOMETHING_ELSE' } }],
  ['503 with a non-JSON body', { status: 503, body: 'Service Unavailable' }],
  ['500 with an early-answer body', { status: 500, body: { error: 'BRIDGE_UNREACHABLE' } }],
  ['503 with an early-answer body and other fields', { status: 503, body: { error: 'SERVICE', detail: 'x' } }],
  ['504 timeout answer', { status: 504, body: '{"error": "timeout"}' }],
  ['request timeout', { timeout: true }],
  ['network error', { network: true }],
];
for (const [name, a] of failures) {
  test('command: ' + name + ' answers ENDPOINT_UNREACHABLE', async () => {
    assert.deepEqual(await run(powerOn(), a), UNREACHABLE);
  });
}

// The web API's early answers (a 503 naming the reason)
const early = [
  ['SERVICE', { status: 503, body: { error: 'SERVICE' } }],
  ['BRIDGE_UNREACHABLE', { status: 503, body: { error: 'BRIDGE_UNREACHABLE' } }],
  ['ENDPOINT_UNREACHABLE', { status: 503, body: { error: 'ENDPOINT_UNREACHABLE' } }],
];
for (const [name, a] of early) {
  test('command: early answer ' + name, async () => {
    assert.deepEqual(await run(powerOn(), a), UNREACHABLE);
  });
}

test('command: every forwarded namespace calls the web API', async () => {
  const namespaces = [
    'Alexa.BrightnessController', 'Alexa.ChannelController', 'Alexa.ColorController',
    'Alexa.ColorTemperatureController', 'Alexa.InputController', 'Alexa.LockController',
    'Alexa.PercentageController', 'Alexa.PlaybackController', 'Alexa.PowerController',
    'Alexa.RangeController', 'Alexa.SceneController', 'Alexa.Speaker', 'Alexa.StepSpeaker',
    'Alexa.ThermostatController',
  ];
  for (const ns of namespaces) {
    const e = powerOn();
    e.directive.header.namespace = ns;
    e.directive.header.name = 'Anything';
    assert.deepEqual(await run(e, { status: 200, body: ALEXA_RESPONSE }), ALEXA_RESPONSE, ns);
    assert.equal(requests.length, 1, ns);
    assert.equal(requests[0].url, 'https://web.example.test/api/v1/command2', ns);
  }
});

test('unforwarded directive answers INVALID_DIRECTIVE without a request', async () => {
  const e = powerOn();
  e.directive.header.namespace = 'Alexa.ChannelController';
  e.directive.header.name = 'SkipChannels';
  const res = await run(e, { status: 200, body: ALEXA_RESPONSE });
  assert.equal(requests.length, 0);
  assert.deepEqual(res, {
    event: {
      header: {
        namespace: 'Alexa',
        name: 'ErrorResponse',
        messageId: MESSAGE_ID,
        correlationToken: CORRELATION,
        payloadVersion: '3',
      },
      endpoint: { scope: { type: 'BearerToken', BearerToken: TOKEN }, endpointId: ENDPOINT },
      payload: { type: 'INVALID_DIRECTIVE', message: 'Command or directive not supported by this endpoint' },
    },
  });
});

// ReportState, Discover and AcceptGrant: recorded so they stay as they are
const PROPERTIES = [{ namespace: 'Alexa.PowerController', name: 'powerState', value: 'ON' }];

test('ReportState: 200 builds a StateReport', async () => {
  const res = await run(reportState(), { status: 200, body: PROPERTIES });
  const r = requests[0];
  assert.equal(r.method, 'get');
  assert.equal(r.url, 'https://web.example.test/api/v1/getstate/' + ENDPOINT);
  assert.equal(r.headers.Authorization, 'Bearer ' + TOKEN);
  assert.equal(r.headers['X-Relay-Start'], undefined);
  assert.deepEqual(res, {
    event: {
      header: {
        messageId: MESSAGE_ID,
        correlationToken: CORRELATION,
        namespace: 'Alexa',
        name: 'StateReport',
        payloadVersion: '3',
      },
      endpoint: { scope: { type: 'BearerToken', token: TOKEN }, endpointId: ENDPOINT, cookie: {} },
    },
    context: { properties: PROPERTIES },
    payload: {},
  });
});

for (const [name, a] of [
  ['404', { status: 404 }],
  ['429', { status: 429 }],
  ['500', { status: 500 }],
  ['503 early answer', { status: 503, body: { error: 'BRIDGE_UNREACHABLE' } }],
  ['request timeout', { timeout: true }],
]) {
  test('ReportState: ' + name + ' answers BRIDGE_UNREACHABLE', async () => {
    assert.deepEqual(await run(reportState(), a), {
      event: {
        header: {
          namespace: 'Alexa',
          name: 'ErrorResponse',
          messageId: MESSAGE_ID,
          correlationToken: CORRELATION,
          payloadVersion: '3',
        },
        endpoint: { endpointId: ENDPOINT },
        payload: {
          type: 'BRIDGE_UNREACHABLE',
          message: 'Unable to reach endpoint because Node-RED Bridge appears to be offline',
        },
      },
    });
  });
}

test('Discover: 200 builds a Discover.Response', async () => {
  const endpoints = [{ endpointId: ENDPOINT, friendlyName: 'Lamp' }];
  const res = await run(discover(), { status: 200, body: endpoints });
  const r = requests[0];
  assert.equal(r.method, 'get');
  assert.equal(r.url, 'https://web.example.test/api/v1/devices');
  assert.equal(r.headers['X-Relay-Start'], undefined);
  assert.deepEqual(res, {
    event: {
      header: { namespace: 'Alexa.Discovery', name: 'Discover.Response', payloadVersion: '3', messageId: MESSAGE_ID },
      payload: { endpoints },
    },
  });
});

for (const [name, a] of [
  ['401', { status: 401 }],
  ['500', { status: 500 }],
  ['503 early answer', { status: 503, body: { error: 'SERVICE' } }],
  ['request timeout', { timeout: true }],
]) {
  test('Discover: ' + name + ' answers ENDPOINT_UNREACHABLE', async () => {
    assert.deepEqual(await run(discover(), a), {
      event: {
        header: { namespace: 'Alexa', name: 'ErrorResponse', messageId: MESSAGE_ID, payloadVersion: '3' },
        payload: { type: 'ENDPOINT_UNREACHABLE', message: 'Target endpoint unavailable.' },
      },
    });
  });
}

test('AcceptGrant: 200 passes the web answer through', async () => {
  const body = { event: { header: { namespace: 'Alexa.Authorization', name: 'AcceptGrant.Response' } } };
  assert.deepEqual(await run(acceptGrant(), { status: 200, body }), body);
  assert.equal(requests[0].url, 'https://web.example.test/api/v1/authorization');
  assert.equal(requests[0].headers['X-Relay-Start'], undefined);
});

for (const [name, a] of [
  ['500', { status: 500 }],
  ['503 early answer', { status: 503, body: { error: 'SERVICE' } }],
  ['request timeout', { timeout: true }],
]) {
  test('AcceptGrant: ' + name + ' answers ACCEPT_GRANT_FAILED', async () => {
    assert.deepEqual(await run(acceptGrant(), a), {
      event: {
        header: {
          messageId: MESSAGE_ID,
          namespace: 'Alexa.Authorization',
          name: 'ErrorResponse',
          payloadVersion: '3',
        },
        payload: { type: 'ACCEPT_GRANT_FAILED', message: 'Failed to handle the AcceptGrant directive' },
      },
    });
  });
}