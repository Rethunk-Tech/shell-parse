# shell-parse

Reads a Bash command as the calls a shell would run: each call's program, arguments and redirects,
seen through `sudo`, `env`, `bash -c`, substitutions, functions and git aliases.

```ts
import { spawnSync } from 'node:child_process'
import { commandsOf, scriptOf } from '@rethunk/shell-parse/shell'
import { parseJson } from '@rethunk/shell-parse/shellNodes'

const parse = (text: string) =>
  parseJson(spawnSync('shfmt', ['--to-json'], { input: text, encoding: 'utf8' }).stdout)
const script = scriptOf('cd /a && git -C b log | head', parse)
const calls = script ? commandsOf(script) : []
```

Programs the parser does not know by default are rules you opt into when you read the script: `rgit` (`@rethunk/shell-parse/tools/rgit`) reads as a git front end, and `gate` (`@rethunk/shell-parse/tools/gate`) runs the command after its own words.

```ts
import { gate } from '@rethunk/shell-parse/tools/gate'
import { rgit } from '@rethunk/shell-parse/tools/rgit'

const script = scriptOf('rgit push', parse, undefined, { tools: [rgit, gate] })
```

Install it with `pnpm add @rethunk/shell-parse`. Under Bun, or to vendor the sources, import the TypeScript by path instead, as `@rethunk/shell-parse/src/shell.ts`. It reads the trees of shfmt 3.7 and newer; `${VAR:-d}` defaults resolve with 3.13 or newer (`scripts/shfmt` pins the tested release).
