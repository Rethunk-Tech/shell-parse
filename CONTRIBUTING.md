# Contributing

Read [`AGENTS.md`](AGENTS.md) first.

## Commits

`type(scope): subject` — imperative, about 72 characters, one logical unit, why in the body, no AI
trailers.

## Gate

```bash
gate
```

`gate` is what the CI gate job runs.

## Exports

nomad-hud vendors this module through its own `vendor-shell-parse` script and bosun links it as a sibling. A new export needs a
call site in one of them, not a use for it here. Tests sit beside the code and import it by relative path, so they
are not a reason to export anything.

## Dependencies

A new dependency needs a reason the platform cannot meet. Anything the consumer must share one copy
of is a peer dependency, never a dependency.

## Changelog

[`CHANGELOG.md`](CHANGELOG.md): Keep a Changelog, newest first. Add to Unreleased in the same commit
as a behaviour change. Refactors, tests and docs do not.

Run `rgit release vX.Y.Z` to cut a release (it bumps `package.json` `version`, tags, and pushes); the tag
workflow publishes it.
