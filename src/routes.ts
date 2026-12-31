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
