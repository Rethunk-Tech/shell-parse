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

const script = scriptOf('rgit push', parse, undefined, { tools: [rgit, gate] })
```

It reads the command text only. A program a variable or a config file carries is out of scope: `BASH_ENV`, `ENV`, `GIT_SSH_COMMAND`, `GIT_EDITOR`, `PAGER`, a key in `.git/config` and the like run a program the text never names. The config a git call sets on its own command line or in `GIT_CONFIG_*` is read: `gitConfigOf(call)` (`@rethunk/shell-parse/shellCall`) maps each key (`core.pager`, `core.sshcommand`) to its value, `undefined` where only the run knows it, so a guard can refuse `git -c core.pager=CMD log`. `writeTexts(call)`, `writtenBy(calls)` and the rest of `@rethunk/shell-parse/writes` list the paths a call writes through its arguments (`dd of=F`, `sed -i F`, `tee F`, `cp A DEST`, inline interpreter code); `writtenBy` is `undefined` when a call (`python3 -c`, an xargs placeholder) may write any path. The list over-reports (a writer's option words, such as `tee -a`, appear beside its paths): match it against the paths you guard.
`scriptOf` and `scriptOfAsync` complete the parse by walking the script, so pass the options you will later call `commandsOf` with as `walk`: `scriptOf(text, parse, env, { walk: { cwd, home, vars, known } })`. A text the walk reads but the completion never parsed (a nested `eval git -C ~ push` once `home` is known) would otherwise stay unread. Texts that never parsed, or that the walk cut at its depth cap, are entries of `script.nested` set to `undefined`; `completeAsync(script, parse, walkOptions)` takes the same options.

Install it with `pnpm add @rethunk/shell-parse`. Under Bun, or to vendor the sources, import the TypeScript by path instead, as `@rethunk/shell-parse/src/shell.ts`. It reads the trees of shfmt 3.7 and newer; `${VAR:-d}` defaults resolve with 3.13 or newer (`scripts/shfmt` pins the tested release).
