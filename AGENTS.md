# AGENTS.md

`shell-parse` reads a Bash command as the calls a shell would run, from the JSON syntax tree of
`shfmt --to-json` (mvdan/sh). It spawns nothing and imports nothing outside `src/`: the caller runs
shfmt and passes each parse in.

## Shape

- A `vX.Y.Z` tag publishes to npm. `src/*.ts` is also exported as source for Bun and vendoring: never edit a vendored
  copy; change it here, commit, then bump the pin.
- Relative imports keep their `.ts` extension (canon); `tsc` rewrites it to `.js` in `dist`.
- Each `src/` file's header comment says what it holds.
