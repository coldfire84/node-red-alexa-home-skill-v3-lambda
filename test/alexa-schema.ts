import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv-draft-04';
import addFormats from 'ajv-formats';

/*
 * Checks replies against Amazon's Alexa Smart Home message schema, kept in
 * vendor/alexa-smarthome exactly as Amazon publishes it. For tests only:
 * the schema is never part of the deployment package.
 *
 * The schema is one large oneOf with a branch per message type. Each reply
 * is checked against the branch for its header's namespace and name, so a
 * failure lists what is wrong with that message rather than every message
 * type it is not.
 */

const VENDOR = new URL('../vendor/alexa-smarthome/', import.meta.url);
const SCHEMA_FILE = new URL('alexa_smart_home_message_schema.json', VENDOR);
const SOURCE_FILE = new URL('source.json', VENDOR);

interface SchemaNode {
  readonly oneOf?: readonly SchemaNode[];
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly enum?: readonly unknown[];
}

export interface Issue {
  readonly path: string;
  readonly message: string;
}

function strings(node: SchemaNode | undefined, path: readonly string[]) {
  let current = node;
  for (const key of path) {
    current = current?.properties?.[key];
  }
  return (current?.enum ?? []).filter(
    (value): value is string => typeof value === 'string',
  );
}

/** "namespace name" of each message type, to its JSON pointer in the schema. */
function messageTypes(root: SchemaNode): Map<string, string> {
  const pointers = new Map<string, string>();
  for (const [index, branch] of (root.oneOf ?? []).entries()) {
    const leaves = branch.oneOf === undefined ? [branch] : branch.oneOf;
    for (const [inner, leaf] of leaves.entries()) {
      const pointer =
        branch.oneOf === undefined
          ? `/oneOf/${String(index)}`
          : `/oneOf/${String(index)}/oneOf/${String(inner)}`;
      for (const namespace of strings(leaf, ['event', 'header', 'namespace'])) {
        for (const name of strings(leaf, ['event', 'header', 'name'])) {
          const key = `${namespace} ${name}`;
          if (!pointers.has(key)) {
            pointers.set(key, pointer);
          }
        }
      }
    }
  }
  return pointers;
}

function createValidator(): (type: string) => ValidateFunction | undefined {
  const schema = JSON.parse(readFileSync(SCHEMA_FILE, 'utf8')) as SchemaNode;
  const ajv = new Ajv({
    allErrors: true,
    strict: false,
    // Some patterns in the schema use escapes, such as \_, that unicode
    // regular expressions reject; compile them without the u flag.
    code: {
      regExp: Object.assign(
        (pattern: string, flags: string) =>
          new RegExp(pattern, flags.replace('u', '')),
        { code: 'RegExp' },
      ),
    },
  });
  addFormats(ajv);
  // Numeric formats the schema names; the type keyword already checks them.
  for (const format of ['double', 'int32']) {
    ajv.addFormat(format, true);
  }
  ajv.addSchema(schema, 'alexa');
  const pointers = messageTypes(schema);
  const compiled = new Map<string, ValidateFunction>();
  return (type) => {
    const pointer = pointers.get(type);
    if (pointer === undefined) {
      return undefined;
    }
    const validate =
      compiled.get(pointer) ?? ajv.compile({ $ref: `alexa#${pointer}` });
    compiled.set(pointer, validate);
    return validate;
  };
}

let validatorFor: ReturnType<typeof createValidator> | undefined;

function at(value: unknown, path: readonly string[]): unknown {
  let current = value;
  for (const key of path) {
    current =
      typeof current === 'object' && current !== null
        ? (current as Record<string, unknown>)[key]
        : undefined;
  }
  return current;
}

function schemaIssues(errors: readonly ErrorObject[]): Issue[] {
  return errors.map((error) => ({
    path: error.instancePath === '' ? '/' : error.instancePath,
    message: error.message ?? error.keyword,
  }));
}

/** Checks a message to Alexa against the schema branch for its type. */
export function validateAlexaMessage(message: unknown): Issue[] {
  validatorFor ??= createValidator();
  const namespace = at(message, ['event', 'header', 'namespace']);
  const name = at(message, ['event', 'header', 'name']);
  if (typeof namespace !== 'string' || typeof name !== 'string') {
    return [{ path: '/event/header', message: 'has no namespace and name' }];
  }
  const type = `${namespace} ${name}`;
  const validate = validatorFor(type);
  if (validate === undefined) {
    return [
      { path: '/event/header', message: `${type} is not a message to Alexa` },
    ];
  }
  return validate(message) ? [] : schemaIssues(validate.errors ?? []);
}

function echo(path: string, expected: unknown, actual: unknown): Issue[] {
  return expected === undefined || expected === actual
    ? []
    : [
        {
          path,
          message: `must be ${JSON.stringify(expected)}, as in the directive; got ${JSON.stringify(actual)}`,
        },
      ];
}

/**
 * Checks a reply to a directive: the schema, plus what the schema cannot
 * say. A reply has a new messageId and echoes the directive's
 * correlationToken and endpointId.
 */
export function validateAlexaResponse(
  reply: unknown,
  directive: unknown,
): Issue[] {
  const messageId = at(reply, ['event', 'header', 'messageId']);
  return [
    ...validateAlexaMessage(reply),
    ...(messageId !== undefined &&
    messageId === at(directive, ['directive', 'header', 'messageId'])
      ? [
          {
            path: '/event/header/messageId',
            message: "reuses the directive's messageId",
          },
        ]
      : []),
    ...echo(
      '/event/header/correlationToken',
      at(directive, ['directive', 'header', 'correlationToken']),
      at(reply, ['event', 'header', 'correlationToken']),
    ),
    ...echo(
      '/event/endpoint/endpointId',
      at(directive, ['directive', 'endpoint', 'endpointId']),
      at(reply, ['event', 'endpoint', 'endpointId']),
    ),
  ];
}

/** Whether the vendored schema is the file source.json records. */
export function vendoredSchemaDigest(): { expected: string; actual: string } {
  const source = JSON.parse(readFileSync(SOURCE_FILE, 'utf8')) as {
    sha256: string;
  };
  return {
    expected: source.sha256,
    actual: createHash('sha256')
      .update(readFileSync(SCHEMA_FILE))
      .digest('hex'),
  };
}
