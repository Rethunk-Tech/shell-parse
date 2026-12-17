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
  ifs === undefined && !text.includes(DYN) ? text.split(WHITESPACE).filter(Boolean) : undefined
// `$@` and `$*` in a function: the call site's words, one field each (`"$*"` joins them into one). Quoted, a word
// only the run knows stays one field of unknown value; unquoted, it or a word that would split again leaves the
// value to the run.
export const positionalAll = (given: string[], star: boolean, quoted: boolean) => {
  if (!quoted && given.some((g) => g.includes(DYN) || splits(g, undefined))) {
    return
  }
  const fields = star && quoted ? [given.join(' ')] : given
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
// A word's brace expansion as bash writes it out (`a{b,c}d` is `abd acd`, `x{1..3}` is `x1 x2 x3`); undefined
// for a word with no brace list, an unclosed one, or one that expands past MAX_BRACE.
export const braceExpand = (text: string): string[] | undefined => {
  const group = braceGroup(text)
  if (!group) {
    return
  }
  const range = group.parts.length === 1 ? BRACE_RANGE.exec(group.parts[0] ?? '') : null
  let options: string[] | undefined
  if (range) {
    const [from, to] = [Number(range[1]), Number(range[2])]
    options = Array.from({ length: Math.abs(to - from) + 1 }, (_, i) =>
      String(from + (to >= from ? i : -i)),
    )
  } else if (group.parts.length > 1) {
    options = group.parts
  }
  if (!options || options.length > MAX_BRACE) {
    return
  }
  const [head, tail] = [text.slice(0, group.open), text.slice(group.close + 1)]
  const out = options.flatMap((o) => braceExpand(`${head}${o}${tail}`) ?? [`${head}${o}${tail}`])
  return out.length <= MAX_BRACE ? out : undefined
}
