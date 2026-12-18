# Contributing

## Setup

Install [Bun](https://bun.com) 1.4 or later, then:

```sh
bun install
bun run start              # run from source
bun run typecheck
bun run test               # unit and interface tests
tests/integration/run.sh   # needs Docker; also accepts debian:stable
bun run build              # dist/sentinel
bun run screenshots        # regenerate docs/images from made-up data
```

Tests never need a real machine, and destructive tests must never run against
one.

## Layout

```
src/
  cli/       commands and interactive wizards
  config/    schema, validation, storage
  ssh/       connection, error classification, states
  metrics/   remote collection and parsing
  docker/    commands and parsing
  power/     wake, shutdown, restart, suspend; Linux specifics
  tui/       screens
```

`config`, `ssh`, `metrics`, `docker` and `power` do not depend on the interface.

## Decisions and vocabulary

Read [GLOSSARY.md](GLOSSARY.md) for terms, [docs/adr](docs/adr) for
architecture decisions and [docs/discovery.md](docs/discovery.md) for scope.

## Releases

Push a tag `vX.Y.Z` matching `version` in `package.json`. The release workflow
builds and tests each binary and publishes them with `SHA256SUMS`. macOS
binaries are not notarized.
