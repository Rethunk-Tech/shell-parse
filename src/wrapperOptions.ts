// Where a wrapper's own words end and its command starts: its options, the values they take, and any leading
// words (timeout's duration). No engine imports.
import { longOptName } from './longOpt.ts'
import type { Word } from './shellNodes.ts'
import { hasShellFlag, type WrapperSpec } from './wrappers.ts'

export const ASSIGN_WORD = /^(?<name>[A-Za-z_]\w*)=(?<value>.*)$/su
const SHORT_CLUSTER = /^-[A-Za-z0-9]+$/u
// Whether a short cluster takes the next word: its first value letter ends it (`-dmS name`); mid-cluster the
// rest of the word is the value (`-Sname`).
const clusterValue = (cluster: string, letters: string) => {
  const at = [...cluster].findIndex((c, k) => k > 0 && letters.includes(c))
  return at === cluster.length - 1 ? 1 : 0
}
// Words a short-flag cluster takes: a value letter ends it, or a session letter
// (`screen -dR job`) takes the next word that is not a flag. A cluster ending in a value letter other than `S`
// that also holds a session letter takes both (`screen -Rt title name cmd`).
const clusterExtra = (
  cluster: string,
  next: string | undefined,
  after: string | undefined,
  spec: Pick<WrapperSpec, 'bundles' | 'session'>,
) => {
  const valued = spec.bundles !== undefined && clusterValue(cluster, spec.bundles)
  const takesSession = [...cluster.slice(1)].some((c) => spec.session?.includes(c))
  if (valued) {
    return takesSession && !cluster.endsWith('S') && after?.startsWith('-') === false ? 2 : 1
  }
  return takesSession && next?.startsWith('-') === false ? 1 : 0
}
const skipOptions = (
  words: Word[],
  from: number,
  spec: Pick<WrapperSpec, 'values' | 'pairs' | 'triples' | 'longs' | 'bundles' | 'session'>,
  env?: Map<string, string>,
) => {
  const { values, pairs = [], triples = [] } = spec
  let j = from
  while (j < words.length) {
    const word_ = words[j]
    const assign = env && ASSIGN_WORD.exec(word_?.text ?? '')?.groups
    const v = word_?.value
    if (assign) {
      env.set(assign.name ?? '', assign.value ?? '')
    } else if (v === '--') {
      return j + 1
    } else if (v === undefined || !v.startsWith('-') || v === '-') {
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
      extra = clusterExtra(v, words[j + 1]?.value, words[j + 2]?.value, spec)
    }
    j += 1 + extra
  }
  return j
}
// The command a wrapper chain (sudo, env, timeout, xargs, ...) finally runs, and the wrappers.
// A tool word: `node@20`, `npm:prettier@latest`.
const TOOL_WORD = /^[^-\s][^\s@]*@\S+$/u
const SHELL_FLAG_WORD = /^(?:-c|--command(?:=.*)?)$/u
// Where a wrapper's own words end and its command starts, or -1 when it runs none.
export const commandAt = (
  words: Word[],
  at: number,
  spec: WrapperSpec,
  env?: Map<string, string>,
) => {
  const start = at + 1
  // A wrapper whose -c hands its text to a shell runs no command of its own.
  if (spec.shell && hasShellFlag(words, start)) {
    return -1
  }
  let from = start
  if (spec.sub !== undefined) {
    let sub = skipOptions(words, start, spec)
    if (spec.workspace && words[sub]?.value === 'workspace') {
      sub = skipOptions(words, sub + 2, spec)
    }
    const named = words[sub]?.value
    if (named !== spec.sub && (spec.alias === undefined || named !== spec.alias)) {
      return -1
    }
    from = sub + 1
  }
  let end = skipOptions(words, from, spec, env)
  const first = end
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
    .slice(from, first)
    .some(
      (x) =>
        spec.leadUnless?.includes(longOptName(x.value ?? '', spec.longs ?? []) ?? x.value ?? '') ??
        false,
    )
  const cmd = dashes >= 0 ? dashes + 1 : end + (named ? 0 : (spec.lead ?? 0))
  return spec.shellAfter && SHELL_FLAG_WORD.test(words[cmd]?.value ?? '') ? -1 : cmd
}
