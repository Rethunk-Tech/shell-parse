// What an unquoted variable becomes at the shell's word splitting.

import type { Word } from './shellNodes.ts'
import { DYN } from './shellNodes.ts'

// Default IFS: a character it names makes an unquoted variable several words, so an IFS passed as the
// default splits as the default does.
const DEFAULT_IFS = ' \t\n'
const WHITESPACE = /[ \t\n]+/u
export const splits = (text: string, ifs: string | undefined) =>
  [...text].some((ch) => (ifs ?? DEFAULT_IFS).includes(ch))
// The words a variable of known value splits into at the default IFS; none are known for any other IFS.
export const knownFields = (text: string, ifs: string | undefined) =>
  ifs === undefined && !text.includes(DYN)
    ? text
        .split(WHITESPACE)
        .filter(Boolean)
        .map((f) => (globs(f) ? DYN : f))
    : undefined
// An unquoted expansion holding a pattern names whatever files match at run time. `[` alone is the test program.
const PATTERN = /[*?]|\[.*\]/u
export const globs = (text: string) => PATTERN.test(text)
// `$@` and `$*` in a function: the call site's words, one field each (`"$*"` joins them into one). Quoted, a word
// only the run knows stays one field of unknown value; unquoted, it or a word that would split again leaves the
// value to the run.
export const positionalAll = (
  given: string[],
  star: boolean,
  quoted: boolean,
  ifs: string | undefined,
) => {
  if (!quoted && given.some((g) => g.includes(DYN) || splits(g, ifs) || globs(g))) {
    return
  }
  const joins = star && quoted
  // "$*" joins with IFS's first character; only a space is read.
  if (joins && ifs !== undefined && !ifs.startsWith(' ')) {
    return
  }
  const kept = quoted ? given : given.filter(Boolean)
  const fields = joins ? [given.join(' ')] : kept
  return { text: given.join(' '), expands: true, subst: false, splits: fields.length !== 1, fields }
}
// A variable of known value that splits (`P='git status'; $P`) is the words it holds: the walk reads them as
// written. A value only the run knows stays one word that splits.
export const fieldsOf = (wd: Word): Word[] => {
  const { fields } = wd
  if (wd.empty === true) {
    return []
  }
  return fields === undefined
    ? [wd]
    : fields.map((f) => ({
        ...wd,
        text: f,
        value: f.includes(DYN) ? undefined : f,
        splits: false,
        fields: undefined,
        script: { text: f.includes(DYN) ? wd.raw : f, base: undefined },
      }))
}

const MAX_BRACE = 256
const BRACE_RANGE = /^(-?\d+)\.\.(-?\d+)$/u
// The first brace group of a text: where it opens and closes, and the comma-separated parts of its body at its own level.
const braceGroup = (text: string) => {
  const open = text.indexOf('{')
  let depth = 0
  const parts: string[] = []
  let from = open + 1
  for (let i = open; open >= 0 && i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth -= 1
    }
    if (ch === ',' && depth === 1) {
      parts.push(text.slice(from, i))
      from = i + 1
    }
    if (depth === 0 && ch === '}') {
      parts.push(text.slice(from, i))
      return { open, close: i, parts }
    }
  }
  return
}
const ZERO_PADDED = /^-?0\d/u
// The numbers of `{from..to}`, counted before any is built; a leading zero pads every one to the wider end.
const rangeOf = (first: string, last: string) => {
  const [from, to] = [Number(first), Number(last)]
  const count = Math.abs(to - from) + 1
  if (!(count <= MAX_BRACE)) {
    return
  }
  const width =
    ZERO_PADDED.test(first) || ZERO_PADDED.test(last) ? Math.max(first.length, last.length) : 0
  return Array.from({ length: count }, (_, i) => {
    const n = from + (to >= from ? i : -i)
    const sign = n < 0 ? '-' : ''
    return sign + String(Math.abs(n)).padStart(width - sign.length, '0')
  })
}
// The text's words, itself alone when it has no brace list; undefined past MAX_BRACE, found before the rest is built.
// One brace list is expanded per level, so a word of more lists than MAX_BRACE stops before it overflows the stack.
const expanded = (text: string, depth = 0): string[] | undefined => {
  if (depth > MAX_BRACE) {
    return
  }
  const group = braceGroup(text)
  if (!group) {
    return [text]
  }
  const range = group.parts.length === 1 ? BRACE_RANGE.exec(group.parts[0] ?? '') : null
  if (!range && group.parts.length < 2) {
    return [text]
  }
  const options = range ? rangeOf(range[1] ?? '', range[2] ?? '') : group.parts
  if (!options) {
    return
  }
  const [head, tail] = [text.slice(0, group.open), text.slice(group.close + 1)]
  const out: string[] = []
  for (const o of options) {
    const words = expanded(`${head}${o}${tail}`, depth + 1)
    if (!words || out.length + words.length > MAX_BRACE) {
      return
    }
    out.push(...words)
  }
  return out
}
// A word's brace expansion as bash writes it out (`a{b,c}d` is `abd acd`, `x{1..3}` is `x1 x2 x3`); undefined
// for a word with no brace list, an unclosed one, or one that expands past MAX_BRACE.
export const braceExpand = (text: string): string[] | undefined => {
  const out = expanded(text)
  return out?.length === 1 && out[0] === text ? undefined : out
}
