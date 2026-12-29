# Contributing

Read [`AGENTS.md`](AGENTS.md) first.

## Development needs

Bun 1.5.0 (`bun install`), shfmt 3.15.0 or newer on `PATH` (`export PATH="$(scripts/shfmt --dir):$PATH"` downloads and checks the pinned binary), `gate`, `shellcheck` and `gitleaks`.

## Commits

`type(scope): subject` — imperative, about 72 characters, one logical unit, why in the body, no AI
trailers.

## Gate

```bash
gate
```

`gate` is what the CI gate job runs; `gate --list` shows its steps.

## Exports

Every module under `src/` is a public export, as TypeScript by path and as compiled JavaScript by name, so a new
module is new public API. Tests live in `test/` and import by relative path.

## Dependencies

The package has no runtime dependencies; a new one needs a reason the platform cannot meet.

## Changelog

[`CHANGELOG.md`](CHANGELOG.md): Keep a Changelog, newest first. Add to Unreleased in the same commit
as a behaviour change. Refactors, tests and docs do not.

Run `rgit release vX.Y.Z` to cut a release (it bumps `package.json` `version`, tags, and pushes); the tag
workflow publishes it.
