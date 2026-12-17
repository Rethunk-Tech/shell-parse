# shell-parse

Reads a Bash command as the calls a shell would run: each call's program, arguments and redirects,
seen through `sudo`, `env`, `bash -c`, substitutions, functions and git aliases.

```ts
import { spawnSync } from 'node:child_process'
import { commandsOf, scriptOf } from '@rethunk/shell-parse/shell'
import { type Dialect, parseJson } from '@rethunk/shell-parse/shellNodes'

const parse = (text: string, dialect?: Dialect) =>
  parseJson(
    spawnSync('shfmt', ['--to-json', ...(dialect === 'zsh' ? ['-ln', 'zsh'] : [])], {
      input: text,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024, // the tree is about 200 times the text; the 1 MiB default fails near 4.5 KB
    }).stdout,
  )
const script = scriptOf('cd /a && git -C b log | head', parse)
const calls = script ? commandsOf(script) : []
```

Programs the parser does not know by default are rules you opt into when you read the script: `rgit` (`@rethunk/shell-parse/tools/rgit`) reads as a git front end, and `gate` (`@rethunk/shell-parse/tools/gate`) runs the command after its own words.

```ts
import { scriptOf } from '@rethunk/shell-parse/shell'
import { gate } from '@rethunk/shell-parse/tools/gate'
import { rgit } from '@rethunk/shell-parse/tools/rgit'

const script = scriptOf('rgit land', parse, undefined, { tools: [rgit, gate] })
```

It reads the command text only. A program a variable or a config file carries is out of scope: `BASH_ENV`, `ENV`, `GIT_SSH_COMMAND`, `GIT_EDITOR`, `PAGER`, `git -c core.pager=CMD`, `core.sshCommand` and the like run a program the text never names.

Install it with `pnpm add @rethunk/shell-parse`. Under Bun, or to vendor the sources, import the TypeScript by path instead, as `@rethunk/shell-parse/src/shell.ts`. It reads the trees of shfmt 3.7 and newer; `${VAR:-d}` defaults resolve with 3.13 or newer (`scripts/shfmt` pins the tested release).
