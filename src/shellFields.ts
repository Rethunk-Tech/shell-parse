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
// Where bash closes the brace list opening at `open`: the first `}` of its level after a comma or `..` of that
// level, an earlier one being text; -1 for none.
const closeOf = (text: string, open: number) => {
  let depth = 0
  let listed = false
  for (let i = open + 1; i < text.length; i += 1) {
    const ch = text[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      if (depth === 0 && listed) {
        return i
      }
      depth = Math.max(0, depth - 1)
    } else if (depth === 0 && (ch === ',' || text.startsWith('..', i))) {
      listed = true
    }
  }
  return -1
}
// The first brace list of a text; a `{}` the text starts with is none.
const braceGroup = (text: string) => {
  for (let open = text.indexOf('{'); open >= 0; open = text.indexOf('{', open + 1)) {
    if (open === 0 && text[1] === '}') {
      continue
    }
    const close = closeOf(text, open)
    if (close >= 0) {
      return { open, close }
    }
  }
  return
}
// A list's body, split at the commas of its own level.
const partsOf = (body: string) => {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (ch === '{') {
      depth += 1
    } else if (ch === '}') {
      depth = Math.max(0, depth - 1)
    } else if (ch === ',' && depth === 0) {
      parts.push(body.slice(from, i))
      from = i + 1
    }
  }
  return [...parts, body.slice(from)]
}
// Text the shell takes as it stands: an escape or a quoted part.
const OPAQUE = /\\.|\$'(?:\\.|[^'\\])*'|'[^']*'|"(?:\\.|[^"\\])*"/gsu
const PARAM = /\$\{[^{}]*\}/gu
const CONTINUED = /\\\n/gu
const OPEN_BRACE = /\{/gu
const NOT_PLAIN = /['"\\$`]/u
// Sequences bash writes out that are not read here: letters, or a step.
const OTHER_SEQUENCE = /^(?:[a-z]\.\.[a-z]|-?\d+\.\.-?\d+)(?:\.\.[+-]?\d+)?$/iu
// A substitution or an expansion left open here holds braces this does not read.
const UNREADABLE = /\$[({]|[<>]\(|`/u
// Whether the shell may brace-expand a word, given as the source writes it: false only where it surely does not.
export const mayBraceExpand = (source: string): boolean => {
  if (!source.includes('{')) {
    return false
  }
  let text = source.replace(CONTINUED, '').replace(OPAQUE, '_')
  for (let next = text.replace(PARAM, '_'); next !== text; next = text.replace(PARAM, '_')) {
    text = next
  }
  if (UNREADABLE.test(text)) {
    return true
  }
  const opens = [...text.matchAll(OPEN_BRACE)]
  // Each open brace is scanned from, so a word of very many is not read.
  return opens.length > MAX_BRACE || opens.some((m) => closeOf(text, m.index) >= 0)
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
// The text's words, itself alone when it has no brace list; undefined past MAX_BRACE, found before the rest is
// built, and for a sequence other than of whole numbers.
const expanded = (text: string, depth = 0): string[] | undefined => {
  if (depth > MAX_BRACE) {
    return
  }
  const group = braceGroup(text)
  if (!group) {
    return [text]
  }
  const body = text.slice(group.open + 1, group.close)
  let head = text.slice(0, group.open)
  let options: string[] | undefined = ['']
  if (body.includes(',')) {
    const parts = partsOf(body)
    options = []
    for (const part of parts) {
      const words = expanded(part, depth + 1)
      if (!words || options.length + words.length > MAX_BRACE) {
        return
      }
      options.push(...words)
    }
  } else {
    const range = BRACE_RANGE.exec(body)
    if (range) {
      options = rangeOf(range[1] ?? '', range[2] ?? '')
    } else if (OTHER_SEQUENCE.test(body)) {
      return
    } else {
      head = text.slice(0, group.close + 1)
    }
  }
  const tails = options && expanded(text.slice(group.close + 1), depth + 1)
  if (!(options && tails) || options.length * tails.length > MAX_BRACE) {
    return
  }
  return options.flatMap((o) => tails.map((t) => head + o + t))
}
// A word's brace expansion as bash writes it out (`a{b,c}d` is `abd acd`, `x{1..3}` is `x1 x2 x3`, an empty word
// dropped); undefined for a word with no brace list, a quoted or expanding one, or one not written out here.
export const braceExpand = (text: string): string[] | undefined => {
  const out = NOT_PLAIN.test(text) ? undefined : expanded(text)
  return out?.length === 1 && out[0] === text ? undefined : out?.filter(Boolean)
}
