import { randomUUID } from 'node:crypto';

/*
 * Directives as Alexa sends them, one per interface the skill handles, and
 * the web API's answers. Every value is made up: tests never carry real
 * tokens, devices or accounts.
 */

/** A directive as JSON on the wire. */
export interface AlexaDirective {
  readonly directive: {
    readonly header: Record<string, string>;
    readonly endpoint?: Record<string, unknown>;
    readonly payload: Record<string, unknown>;
  };
}

export const ACCESS_TOKEN = 'test-access-token';
const ENDPOINT_ID = 'test-endpoint-1';
const PAYLOAD_VERSION = '3';

interface DirectiveOptions {
  readonly namespace: string;
  readonly name: string;
  readonly payload?: Record<string, unknown>;
  /** null for directives without an endpoint (Discover, AcceptGrant). */
  readonly endpointId?: string | null;
  /** Unique per directive by default; null for directives without one. */
  readonly correlationToken?: string | null;
}

/** A directive with a new messageId and, by default, an endpoint. */
function buildDirective(options: DirectiveOptions): AlexaDirective {
  const {
    namespace,
    name,
    payload = {},
    endpointId = ENDPOINT_ID,
    correlationToken = `test-correlation-${randomUUID()}`,
  } = options;
  const header: Record<string, string> = {
    namespace,
    name,
    payloadVersion: PAYLOAD_VERSION,
    messageId: randomUUID(),
  };
  if (correlationToken !== null) {
    header.correlationToken = correlationToken;
  }
  return {
    directive: {
      header,
      ...(endpointId === null
        ? {}
        : {
            endpoint: {
              scope: { type: 'BearerToken', token: ACCESS_TOKEN },
              endpointId,
              cookie: {},
            },
          }),
      payload,
    },
  };
}

/** The interface of each state property the tests use. */
const PROPERTY_NAMESPACES = {
  powerState: 'Alexa.PowerController',
  brightness: 'Alexa.BrightnessController',
} as const;

/** A state property read just now. */
function buildProperty(
  name: keyof typeof PROPERTY_NAMESPACES,
  value: unknown,
): Record<string, unknown> {
  return {
    namespace: PROPERTY_NAMESPACES[name],
    name,
    value,
    timeOfSample: new Date().toISOString(),
    uncertaintyInMilliseconds: 500,
  };
}

/** An Alexa.Response to a directive, as the web API builds it. */
function buildResponse(
  directive: AlexaDirective,
  properties: readonly Record<string, unknown>[],
): unknown {
  const { header, endpoint } = directive.directive;
  return {
    event: {
      header: {
        namespace: 'Alexa',
        name: 'Response',
        payloadVersion: PAYLOAD_VERSION,
        messageId: randomUUID(),
        ...(header.correlationToken === undefined
          ? {}
          : { correlationToken: header.correlationToken }),
      },
      ...(endpoint === undefined
        ? {}
        : { endpoint: { endpointId: endpoint.endpointId } }),
      payload: {},
    },
    context: { properties },
  };
}

/** The controllers the deployed handler forwards to /api/v1/command2. */
export const COMMAND_DIRECTIVES: readonly AlexaDirective[] = [
  buildDirective({
    namespace: 'Alexa.BrightnessController',
    name: 'SetBrightness',
    payload: { brightness: 42 },
  }),
  buildDirective({
    namespace: 'Alexa.ChannelController',
    name: 'ChangeChannel',
    payload: { channel: { number: '1234' }, channelMetadata: {} },
  }),
  buildDirective({
    namespace: 'Alexa.ColorController',
    name: 'SetColor',
    payload: { color: { hue: 350.5, saturation: 0.7138, brightness: 0.6524 } },
  }),
  buildDirective({
    namespace: 'Alexa.ColorTemperatureController',
    name: 'SetColorTemperature',
    payload: { colorTemperatureInKelvin: 2700 },
  }),
  buildDirective({
    namespace: 'Alexa.InputController',
    name: 'SelectInput',
    payload: { input: 'HDMI 1' },
  }),
  buildDirective({ namespace: 'Alexa.LockController', name: 'Lock' }),
  buildDirective({
    namespace: 'Alexa.PercentageController',
    name: 'SetPercentage',
    payload: { percentage: 74 },
  }),
  buildDirective({ namespace: 'Alexa.PlaybackController', name: 'Play' }),
  buildDirective({ namespace: 'Alexa.PowerController', name: 'TurnOn' }),
  buildDirective({
    namespace: 'Alexa.RangeController',
    name: 'SetRangeValue',
    payload: { rangeValue: 3 },
  }),
  buildDirective({ namespace: 'Alexa.SceneController', name: 'Activate' }),
  buildDirective({
    namespace: 'Alexa.Speaker',
    name: 'SetVolume',
    payload: { volume: 10 },
  }),
  buildDirective({
    namespace: 'Alexa.StepSpeaker',
    name: 'AdjustVolume',
    payload: { volumeSteps: 3 },
  }),
  buildDirective({
    namespace: 'Alexa.ThermostatController',
    name: 'SetTargetTemperature',
    payload: { targetSetpoint: { value: 21, scale: 'CELSIUS' } },
  }),
];

export const TURN_ON = buildDirective({
  namespace: 'Alexa.PowerController',
  name: 'TurnOn',
});

export const REPORT_STATE = buildDirective({
  namespace: 'Alexa',
  name: 'ReportState',
});

export const DISCOVER = buildDirective({
  namespace: 'Alexa.Discovery',
  name: 'Discover',
  endpointId: null,
  correlationToken: null,
  payload: { scope: { type: 'BearerToken', token: ACCESS_TOKEN } },
});

export const ACCEPT_GRANT = buildDirective({
  namespace: 'Alexa.Authorization',
  name: 'AcceptGrant',
  endpointId: null,
  correlationToken: null,
  payload: {
    grant: { type: 'OAuth2.AuthorizationCode', code: 'test-grant-code' },
    grantee: { type: 'BearerToken', token: ACCESS_TOKEN },
  },
});

/** Directives the deployed handler answers itself, without the web API. */
export const UNFORWARDED_DIRECTIVES: readonly AlexaDirective[] = [
  buildDirective({
    namespace: 'Alexa.ModeController',
    name: 'SetMode',
    payload: { mode: 'Position.Up' },
  }),
  buildDirective({ namespace: 'Alexa.ToggleController', name: 'TurnOn' }),
  buildDirective({
    namespace: 'Alexa.ChannelController',
    name: 'SkipChannels',
    payload: { channelCount: 1 },
  }),
];

/** A directive outside the handled interfaces that has no endpoint. */
export const UNFORWARDED_WITHOUT_ENDPOINT = buildDirective({
  namespace: 'Alexa.Unknown',
  name: 'Unknown',
  endpointId: null,
  correlationToken: null,
});

/** Names Alexa does not send in these namespaces. */
export const UNKNOWN_AUTHORIZATION = buildDirective({
  namespace: 'Alexa.Authorization',
  name: 'Unknown',
  endpointId: null,
  correlationToken: null,
  payload: { grantee: { type: 'BearerToken', token: ACCESS_TOKEN } },
});

export const UNKNOWN_DISCOVERY = buildDirective({
  namespace: 'Alexa.Discovery',
  name: 'Unknown',
  endpointId: null,
  correlationToken: null,
  payload: { scope: { type: 'BearerToken', token: ACCESS_TOKEN } },
});

/** The web API's Alexa.Response to a command. */
export function webCommandResponse(directive: AlexaDirective): unknown {
  return buildResponse(
    directive,
    directive === TURN_ON ? [buildProperty('powerState', 'ON')] : [],
  );
}

/** The web API's /api/v1/getstate body: the endpoint's properties. */
export const WEB_STATE_PROPERTIES = [
  buildProperty('powerState', 'ON'),
  buildProperty('brightness', 40),
];

/** The web API's /api/v1/devices body: discovery endpoints. */
export const WEB_ENDPOINTS = [
  {
    endpointId: '1',
    friendlyName: 'Kitchen light',
    description: 'Light',
    manufacturerName: 'Node-RED',
    displayCategories: ['LIGHT'],
    capabilities: [
      { type: 'AlexaInterface', interface: 'Alexa', version: '3' },
      {
        type: 'AlexaInterface',
        interface: 'Alexa.PowerController',
        version: '3',
        properties: {
          supported: [{ name: 'powerState' }],
          proactivelyReported: true,
          retrievable: true,
        },
      },
    ],
  },
];

/** The web API's AcceptGrant success body. */
export function webAcceptGrantResponse(): unknown {
  return {
    event: {
      header: {
        namespace: 'Alexa.Authorization',
        name: 'AcceptGrant.Response',
        payloadVersion: '3',
        messageId: 'web-generated-message-id',
      },
      payload: {},
    },
  };
}
