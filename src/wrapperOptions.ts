// Where a wrapper's own words end and its command starts: its options, the values they take, and any leading
// words (timeout's duration).
import { longOptName } from './longOpt.ts'
import { unquotedPart, type Word } from './shellNodes.ts'
import { SU_LONGS } from './wrapperLongs.ts'
import { ENV_LONGS, hasShellFlag, isShellFlag, type WrapperSpec } from './wrappers.ts'

const ENV_SPLIT_WORD = /^-[iv0]*S/u
// The word among env's own options that gives it a split string (`-S`, `-iS'text'`, `--split-string=text`), or -1.
export const envSplitAt = (words: Word[]) =>
  words.findIndex((w) => {
    const v = w.value ?? ''
    const eq = v.indexOf('=')
    return (
      ENV_SPLIT_WORD.test(v) ||
      (v.startsWith('--') &&
        longOptName(eq > 0 ? v.slice(0, eq) : v, ENV_LONGS) === '--split-string')
    )
  })
export const ASSIGN_WORD = /^(?<name>[A-Za-z_]\w*)=(?<value>.*)$/su
const SHORT_CLUSTER = /^-[A-Za-z0-9]+$/u
const SHORT_VALUE = /^-[A-Za-z]$/u
// Words a short-flag cluster takes after it: an `optional` letter ends it with no word (`xargs -eI`), a `bundles`
// letter ends it (`-dmS name` for getopt wrappers; screen's `-pR` hands the rest of the word to `p`) and takes the
// next word only when it is last, and an `each` letter takes one word wherever it sits. screen names its session
// once: a session letter (`screen -dR job`) takes the next word that is not a flag as soon as it is read, and an
// `S` takes its word, only while no session is named.
const clusterExtra = (
  cluster: string,
  ahead: (string | undefined)[],
  spec: Pick<WrapperSpec, 'bundles' | 'each' | 'session' | 'optional'>,
  named: boolean,
) => {
  let words = 0
  let session = named
  for (const [k, c] of [...cluster].entries()) {
    if (k === 0) {
      continue
    }
    if (spec.optional?.includes(c)) {
      return { words, named: session }
    }
    if (spec.bundles?.includes(c)) {
      return { words: words + (k === cluster.length - 1 ? 1 : 0), named: session }
    }
    const naming =
      spec.session !== undefined &&
      !session &&
      (c === 'S' || (spec.session.includes(c) && ahead[words]?.startsWith('-') === false))
    if (naming) {
      words += 1
      session = true
    } else if (c !== 'S' || spec.session === undefined) {
      words += Number(spec.each?.includes(c) === true)
    }
  }
  return { words, named: session }
}
const assignOf = (
  word: Word | undefined,
  env: Map<string, string> | undefined,
  spec: Pick<WrapperSpec, 'assigns'>,
) => (env || spec.assigns ? ASSIGN_WORD.exec(word?.text ?? '')?.groups : undefined)
// sudo and env read `NAME=value` words after a `--` too.
const afterDashes = (
  words: Word[],
  from: number,
  spec: Pick<WrapperSpec, 'assigns'>,
  env: Map<string, string> | undefined,
) => {
  let j = from
  for (let a = assignOf(words[j], env, spec); a; a = assignOf(words[j], env, spec)) {
    env?.set(a.name ?? '', a.value ?? '')
    j += 1
  }
  return j
}
const endsOptions = (v: string | undefined, spec: Pick<WrapperSpec, 'loneDash'>) =>
  v === undefined || !v.startsWith('-') || (v === '-' && !spec.loneDash)
const skipOptions = (
  words: Word[],
  from: number,
  spec: Pick<
    WrapperSpec,
    | 'values'
    | 'pairs'
    | 'triples'
    | 'longs'
    | 'bundles'
    | 'each'
    | 'session'
    | 'optional'
    | 'assigns'
    | 'loneDash'
  >,
  env?: Map<string, string>,
) => {
  const { values, pairs = [], triples = [] } = spec
  let j = from
  let sessionNamed = false
  while (j < words.length) {
    const word_ = words[j]
    const assign = assignOf(word_, env, spec)
    const v = word_?.value
    if (assign) {
      env?.set(assign.name ?? '', assign.value ?? '')
    } else if (v === '--') {
      return afterDashes(words, j + 1, spec, env)
    } else if (endsOptions(v, spec)) {
      return j
    }
    const named = (!v?.includes('=') && longOptName(v ?? '', spec.longs ?? [])) || (v ?? '')
    let extra = Number(values.includes(named))
    if (pairs.includes(named)) {
      extra = 2
    } else if (triples.includes(named)) {
      extra = 3
    }
    if (extra === 0 && v !== undefined && SHORT_CLUSTER.test(v)) {
      const cluster = clusterExtra(
        v,
        words.slice(j + 1, j + 5).map((w) => w.value),
        spec,
        sessionNamed,
      )
      extra = cluster.words
      sessionNamed = cluster.named
    }
    j += 1 + extra
  }
  return j
}
// A short cluster whose letters up to `c` take no value: the command is the rest of the word, or the next one.
const SU_CLUSTER = /^-[^-cgGswu]*c(?<cmd>.*)$/su
const SU_RUNS = new Set(['--command', '--session-command'])
// The scripts su and runuser hand a shell.
export const suScripts = (args: Word[]): Word['script'][] =>
  args.flatMap((a, i) => {
    const v = a.value ?? ''
    const eq = v.startsWith('--') ? v.indexOf('=') : -1
    const long = longOptName(eq > 0 ? v.slice(0, eq) : v, SU_LONGS)
    const attached = long === undefined ? SU_CLUSTER.exec(v)?.groups?.cmd : undefined
    if (long === undefined ? attached === undefined : !SU_RUNS.has(long)) {
      return []
    }
    const text = eq > 0 ? v.slice(eq + 1) : attached
    if (text) {
      return [{ text, base: undefined }]
    }
    const next = args[i + 1]
    return next ? [next.script] : []
  })
const SU_USER = /^(?:-[a-zA-Z]*u|--user(?:=|$))/u
const suShell = (args: Word[]) => {
  const end = args.findIndex((a) => a.value === '--')
  const own = args.slice(0, end < 0 ? undefined : end)
  // With no -u, runuser reads its words as su does: a user, never a command.
  return suScripts(own).length > 0 || !own.some((a) => SU_USER.test(a.value ?? ''))
}
// hyperfine runs each command string, and the ones its setup, prepare, conclude, cleanup and reference options
// name, through a shell.
const HYPERFINE_RUNS = new Set(
  '-s --setup -p --prepare -C --conclude -c --cleanup --reference'.split(' '),
)
// The words each other option takes.
const HYPERFINE_VALUES = new Map([
  ...[...HYPERFINE_RUNS].map((v): [string, number] => [v, 1]),
  ...'--reference-name -w --warmup -m --min-runs -M --max-runs -r --runs -D --parameter-step-size -S --shell --style --sort -u --time-unit --output --input -n --command-name --export-asciidoc --export-csv --export-json --export-markdown --export-orgmode'
    .split(' ')
    .map((v): [string, number] => [v, 1]),
  ...['-L', '--parameter-list'].map((v): [string, number] => [v, 2]),
  ...['-P', '--parameter-scan'].map((v): [string, number] => [v, 3]),
])
const HYPERFINE_SHORT = /^-[iN]*(?<flag>[spCcwmMrDSunLP])=?(?<value>.*)$/su
// A short option may sit after switches (`-iw 3`) and carry its value (`-p'CMD'`): the script it names, and the
// words it takes past itself.
const hyperfineShort = (v: string, next: Word | undefined) => {
  const short = HYPERFINE_SHORT.exec(v)?.groups
  if (!short) {
    return
  }
  const flag = `-${short.flag}`
  const attached = short.value
  const script = attached ? { text: attached, base: undefined } : next?.script
  return {
    script: HYPERFINE_RUNS.has(flag) ? script : undefined,
    takes: (HYPERFINE_VALUES.get(flag) ?? 0) - Number(Boolean(attached)),
  }
}
export const hyperfinePieces = (args: Word[]) => {
  const pieces: Word['script'][] = []
  for (let i = 0; i < args.length; i++) {
    const v = args[i]?.value ?? ''
    const short = hyperfineShort(v, args[i + 1])
    if (short) {
      pieces.push(...(short.script ? [short.script] : []))
      i += short.takes
      continue
    }
    const eq = v.startsWith('--') ? v.indexOf('=') : -1
    const name = eq > 0 ? v.slice(0, eq) : v
    const next = args[i + 1]
    if (v === '--') {
      pieces.push(...args.slice(i + 1).map((a) => a.script))
      break
    }
    if (eq > 0 && HYPERFINE_RUNS.has(name)) {
      pieces.push({ text: v.slice(eq + 1), base: undefined })
    } else if (eq < 0 && HYPERFINE_RUNS.has(name) && next) {
      pieces.push(next.script)
    } else if (!v.startsWith('-')) {
      pieces.push((args[i] as Word).script)
    }
    i += eq > 0 ? 0 : (HYPERFINE_VALUES.get(name) ?? 0)
  }
  return pieces
}
// The command a wrapper chain (sudo, env, timeout, xargs, ...) finally runs, and the wrappers.
// A tool word: `node@20`, `npm:prettier@latest`.
const TOOL_WORD = /^[^-\s][^\s@]*@\S+$/u
const NUMBER_WORD = /^\d+$/u
// The words between the options and the command: the lead, unless it must be a number and the word is not one.
const leadWords = (spec: Pick<WrapperSpec, 'lead' | 'leadNumeric'>, word: string | undefined) =>
  spec.leadNumeric && !NUMBER_WORD.test(word ?? '') ? 0 : (spec.lead ?? 0)
// Past the subcommand that runs the command (`uv run`, `perf stat`), with the options it reads from there on;
// undefined when the words name another subcommand.
const subcommand = (words: Word[], start: number, spec: WrapperSpec) => {
  if (spec.sub === undefined && spec.subs === undefined) {
    return { from: start, own: spec }
  }
  let sub = skipOptions(words, start, spec)
  if (spec.workspace && words[sub]?.value === 'workspace') {
    sub = skipOptions(words, sub + 2, spec)
  }
  for (const word of spec.via ?? []) {
    if (words[sub]?.value === word) {
      sub = skipOptions(words, sub + 1, spec)
    }
  }
  const named = words[sub]?.value
  const values = spec.subs?.[named ?? '']
  if (values !== undefined) {
    const bundles = values.filter((v) => SHORT_VALUE.test(v)).map((v) => v[1])
    const longs = [...values.filter((v) => v.startsWith('--')), ...(spec.longs ?? [])]
    const own = { ...spec, values: [...spec.values, ...values], bundles: bundles.join(''), longs }
    return { from: sub + 1, own }
  }
  return named !== spec.sub && (spec.alias === undefined || named !== spec.alias)
    ? undefined
    : { from: sub + 1, own: spec }
}
// Where a wrapper's own words end and its command starts, or -1 when it runs none.
// An unquoted word that may expand to nothing moves every word after it.
const MAY_VANISH = /`|\$(?![$#?]|\(\()/u
const vanishing = (w: Word) =>
  w.value === undefined &&
  !w.text.startsWith('-') &&
  !ASSIGN_WORD.test(w.text) &&
  MAY_VANISH.test(unquotedPart(w.raw))
// Where the command starts; an option value or duration that may vanish leaves no program to name, so that word
// is given as the command. With nothing after it, or a flag, no other word can become the command: a flag taken
// as such a value is one the program refuses.
export const commandAt = (
  words: Word[],
  at: number,
  spec: WrapperSpec,
  env?: Map<string, string>,
) => {
  const end = commandAfter(words, at, spec, env)
  const lost = words.findIndex(
    (w, k) => k > at && k < end && vanishing(w) && words[k + 1]?.text.startsWith('-') === false,
  )
  return lost < 0 ? end : lost
}
const commandAfter = (words: Word[], at: number, spec: WrapperSpec, env?: Map<string, string>) => {
  const start = at + 1 + Number(spec.arch?.test(words[at + 1]?.value ?? '') === true)
  // A wrapper whose -c hands its text to a shell runs no command of its own.
  if (spec.shell && (hasShellFlag(words, start) || (spec.su && suShell(words.slice(start))))) {
    return -1
  }
  if (spec.after !== undefined) {
    const marks = spec.after
    const mark = words.findIndex((w, k) => k >= start && marks.includes(w.value ?? ''))
    return mark < 0 ? -1 : mark + 1
  }
  const under = subcommand(words, start, spec)
  if (under === undefined) {
    return -1
  }
  const { from, own } = under
  let end = skipOptions(words, from, own, env)
  const first = end
  if (words.slice(from, first).some((w) => own.idle?.test(w.value ?? ''))) {
    return -1
  }
  while (spec.tools && TOOL_WORD.test(words[end]?.value ?? '')) {
    end += 1
  }
  if (words[end]?.value === '--' && end > first) {
    return end + 1
  }
  // With no tool word named, a `--` further on may follow a bare tool name (`mise exec node -- cmd`).
  const dashes =
    spec.dashes && end === first ? words.findIndex((w, k) => k >= from && w.value === '--') : -1
  const named = words
    .slice(start, first)
    .some(
      (x) =>
        spec.leadUnless?.includes(longOptName(x.value ?? '', spec.longs ?? []) ?? x.value ?? '') ??
        false,
    )
  const lead = named ? 0 : leadWords(spec, words[end]?.value)
  let cmd = dashes >= 0 ? dashes + 1 : end + lead
  // chrt reads a `--` after its priority as the end of its own words.
  if (spec.leadNumeric && lead > 0 && words[cmd]?.value === '--') {
    cmd += 1
  }
  cmd = pastTrailing(words, cmd, own, env)
  return spec.shellAfter && isShellFlag(words[cmd]?.value ?? '') ? -1 : cmd
}
// Past a `skip` word and its options, or the options that may follow the lead (`again`).
const pastTrailing = (
  words: Word[],
  cmd: number,
  spec: WrapperSpec,
  env: Map<string, string> | undefined,
) => {
  if (spec.skip !== undefined && words[cmd]?.value === spec.skip) {
    return skipOptions(words, cmd + 1, spec, env)
  }
  return spec.again ? skipOptions(words, cmd, spec, env) : cmd
}
