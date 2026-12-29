# Using shell-parse

## Requirements

- **shfmt 3.15.0 or newer.** The package does not ship or run it: your code runs `shfmt --to-json` and passes the tree in. An older release is not refused, and commands are read wrongly: 3.14 loses some redirect operators and the assignments before a declaration, 3.13 numbers its operators differently (`>` reads as `<<<`), and 3.12 and earlier leave forms such as `${x:-d}` unread.
- **Node 18 or newer** for the built package (Node 16 lacks `Array.prototype.findLast`), or Bun, tested with 1.5.0.

| System                                           | Packaged shfmt | Enough |
| ------------------------------------------------ | -------------- | ------ |
| Fedora 44 (`sudo dnf install shfmt`)             | 3.7.0          | no     |
| Fedora Rawhide                                   | 3.15.0         | yes    |
| Debian stable, trixie (`sudo apt install shfmt`) | 3.8.0          | no     |
| Debian oldstable, bookworm                       | 3.6.0          | no     |
| Debian testing and unstable                      | 3.14.1         | no     |

Where the package is too old, take the binary from the [shfmt releases](https://github.com/mvdan/sh/releases), or run `go install mvdan.cc/sh/v3/cmd/shfmt@v3.15.0`, and put it on `PATH` ahead of the packaged one. `shfmt --version` shows which one runs.

## Install

```bash
pnpm add @rethunk/shell-parse
```

## Reading a command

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

Without file text, `bash x.sh` reads as a call to bash only. `scriptOfFiles` (`@rethunk/shell-parse/readFiles`) finds the script files, sourced files and make, npm and just recipes a command runs, reads them through a `FileReader` you supply, and completes the parse with their text; `unreadScripts` and `unwrittenScripts` list the files it could not read and the ones another call may write.

```ts
import { open, readdir, readFile, stat } from 'node:fs/promises'
import { scriptOfFiles, type FileReader } from '@rethunk/shell-parse/readFiles'

const reader: FileReader = {
  exists: (p) =>
    stat(p).then(
      () => true,
      // Only a missing path: one that cannot be looked at is reported unread.
      (e) => !['ENOENT', 'ENOTDIR'].includes(e.code),
    ),
  stat: async (p) => {
    const s = await stat(p)
    return { kind: s.isFile() ? 'file' : s.isDirectory() ? 'dir' : 'other', size: s.size }
  },
  read: (p) => readFile(p, 'utf8'),
  readHead: async (p, n) => {
    const f = await open(p)
    try {
      return (await f.read(new Uint8Array(n), 0, n, 0)).buffer.subarray(0, n)
    } finally {
      await f.close()
    }
  },
  list: (dir) => readdir(dir),
}
const script = await scriptOfFiles('bash x.sh', parse, reader, undefined, {
  cwd,
  walk: { cwd, home },
})
```

Under Bun, or to vendor the sources, import the TypeScript by path instead, as `@rethunk/shell-parse/src/shell.ts`. `scripts/shfmt` in the repository runs the tested shfmt release.
