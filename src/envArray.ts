// `env -i "${a[@]}" X=1 prog …`: GNU env reads every leading argument holding '=' as an assignment, so an
// array whose every element is written with a literal '=' is assignments, never the program.

import { commandsOf } from './shell.ts'
import {
  type Call,
  type CallList,
  DYN,
  type Script,
  type WalkOptions,
  type Word,
} from './shellNodes.ts'

const ARRAY_WORD = /^"\$\{(?<name>[A-Za-z_]\w*)\[@\]\}"$/u
const SPLITTING = /^(?:-[A-Za-z]*S|--split-string)/u
// One array element, written out: a double-quoted word with no substitution, a single-quoted one, or a plain
// word with no expansion. The '=' must sit outside any `$name` or `${...}`.
const ELEMENT = /"(?:[^"\\$`]|\\.|\$\{[^}]*\}|\$\w+)*"|'[^']*'|[^\s"'$`\\()]+/gu
const EXPANSION = /\$\{[^}]*\}|\$\w+/gu
const holdsEquals = (element: string) => element.replace(EXPANSION, '').includes('=')
// The elements every written assignment to `name` adds, summed, or undefined when one is anything but
// `name=(...)` or `name+=(...)` of written-out elements that each hold a literal '='. Read from the text
// the calls came from, since a sourced file's calls carry no offsets; the count of written assignments must
// equal the count the parser saw, so none hides in text this scan does not read.
const added = (name: string, seen: number, texts: readonly string[]) => {
  const write = new RegExp(`(?<![\\w$\\]])${name}\\+?=(\\([^()]*\\))?`, 'gu')
  let total = 0
  let found = 0
  for (const text of texts) {
    for (const m of text.matchAll(write)) {
      found += 1
      const inner = m[1]?.slice(1, -1)
      if (inner === undefined || inner.includes('\n') || inner.replace(ELEMENT, '').trim() !== '') {
        return
      }
      const elements = inner.trim().match(ELEMENT) ?? []
      if (!elements.every(holdsEquals)) {
        return
      }
      total += elements.length
    }
  }
  return found === seen ? total : undefined
}
const BARE_NAME = /^\w+$/u
const touches = (c: Call, name: string) => {
  const own = new RegExp(`^${name}(?:\\+?=|$|\\[)`, 'u')
  return c.argv.slice(1).some((a) => own.test(a.text))
}
// Whether every write to the array adds words with a literal '=', and at least one adds a word.
const assignmentsOnly = (name: string, all: readonly Call[], texts: readonly string[]) => {
  let seen = 0
  const loops = new RegExp(`\\b(?:for|select)\\s+${name}\\b`, 'u')
  if (texts.some((t) => loops.test(t))) {
    return false
  }
  for (const k of all) {
    if ([...k.assigns.keys()].some((key) => key.startsWith(`${name}[`))) {
      return false
    }
    if (k.assigns.has(name)) {
      if (k.argv.length > 0) {
        return false
      }
      seen += 1
    } else if (k.name !== '' && touches(k, name)) {
      // `declare -a a` only declares it.
      const declares =
        ['local', 'declare', 'typeset'].includes(k.name) &&
        k.argv.slice(1).every((a) => !a.text.startsWith(name) || BARE_NAME.test(a.text))
      if (!declares) {
        return false
      }
    }
  }
  return (added(name, seen, texts) ?? 0) > 0
}
const rewritten = (
  c: Call,
  all: readonly Call[],
  text: string,
  files?: ReadonlyMap<string, string>,
) => {
  const first = c.argv[0]
  const name = ARRAY_WORD.exec(first?.raw ?? '')?.groups?.name
  const env = c.wrappers.at(-1)
  if (c.name !== '' || name === undefined || env?.name !== 'env') {
    return c
  }
  if (env.words.slice(1).some((w) => SPLITTING.test(w.text) || w.text.includes(DYN))) {
    return c
  }
  if (!assignmentsOnly(name, all, [text, ...(files?.values() ?? [])])) {
    return c
  }
  const at = c.argv.findIndex((w: Word, i) => i > 0 && !holdsEquals(w.raw))
  const program = c.argv[at]
  if (program?.value === undefined) {
    return c
  }
  return { ...c, name: program.value, argv: c.argv.slice(at) }
}
/** `commandsOf`, with each `env "${a[@]}" … prog` that env reads as assignments named by its program. */
export const walkCalls = (script: Script, options: WalkOptions = {}) => {
  const calls = commandsOf(script, options)
  const list = calls.map((c) => rewritten(c, calls, script.text, script.files)) as CallList
  list.repeats = calls.repeats
  return list
}
