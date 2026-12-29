// Commands that run another command or script from their own arguments (find -exec, env -S, trap,
// flock, su -c, script -c, parallel, git submodule foreach, git rebase -x).

import { ENV_SPLIT, envSplitPieces } from './envSplit.ts'
import { BUN_VALUE_FLAGS } from './inlineCode.ts'
import { longOptName } from './longOpt.ts'
import { gitVerb, localSshCommand, shellFlags } from './shellCall.ts'
import { type Call, DYN, type Piece, type Word, type Wrapper } from './shellNodes.ts'
import { joinPath } from './shellWords.ts'
import { commandAt, hyperfinePieces, suScripts } from './wrapperOptions.ts'
import { ENV_LONGS, hasShellFlag, SHELL_FLAGS, WRAPPERS } from './wrappers.ts'

// The words as the outer shell hands them to a wrapped program: a word it expands to a known value is that value,
// quoted, since the program's own shell no longer has the variable; any other word stays as written.
export const handedRaw = (words: Word[]) => ({
  text: words
    .map((a) =>
      a.expands && a.value !== undefined ? `'${a.value.replaceAll("'", "'\\''")}'` : a.raw,
    )
    .join(' '),
  base: undefined,
})
// GNU parallel's options that take the next word (`--jobs 4`).
const PARALLEL_VALUES = new Set(
  '-j --jobs -P -n --max-args -N -L --max-lines -l -a --arg-file -S --sshlogin -C --colsep -d --delimiter --results --res --joblog --timeout --delay --retries --load --memfree --tmpdir -I -E --header --trim --tagstring --workdir --wd --block --recstart --recend --shard --sshdelay --halt'.split(
    ' ',
  ),
)
const parallelCommandAt = (values: (string | undefined)[]) => {
  let i = 0
  while (i < values.length && values[i]?.startsWith('-') === true) {
    i += 1 + Number(PARALLEL_VALUES.has(values[i] ?? ''))
  }
  return i < values.length && values[i] !== ':::' && values[i] !== '::::' ? i : -1
}
const INPUTS = /^::::?\+?$/u
const PLAIN_INPUT = /^[\w./:@%+=,-]+$/u
// Options that leave each input a job of its own.
const ONE_EACH =
  /^(?:-j\d*|-P\d*|-[kuv]|--(?:jobs|keep-order|lb|line-buffer|ungroup|halt|joblog|results|delay|timeout|retries|tag|bar|eta|dry-run)?)(?:=.*)?$/u
const MAX_JOBS = 16
const PLACEHOLDER = /\{[^{}\s,]*\}/gu
// The inputs after `:::`, or one unknown when they are not all written out or not run one by one.
const parallelInputs = (args: Word[], options: Word[], end: number) => {
  const given = args.slice(end + 1)
  const each = options.every(
    ({ value = '' }, i) => ONE_EACH.test(value) || PARALLEL_VALUES.has(options[i - 1]?.value ?? ''),
  )
  const written = given.every(
    ({ value, splits }) => value !== undefined && !splits && !INPUTS.test(value),
  )
  return end >= 0 && args[end]?.value === ':::' && given.length <= MAX_JOBS && each && written
    ? given.map((a) => a.text)
    : [DYN]
}
// GNU parallel joins its command's words into one line a shell reads, each input quoted at `{}` or at the end;
// with no command each input is a line.
const parallelPieces = (args: Word[]): Piece[] => {
  const values = args.map((a) => a.value)
  const at = parallelCommandAt(values)
  const end = values.findIndex((v) => INPUTS.test(v ?? ''))
  // `parallel -j4` names no command: its flags alone run nothing.
  if (at < 0 && end < 0) {
    return []
  }
  const options = args.slice(0, at < 0 ? end : at)
  const words = at < 0 ? [] : args.slice(at, end < 0 ? undefined : end)
  if (options.some((a) => a.value === '-q' || a.value === '--quote')) {
    return [handedRaw(words)]
  }
  const line = words.map((a) => a.text).join(' ')
  return parallelInputs(args, options, end).map((input) => {
    const plain = input === DYN || PLAIN_INPUT.test(input)
    const quoted = plain ? input : `'${input.replaceAll("'", "'\\''")}'`
    const filled = line.replace(PLACEHOLDER, (hole) => (hole === '{}' ? quoted : DYN))
    const appended = filled === line ? `${line} ${quoted}` : filled
    return { text: words.length === 0 ? input : appended, base: undefined }
  })
}
const NPM_EXEC = new Set(['exec', 'x'])
// A package runner's options that take the next word (`-p NAME`, `--cache DIR`).
const RUNNER_VALUE_FLAGS = new Set([
  '-p',
  '--package',
  '--prefix',
  '-C',
  '--workspace',
  '-w',
  '--cache',
  '--registry',
  '--userconfig',
  '--loglevel',
])
// The words a package runner runs: past its own options, from its first operand (the package) on.
const runnerWords = (args: Word[], from: number) => {
  let i = from
  while (i < args.length) {
    const v = args[i]?.value ?? ''
    if (v === '--') {
      i += 1
      break
    }
    if (!v.startsWith('-') || v === '-') {
      break
    }
    i += RUNNER_VALUE_FLAGS.has(v) ? 2 : 1
  }
  return args.slice(i)
}
// A script cluster ending its flags in `c`: letters before it take no value; the command is attached or next.
const SCRIPT_C = /^-[^-cIOBTmoEt]*c(?<cmd>.*)$/su
export const RUN_FLAG = new Set(['-exec', '-execdir', '-ok', '-okdir'])
export const FD_EXEC = new Set(['-x', '--exec', '-X', '--exec-batch'])
// `-HX rm`: the exec flag sits in a short cluster after no letter that takes a value (`-tx` is a type); `--exec=rm`
// and `-xrm` carry the first word attached.
const FD_EXEC_CLUSTER = /^-(?:[^-detESocjCxX=]*[xX])(?:=?(?<first>.+))?$/su
const FD_EXEC_ATTACHED = /^--exec(?:-batch)?=(?<first>.*)$/su
// util-linux script's long options.
const SCRIPT_LONGS = [
  '--append',
  '--command',
  '--echo',
  '--return',
  '--log-in',
  '--log-out',
  '--log-io',
  '--log-timing',
  '--logging-format',
  '--flush',
  '--force',
  '--quiet',
  '--timing',
  '--output-limit',
  '--help',
  '--version',
]
const SCRIPT_FLAG = new Set(['-c', '--command', '-x', '--exec'])
const FILTERS = new Set([
  '--env-filter',
  '--tree-filter',
  '--index-filter',
  '--parent-filter',
  '--msg-filter',
  '--commit-filter',
  '--tag-name-filter',
  '--setup',
])
const TRANSPORT = new Set(['fetch', 'pull', 'push', 'clone', 'ls-remote', 'archive', 'send-pack'])
// rebase's `-xCMD`, and `-ix CMD` where the group ends in x: the command is the rest of the word or the next one.
const EXEC_ATTACHED = /^-[a-wyzA-Z]*x(?<cmd>.*)$/u
const attachedExec = (words: Word[]) =>
  words.flatMap((a, i) => {
    const cmd = EXEC_ATTACHED.exec(a.value ?? '')?.groups?.cmd
    const next = words[i + 1]
    if (cmd === undefined) {
      return []
    }
    if (cmd === '') {
      return next ? [next.script] : []
    }
    return [{ text: cmd, base: undefined }]
  })
// `-iS` / `-vS` with the script in the next word.
const ENV_SPLIT_CLUSTER = /^-[iv0]+S$/u
const optionValue = (words: Word[], names: Set<string>) =>
  words.flatMap((a, i) => {
    const v = a.value ?? ''
    const attached = names.has('-S') ? ENV_SPLIT.exec(v)?.groups?.script : undefined
    const next = words[i + 1]
    if (names.has('-S') && ENV_SPLIT_CLUSTER.test(v) && next) {
      return [next.script]
    }
    if (attached !== undefined) {
      return [{ text: attached, base: undefined }]
    }
    const eq = v.indexOf('=')
    const head = eq > 0 ? v.slice(0, eq) : v
    const name = names.has(head) ? head : longOptName(head, [...names])
    if (name === undefined || !names.has(name)) {
      return []
    }
    if (eq > 0) {
      return [{ text: v.slice(eq + 1), base: undefined }]
    }
    return next ? [next.script] : []
  })
// util-linux script runs `-c` through a shell, and so the words after `--`, joined by spaces.
const scriptPieces = (args: Word[]): Piece[] => {
  const end = args.findIndex((a) => a.value === '--')
  const pieces = args.slice(0, end < 0 ? undefined : end).flatMap((a, i): Piece[] => {
    const v = a.value ?? ''
    const long = longOptName(v, SCRIPT_LONGS) === '--command'
    if (long && v.includes('=')) {
      return [{ text: v.slice(v.indexOf('=') + 1), base: undefined }]
    }
    const cmd = long ? '' : SCRIPT_C.exec(v)?.groups?.cmd
    if (cmd) {
      return [{ text: cmd, base: undefined }]
    }
    const next = args[i + 1]
    return cmd === '' && next ? [next.script] : []
  })
  const after = end < 0 ? [] : args.slice(end + 1)
  const text = after.map((w) => w.value ?? w.raw).join(' ')
  return [...pieces, { text, base: undefined }]
}
// The scripts a git subcommand hands a shell: foreach, rebase --exec, bisect run, filter-branch filters, a
// diff tool's command, and a local transport's helper programs.
const gitPieces = (call: Call): Piece[] => {
  const verb = gitVerb(call)
  const rest = call.argv.slice((verb?.at ?? 0) + 1)
  const sub = rest.findIndex((a) => !a.value?.startsWith('-'))
  if (verb?.verb === 'submodule' && rest[sub]?.value === 'foreach') {
    // foreach joins its arguments into one script for sh to run; only the words before the command are options.
    const words = rest.slice(sub + 1)
    const at = words.findIndex((a) => !a.value?.startsWith('-'))
    const command = at < 0 ? [] : words.slice(at)
    const [only] = command
    return [
      command.length === 1 && only
        ? only.script
        : { text: command.map((a) => a.value ?? '').join(' '), base: undefined },
    ]
  }
  if (verb?.verb === 'rebase') {
    return [...optionValue(rest, SCRIPT_FLAG), ...attachedExec(rest)]
  }
  if (verb?.verb === 'bisect' && rest[0]?.value === 'run') {
    return [handedRaw(rest.slice(1))]
  }
  if (verb?.verb === 'for-each-repo') {
    return forEachRepoPieces(rest)
  }
  if (verb?.verb === 'filter-branch') {
    return optionValue(rest, FILTERS)
  }
  if (verb?.verb === 'difftool' || verb?.verb === 'mergetool') {
    return optionValue(rest, new Set(['-x', '--extcmd']))
  }
  if (verb?.verb !== undefined && TRANSPORT.has(verb.verb)) {
    // A local transport runs these through a shell.
    const names = new Set(['--upload-pack', '--receive-pack', '--exec'])
    if (verb.verb === 'clone') {
      names.add('-u')
    }
    return optionValue(rest, names)
  }
  return []
}
// ssh to this machine runs its command here, past any check of the typed command: the command is read as typed.
const sshPieces = (args: Word[]): Piece[] => {
  // ssh hands the remote shell its arguments joined by spaces, so a quoted argument is the text it holds.
  const command = localSshCommand(args) ?? []
  return [{ text: command.map((w) => w.value ?? w.raw).join(' '), base: undefined }]
}
// git for-each-repo runs the rest of its words as a git command in each listed repository.
const forEachRepoPieces = (rest: Word[]): Piece[] => {
  let i = 0
  while (rest[i]?.value?.startsWith('-') === true) {
    i += rest[i]?.value === '--config' ? 2 : 1
  }
  const command = rest.slice(i)
  const repo = rest[0]
  return command.length === 0 || !repo
    ? []
    : [
        {
          text: `git ${command.map((w) => w.raw).join(' ')}`,
          base: undefined,
          dir: { ...repo, value: undefined },
        },
      ]
}
const fdAttached = (a: Word | undefined) => {
  const v = a?.value ?? ''
  if (FD_EXEC_ATTACHED.test(v)) {
    return FD_EXEC_ATTACHED.exec(a?.raw ?? '')?.groups?.first
  }
  return FD_EXEC.has(v) ? undefined : FD_EXEC_CLUSTER.exec(v)?.groups?.first
}
// fd's command takes every word after the flag, up to a `;`. `at` indexes the flag in args; `first` is the command's
// first word.
export const fdExec = (
  args: Word[],
  from = 0,
): { at: number; first: string | undefined } | undefined => {
  const at = args.findIndex((a, i) => {
    const v = a.value ?? ''
    return i >= from && (FD_EXEC.has(v) || FD_EXEC_CLUSTER.test(v) || FD_EXEC_ATTACHED.test(v))
  })
  return at < 0 ? undefined : { at, first: fdAttached(args[at]) ?? args[at + 1]?.value }
}
const fdPieces = (args: Word[]): Piece[] => {
  const pieces: Piece[] = []
  let exec = fdExec(args)
  while (exec) {
    const { at } = exec
    const semi = args.findIndex((b, j) => j > at && b.value === ';')
    const end = semi < 0 ? args.length : semi
    const attached = fdAttached(args[at])
    const words = args.slice(at + 1, end).map((a) => a.raw)
    const text = [...(attached === undefined ? [] : [attached]), ...words].join(' ')
    pieces.push({ text, base: undefined })
    exec = fdExec(args, end + 1)
  }
  return pieces
}
// The tmux commands that start a shell command or type into one, each with its alias and the flag letters that take
// a value; every other letter is a switch.
const TMUX_COMMANDS = [
  ['new-session', 'new', 'cefFnstxy'],
  ['new-window', 'neww', 'ceFnt'],
  ['split-window', 'splitw', 'BceFlmpRsStT'],
  ['run-shell', 'run', 'cdnt'],
  ['respawn-pane', 'respawnp', 'cet'],
  ['respawn-window', 'respawnw', 'cet'],
  ['send-keys', 'send', 'cNt'],
  ['if-shell', 'if', 't'],
  ['display-popup', 'popup', 'bcdehsStTwxy'],
  ['pipe-pane', 'pipep', 't'],
] as const
const tmuxCommand = (word: string | undefined) =>
  TMUX_COMMANDS.find(([name, alias]) => word === name || word === alias)
// Flags up to the first operand, as getopt reads them: a value letter takes the rest of its word or the next one.
const tmuxFlags = (words: Word[], values: string) => {
  let i = 0
  const flags = new Map<string, Word | undefined>()
  while ((words[i]?.value?.length ?? 0) > 1 && words[i]?.value?.startsWith('-')) {
    const v = words[i]?.value ?? ''
    i += 1
    if (v === '--') {
      break
    }
    for (let k = 1; k < v.length; k += 1) {
      const c = v.charAt(k)
      if (values.includes(c)) {
        const next = k === v.length - 1
        flags.set(c, next ? words[i] : undefined)
        i += Number(next)
        break
      }
      flags.set(c, undefined)
    }
  }
  return { flags, operands: words.slice(i) }
}
const tmuxText = (words: Word[]) => words.map((a) => a.value ?? a.raw).join(' ')
// One command of a tmux line, from its name on.
const tmuxRun = (words: Word[]): Piece[] => {
  const command = tmuxCommand(words[0]?.value)
  if (!command) {
    return []
  }
  const [name, , values] = command
  const { flags, operands } = tmuxFlags(words.slice(1), values)
  // run-shell and if-shell hold the client until the command ends, unless -b; the rest start detached.
  const background = !(name === 'run-shell' || name === 'if-shell') || flags.has('b')
  const piece = (text: string): Piece => ({ text, base: undefined, background })
  if (operands.length === 0) {
    return []
  }
  if (name === 'send-keys') {
    return [piece(tmuxText(operands))]
  }
  if (name === 'if-shell') {
    // A shell condition (a format with -F), then tmux command lines.
    const [condition, ...then] = operands
    const shell = flags.has('F') || !condition ? [] : [piece(tmuxText([condition]))]
    return [...shell, ...then.map((w) => piece(`tmux ${tmuxText([w])}`))]
  }
  // run-shell -C takes a tmux command line.
  if (name === 'run-shell' && flags.has('C')) {
    return [piece(`tmux ${tmuxText(operands)}`)]
  }
  // One operand is shell text; several are the argv tmux runs.
  return [piece(operands.length === 1 ? tmuxText(operands) : handedRaw(operands).text)]
}
// The `;` (or shell-escaped `\;`) closing a word as written.
const TMUX_END = /\\?;(?=["']?$)/u
// A tmux line: tmux's own options, then commands separated by `;` words.
const tmuxPieces = (args: Word[]): Piece[] => {
  const { flags, operands } = tmuxFlags(args, 'cfLST')
  const shell = flags.get('c')
  const pieces: Piece[] = shell ? [{ text: tmuxText([shell]), base: undefined }] : []
  let line: Word[] = []
  for (const word of [...operands, undefined]) {
    const value = word?.value
    // A word ending in `;` ends the command too, unless tmux reads that `;` as escaped.
    const ends = value === ';' || (value?.endsWith(';') === true && !value.endsWith('\\;'))
    if (word && !ends) {
      line.push(word)
      continue
    }
    if (word && value !== undefined && value !== ';') {
      const raw = word.raw.replace(TMUX_END, '')
      line.push({ ...word, value: value.slice(0, -1), text: word.text.slice(0, -1), raw })
    }
    // A computed first word may hide options, so the command name is looked for further on.
    const at = line[0]?.value === undefined ? line.findIndex((a) => tmuxCommand(a.value)) : 0
    pieces.push(...tmuxRun(line.slice(Math.max(at, 0))))
    line = []
  }
  return pieces
}
// `-c'git push'`: the script rides the flag.
const FISH_ATTACHED = /^-[ilnNP]*c(?<script>.*\s.*)$/su
// rg's words without the pattern each `-e` takes, which may be spelled like an option.
const withoutPatterns = (args: Word[]) => {
  const kept: Word[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as Word
    kept.push(a)
    i += a.value === '-e' || a.value === '--regexp' ? 1 : 0
  }
  return kept
}
const toolPieces = (call: Call, args: Word[]): Piece[] => {
  if (call.name === 'fish') {
    // fish takes `--command=CMD` and `-C CMD` / `--init-command=CMD`; a `-c` after a `-C` is no leading flag.
    const names = ['-C', '--init-command', '--init-cmd', '--command']
    const attached = args.flatMap((a) => {
      const text = FISH_ATTACHED.exec(a.value ?? '')?.groups?.script
      return text === undefined ? [] : [{ text, base: undefined }]
    })
    return [
      ...optionValue(args, new Set(shellFlags(args).dashC ? names : [...names, '-c'])),
      ...attached,
    ]
  }
  if (call.name === 'tmux') {
    return tmuxPieces(args)
  }
  if (call.name === 'su' || call.name === 'runuser') {
    return suScripts(args)
  }
  if (call.name === 'nix-shell') {
    return optionValue(args, new Set(['--run', '--command']))
  }
  if (call.name === 'rg') {
    return optionValue(withoutPatterns(args), new Set(['--pre', '--hostname-bin']))
  }
  if (call.name === 'bat' || call.name === 'batcat') {
    return optionValue(args, new Set(['--pager']))
  }
  if (call.name === 'fd' || call.name === 'fdfind') {
    return fdPieces(args)
  }
  if (call.name === 'mise') {
    return miseExecPieces(args)
  }
  if (call.name === 'hyperfine') {
    return hyperfinePieces(args)
  }
  return COMMAND_PIECES.get(call.name)?.(args) ?? call.tool?.pieces?.(args) ?? []
}
// `mise exec|x [TOOL@VER]... -c CMD` runs CMD through a shell (a `--` ends mise's own words).
const miseExecPieces = (args: Word[]): Piece[] => {
  const sub = args.findIndex((a) => a.value === 'exec' || a.value === 'x')
  const end = args.findIndex((a) => a.value === '--')
  return sub < 0 ? [] : optionValue(args.slice(sub + 1, end < 0 ? undefined : end), SHELL_FLAGS)
}
const PNPM_VALUE_FLAG = new Set(WRAPPERS.get('pnpm')?.values)
// `-c` alone or in a cluster (`-rc`), on either side of exec.
const PNPM_SHELL_MODE = /^(?:-[^-CF]*c[^-CF]*|--shell-mode)$/u
// `pnpm [opts] exec -c CMD...` runs the command words through a shell; `words` is the wrapper's own, `command` what follows.
const pnpmShellPieces = (words: Word[], command: Word[]): Piece[] => {
  const args = words.slice(1)
  let i = 0
  while (args[i]?.value?.startsWith('-')) {
    i += PNPM_VALUE_FLAG.has(args[i]?.value ?? '') ? 2 : 1
  }
  if (args[i]?.value !== 'exec' || !args.some((a) => PNPM_SHELL_MODE.test(a.value ?? ''))) {
    return []
  }
  const [only] = command
  return [
    command.length === 1 && only
      ? only.script
      : { text: command.map((w) => w.value ?? w.raw).join(' '), base: undefined },
  ]
}
// npx, bunx and `npm exec`/`npm x`: `-c` hands a text to a shell, and the package words after their own
// options are the command they run, which is walked too.
const packageRunnerPieces = (call: Call, args: Word[]): Piece[] => {
  const pieces = optionValue(args, new Set(['-c', '--call']))
  const viaCall = args.some((a) => a.value === '--call' || a.value?.startsWith('--call=') === true)
  if (viaCall || hasShellFlag(args, 0)) {
    return pieces
  }
  const verb = call.name === 'npm' ? npmVerbAt(args) : -1
  return [...pieces, handedRaw(runnerWords(args, verb + 1))]
}
// npm's options that take the next word, ahead of its verb; its `-p` is a switch.
const NPM_VALUE_FLAGS = new Set(
  '-w --workspace --prefix -C --cache --registry --userconfig --loglevel'.split(' '),
)
const npmVerbAt = (args: Word[]) => {
  let i = 0
  while (args[i]?.value?.startsWith('-') === true) {
    i += NPM_VALUE_FLAGS.has(args[i]?.value ?? '') ? 2 : 1
  }
  return i
}
const wrapperPieces = (w: Wrapper, command: Word[]): Piece[] => {
  if (w.name === 'watch' && !w.words.some((a) => a.value === '-x' || a.value === '--exec')) {
    // Without -x, watch hands its command words to `sh -c`.
    const [only] = command
    return [
      command.length === 1 && only
        ? only.script
        : { text: command.map((a) => a.value ?? a.raw).join(' '), base: undefined },
    ]
  }
  if (w.name === 'watchexec' || w.name === 'entr' || w.name === 'hatch') {
    return commandTextPieces(w, command)
  }
  return w.name === 'pnpm' ? pnpmShellPieces(w.words, command) : []
}
const NO_SHELL = /^(?:-[a-zA-Z]*n|--shell=none)$/u
const ENTR_SHELL = /^-[acdnprxz]*s[acdnprsxz]*$/u
const HATCH_ENV = /^[^:\s]+:(?<cmd>.+)$/su
// watchexec hands its words to a shell unless told not to, `entr -s` its first one, and `hatch run ENV:CMD` runs CMD.
const commandTextPieces = (w: Wrapper, command: Word[]): Piece[] => {
  const [first] = command
  if (!first) {
    return []
  }
  const own = w.words.map((a) => a.value ?? '')
  if (w.name === 'entr') {
    return own.some((v) => ENTR_SHELL.test(v)) ? [first.script] : []
  }
  if (w.name === 'hatch') {
    const cmd = HATCH_ENV.exec(first.value ?? '')?.groups?.cmd
    const rest = command.slice(1).map((a) => a.raw)
    return cmd === undefined ? [] : [{ text: [cmd, ...rest].join(' '), base: undefined }]
  }
  const direct = own.some((v, i) => NO_SHELL.test(v) || (v === '--shell' && own[i + 1] === 'none'))
  if (direct) {
    return []
  }
  const text = command.map((a) => a.value ?? a.raw).join(' ')
  return [command.length === 1 ? first.script : { text, base: undefined }]
}
// `pnpm dlx -c CMD...` runs the words after dlx's options through a shell.
const PNPM_DLX_VALUES = new Set(
  '--package --allow-build --reporter --minimum-release-age --minimum-release-age-exclude --cpu --os --libc'.split(
    ' ',
  ),
)
const pastPnpmFlags = (args: Word[], from: number) => {
  let i = from
  while (args[i]?.value?.startsWith('-')) {
    const v = args[i]?.value ?? ''
    i += PNPM_VALUE_FLAG.has(v) || PNPM_DLX_VALUES.has(v) ? 2 : 1
  }
  return i
}
const pnpmDlxPieces = (args: Word[]): Piece[] => {
  const verb = pastPnpmFlags(args, 0)
  const at = pastPnpmFlags(args, verb + 1)
  const shell = args.slice(0, at).some((a) => PNPM_SHELL_MODE.test(a.value ?? ''))
  if (args[verb]?.value !== 'dlx' || !shell) {
    return []
  }
  const text = args
    .slice(at)
    .map((a) => a.value ?? a.raw)
    .join(' ')
  return [{ text, base: undefined }]
}
// `sg [-] GROUP [-c] CMD` runs CMD with sh. ast-grep is also `sg`, and its first word is no group.
const sgPieces = (args: Word[]): Piece[] => {
  const words = args[0]?.value === '-' ? args.slice(1) : args
  const at = words[1]?.value === '-c' ? 2 : 1
  const command = words[at]
  return command && !words[0]?.value?.startsWith('-') && !command.value?.startsWith('-')
    ? [command.script]
    : []
}
// `capsh ... -- ARGS` runs bash with ARGS.
const capshPieces = (args: Word[]): Piece[] => {
  const at = args.findIndex((a) => a.value === '--')
  return at < 0 ? [] : [{ text: `bash ${handedRaw(args.slice(at + 1)).text}`, base: undefined }]
}
const CONCURRENTLY_VALUES = new Set(
  '-m --max-processes -n --names --name-separator -s --success --hide --show --shell --teardown --kill-signal --ks --kill-timeout -p --prefix -c --prefix-colors -l --prefix-length -t --timestamp-format --restart-tries --restart-after --default-input-target'.split(
    ' ',
  ),
)
// Each operand of concurrently is a command line; words after `--` are arguments to them.
const concurrentlyPieces = (args: Word[]) => {
  const pieces: Word['script'][] = []
  for (let i = 0; i < args.length && args[i]?.value !== '--'; i += 1) {
    const v = args[i]?.value
    if (v?.startsWith('-')) {
      i += Number(CONCURRENTLY_VALUES.has(v))
    } else {
      pieces.push((args[i] as Word).script)
    }
  }
  return pieces
}
// `-c` alone or ending a cluster (`-fc`) takes the next word as the script.
const CSH_C = /^-[bdefFilmnqstvVxX]*c$/u
const cshPieces = (args: Word[]): Piece[] => {
  const script = args[args.findIndex((a) => CSH_C.test(a.value ?? '')) + 1]
  return script && args.some((a) => CSH_C.test(a.value ?? '')) ? [script.script] : []
}
// pwsh's parameters are case-insensitive; -Command takes the rest of the line, -CommandWithArgs one word.
const PWSH_COMMAND = /^-(?:c|command)$/iu
const PWSH_WITH_ARGS = /^-(?:cwa|commandwithargs)$/iu
const pwshPieces = (args: Word[]): Piece[] => {
  const at = args.findIndex(
    (a) => PWSH_COMMAND.test(a.value ?? '') || PWSH_WITH_ARGS.test(a.value ?? ''),
  )
  const rest = at < 0 ? [] : args.slice(at + 1)
  const [first] = rest
  if (!first) {
    return []
  }
  if (rest.length === 1 || PWSH_WITH_ARGS.test(args[at]?.value ?? '')) {
    return [first.script]
  }
  return [{ text: rest.map((a) => a.value ?? a.raw).join(' '), base: undefined }]
}
// Words after `--` replace every -x (a cargo command) and -s (a shell line).
const cargoWatchPieces = (args: Word[]): Piece[] => {
  const dashes = args.findIndex((a) => a.value === '--')
  if (dashes >= 0) {
    return [handedRaw(args.slice(dashes + 1))]
  }
  const cargo = optionValue(args, new Set(['-x', '--exec']))
  return [
    ...cargo.map(({ text }) => ({ text: `cargo ${text}`, base: undefined })),
    ...optionValue(args, new Set(['-s', '--shell'])),
  ]
}
const COMMAND_PIECES = new Map<string, (args: Word[]) => Piece[]>([
  ['concurrently', concurrentlyPieces],
  ['csh', cshPieces],
  ['tcsh', cshPieces],
  ['pwsh', pwshPieces],
  ['cargo', (args) => (args[0]?.value === 'watch' ? cargoWatchPieces(args.slice(1)) : [])],
  ['cargo-watch', (args) => cargoWatchPieces(args[0]?.value === 'watch' ? args.slice(1) : args)],
  ['nu', (args) => optionValue(args, new Set(['-c', '--commands', '-e', '--execute']))],
  ['pnpm', pnpmDlxPieces],
  ['sg', sgPieces],
  ['capsh', capshPieces],
  ['doppler', (args) => optionValue(args, new Set(['--command']))],
  ['infisical', (args) => optionValue(args, new Set(['-c', '--command']))],
])
// `mapfile -Ccmd` and `-tCcmd`: the callback attached to a flag cluster, or a cluster ending in C
// (`-tC cmd`) with the callback in the next word.
const MAPFILE_CALLBACK = /^-[A-Za-z]*C(?<script>.*)$/u
const attachedCallback = (args: Word[]): Piece[] =>
  args.flatMap((a, i) => {
    const script = MAPFILE_CALLBACK.exec(a.value ?? '')?.groups?.script
    if (script === undefined) {
      return []
    }
    const next = args[i + 1]
    if (script !== '') {
      return [{ text: script, base: undefined }]
    }
    return next ? [next.script] : []
  })
// pnpm runs a word that is none of its own commands, and `bun run` any word, from PATH when no script has that
// name (`pnpm git push`); the script lookup reads the same call.
const PNPM_VERBS = new Set(
  'access init recursive multi m add edit install i install-test it update up upgrade outdated audit change version lane bugs issues list ls ll la licenses licences fund why view info show v sbom whoami deprecate undeprecate unpublish star unstar stars dist-tag dist-tags ping doctor search s se find rebuild rb pack publish stage remove uninstall rm un uni patch patch-commit patch-remove peers set-script ss test t tst run run-script tasks pipeline exec dlx create completion start stop restart find-hash runtime rt env shim bin clean purge ci clean-install ic install-clean root prefix config c get set pkg pack-app store cache catalog cat-file cat-index ignored-builds approve-builds permissions approve link ln import dedupe deploy prune fetch unlink dislink docs home repo self-update setup login adduser team owner owners logout with profile token help'.split(
    ' ',
  ),
)
const bunWordAt = (args: Word[], from: number) => {
  let i = from
  while (args[i]?.value?.startsWith('-') === true) {
    if (args[i]?.value === '--') {
      return i + 1
    }
    i += BUN_VALUE_FLAGS.has(args[i]?.value ?? '') ? 2 : 1
  }
  return i
}
const pathCommandPieces = (call: Call): Piece[] => {
  const spec = WRAPPERS.get('pnpm')
  if (call.name === 'pnpm' && spec) {
    const at = commandAt(call.argv, 0, { ...spec, sub: undefined })
    const verb = call.argv[at]?.value
    return at > 0 && verb !== undefined && !PNPM_VERBS.has(verb)
      ? [handedRaw(call.argv.slice(at))]
      : []
  }
  const run = call.name === 'bun' ? bunWordAt(call.argv, 1) : -1
  const verb = call.argv[run]?.value
  if (verb === 'x') {
    return [handedRaw(runnerWords(call.argv, run + 1))]
  }
  if (verb === 'exec') {
    // bun's own shell runs the words as a script.
    const words = call.argv.slice(bunWordAt(call.argv, run + 1))
    return [{ text: words.map((w) => w.value ?? w.raw).join(' '), base: undefined }]
  }
  if (run < 0 || verb !== 'run') {
    return []
  }
  const at = bunWordAt(call.argv, run + 1)
  // bun runs a JS or TS file itself, so its text is code, not a command on PATH.
  return at < call.argv.length && !BUN_FILE.test(call.argv[at]?.value ?? '')
    ? [handedRaw(call.argv.slice(at))]
    : []
}
const BUN_FILE = /\.[cm]?[jt]sx?$/u
export const runnerPieces = (call: Call): Piece[] => {
  const args = call.argv.slice(1)
  const values = args.map((a) => a.value)
  const pieces: Piece[] = []
  pieces.push(...call.wrappers.flatMap((w) => wrapperPieces(w, call.argv)))
  if (call.name === 'env') {
    pieces.push(...envSplitPieces(call, args))
  } else if (call.name === 'mapfile' || call.name === 'readarray') {
    // -C CALLBACK is evaluated as shell code every -c lines.
    pieces.push(...attachedCallback(args))
  } else if (call.name === 'find') {
    args.forEach((a, i) => {
      if (RUN_FLAG.has(a.value ?? '')) {
        const end = args.findIndex(
          (b, j) => j > i && (b.value === ';' || (b.value === '+' && args[j - 1]?.value === '{}')),
        )
        const piece = handedRaw(args.slice(i + 1, end < 0 ? undefined : end))
        // -execdir and -okdir run in the matched file's directory, which only the run knows.
        const moved = a.value?.endsWith('dir')
        pieces.push(moved ? { ...piece, dir: { ...a, value: undefined } } : piece)
      }
    })
  } else if (call.name === 'trap') {
    const [handler, ...signals] = values[0] === '--' ? args.slice(1) : args
    if (handler && handler.value !== '-' && signals.length > 0) {
      pieces.push(handler.script)
    }
  } else if (call.name === 'jobs' && values[0] === '-x') {
    pieces.push(handedRaw(args.slice(1)))
  } else if (call.name === 'compgen') {
    // -C runs a command with words of bash's own after it; -W's words are expanded, which `evaluatedNames` reads.
    pieces.push(
      ...optionValue(args, new Set(['-C'])).map((p) => ({ ...p, text: `${p.text} ${DYN}` })),
    )
  } else if (call.name === 'flock') {
    pieces.push(...optionValue(args, new Set(['-c', '--command'])))
  } else if (call.name === 'script') {
    pieces.push(...scriptPieces(args))
  } else if (call.name === 'parallel') {
    pieces.push(...parallelPieces(args))
  } else if (
    call.name === 'npx' ||
    call.name === 'bunx' ||
    (call.name === 'npm' && NPM_EXEC.has(values[npmVerbAt(args)] ?? ''))
  ) {
    pieces.push(...packageRunnerPieces(call, args))
  } else if (call.name === 'ssh') {
    pieces.push(...sshPieces(args))
  } else if (call.name === 'git') {
    pieces.push(...gitPieces(call))
  }
  pieces.push(...toolPieces(call, args), ...pathCommandPieces(call))
  return pieces.filter((p) => p.text.trim() !== '')
}
// `env -C dir cmd` and `env --chdir=dir cmd` run cmd in dir.
const CHDIR_CLUSTER = /^-[iv0]*C(?<dir>.*)$/su
const CHDIR_ATTACHED = /^(?<name>--[a-zA-Z][a-z-]*)=(?<dir>.*)$/su
const isChdir = (v: string) => longOptName(v, ENV_LONGS) === '--chdir'
export const wrapperCwd = (wrappers: Wrapper[], cwd: string | undefined) => {
  let at = cwd
  for (const { name, words } of wrappers) {
    if (name !== 'env') {
      continue
    }
    // One env changes directory once, to its last -C.
    const base = at
    for (const [i, w] of words.entries()) {
      const v = w.value ?? ''
      const short = CHDIR_CLUSTER.exec(v)?.groups?.dir
      const spaced = short === '' || (!v.includes('=') && isChdir(v))
      const attached = CHDIR_ATTACHED.exec(v)?.groups
      const attachedChdir = attached?.name !== undefined && isChdir(attached.name)
      const dir = spaced ? words[i + 1]?.value : (short ?? attached?.dir)
      if (i > 0 && (spaced || short !== undefined || attachedChdir)) {
        at = dir === undefined || dir === '-' ? undefined : joinPath(base, dir)
      }
    }
  }
  return at
}
