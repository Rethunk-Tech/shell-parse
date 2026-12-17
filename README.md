# shell-parse

Reads a Bash command as the calls a shell would run: each call's program, arguments and redirects,
seen through `sudo`, `env`, `bash -c`, substitutions, functions and git aliases.

```ts
import { commandsOf, scriptOf } from './shell'
import { parseJson } from './shellNodes'

const parse = (text: string) =>
  parseJson(Bun.spawnSync(['shfmt', '--to-json'], { stdin: Buffer.from(text) }).stdout.toString())
const script = scriptOf('cd /a && git -C b log | head', parse)
const calls = script ? commandsOf(script) : []
```

Install `@rethunk/shell-parse` from npm (`pnpm add @rethunk/shell-parse`). Under Node, import the compiled modules by name, as `@rethunk/shell-parse/shell`; under Bun, or to vendor the sources, import the TypeScript by path, as `@rethunk/shell-parse/src/shell.ts`. It needs shfmt 3.13 or newer at run time (3.14.1 pinned in `scripts/shfmt`).
