import type { DirectiveHeader } from './directive.js';

/** How the Lambda handles a directive. */
export type Route =
  | 'accept-grant'
  | 'discover'
  | 'command'
  | 'report-state'
  /** Answered with INVALID_DIRECTIVE, without calling the web API. */
  | 'unsupported';

/** The controllers whose directives are forwarded to the web API. */
const COMMAND_NAMESPACES: ReadonlySet<string> = new Set([
  'Alexa.BrightnessController',
  'Alexa.ChannelController',
  'Alexa.ColorController',
  'Alexa.ColorTemperatureController',
  'Alexa.InputController',
  'Alexa.LockController',
  'Alexa.PercentageController',
  'Alexa.PlaybackController',
  'Alexa.PowerController',
  'Alexa.RangeController',
  'Alexa.SceneController',
  'Alexa.Speaker',
  'Alexa.StepSpeaker',
  'Alexa.ThermostatController',
]);

/** Directives in a forwarded namespace that the web API does not handle. */
const NOT_FORWARDED: ReadonlySet<string> = new Set([
  'Alexa.ChannelController.SkipChannels',
]);

/**
 * The directives Alexa sends to a smart home skill like this one, by
 * namespace. Only these names are written to the log; any other name came
 * from the event and could hold anything.
 */
const KNOWN_NAMES: Readonly<Record<string, readonly string[]>> = {
  Alexa: ['ReportState'],
  'Alexa.Authorization': ['AcceptGrant'],
  'Alexa.BrightnessController': ['SetBrightness', 'AdjustBrightness'],
  'Alexa.ChannelController': ['ChangeChannel', 'SkipChannels'],
  'Alexa.ColorController': ['SetColor'],
  'Alexa.ColorTemperatureController': [
    'SetColorTemperature',
    'IncreaseColorTemperature',
    'DecreaseColorTemperature',
  ],
  'Alexa.Discovery': ['Discover'],
  'Alexa.InputController': ['SelectInput'],
  'Alexa.LockController': ['Lock', 'Unlock'],
  'Alexa.ModeController': ['SetMode', 'AdjustMode'],
  'Alexa.PercentageController': ['SetPercentage', 'AdjustPercentage'],
  'Alexa.PlaybackController': [
    'Play',
    'Pause',
    'Stop',
    'Next',
    'Previous',
    'StartOver',
    'Rewind',
    'FastForward',
  ],
  'Alexa.PowerController': ['TurnOn', 'TurnOff'],
  'Alexa.RangeController': ['SetRangeValue', 'AdjustRangeValue'],
  'Alexa.SceneController': ['Activate', 'Deactivate'],
  'Alexa.Speaker': ['SetVolume', 'AdjustVolume', 'SetMute'],
  'Alexa.StepSpeaker': ['AdjustVolume', 'SetMute'],
  'Alexa.ThermostatController': [
    'SetTargetTemperature',
    'AdjustTargetTemperature',
    'SetThermostatMode',
    'ResumeSchedule',
  ],
  'Alexa.ToggleController': ['TurnOn', 'TurnOff'],
};

/** Whether the directive is one Alexa sends, so its name can be logged. */
export function isKnownDirective(header: DirectiveHeader): boolean {
  const names = Object.hasOwn(KNOWN_NAMES, header.namespace)
    ? KNOWN_NAMES[header.namespace]
    : undefined;
  return names?.includes(header.name) === true;
}

export function routeOf(header: DirectiveHeader): Route {
  const { namespace, name } = header;
  if (namespace === 'Alexa.Authorization') {
    return name === 'AcceptGrant' ? 'accept-grant' : 'unsupported';
  }
  if (namespace === 'Alexa.Discovery') {
    return name === 'Discover' ? 'discover' : 'unsupported';
  }
  if (
    COMMAND_NAMESPACES.has(namespace) &&
    !NOT_FORWARDED.has(`${namespace}.${name}`)
  ) {
    return 'command';
  }
  if (namespace === 'Alexa' && name === 'ReportState') {
    return 'report-state';
  }
  return 'unsupported';
}
