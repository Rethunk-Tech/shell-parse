// The positional parameters a call's words become, and which of them are in a known place.

import { DYN, type Word } from './shellNodes.ts'

// Where a list first holds a word that may be any number of words: $N from there on is unknown, while "$@"
// still holds them all.
const splitFrom = new WeakMap<string[], number>()
export const splitAt = (given: string[] | undefined) => given && splitFrom.get(given)
export const markSplit = (given: string[], at: number | undefined) => {
  if (at !== undefined && at >= 0) {
    splitFrom.set(given, at)
  }
  return given
}
export const nthArg = (given: string[], n: number) =>
  n > (splitAt(given) ?? n) ? DYN : (given[n - 1] ?? '')
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/gu
const EXPANSION = /[$`]/u
const EVERY_WORD = /\$\{?@|\[@\]/u
// The words as positionals, where `caller` holds the positionals of the shell that wrote them.
export const argsOf = (args: Word[], caller: string[] | undefined) => {
  const counted = caller !== undefined && splitAt(caller) === undefined
  const at = args.findIndex(
    ({ value, raw }) =>
      value === undefined &&
      (EXPANSION.test(raw.replace(QUOTED, '')) || (EVERY_WORD.test(raw) && !counted)),
  )
  return markSplit(
    args.map((a) => a.value ?? DYN),
    at,
  )
}
