# Alexa Smart Home message schema

Amazon's JSON Schema (draft-04) of the messages a smart home skill sends to
Alexa, from [alexa/alexa-smarthome](https://github.com/alexa/alexa-smarthome)
at commit `d592bcfa2576eefe8dc3d29efc33142f276698ad`
(`validation_schemas/alexa_smart_home_message_schema.json`). `source.json`
records where it came from and its SHA-256, and a test checks the file
against it.

The tests check every reply the handler builds against this schema. The
schema is never part of the deployment package.

## Licence

These files are not under the Apache License. They are Amazon's, under the
Amazon Software License 1.0 in `LICENSE.txt`, with Amazon's notice in
`NOTICE.txt`. They are kept exactly as Amazon publishes them.

## Updating

Download the file at a newer commit, replace it, update `source.json`
(commit, date, URL, SHA-256, date retrieved) and run the tests.
