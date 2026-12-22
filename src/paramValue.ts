// What `${x##*/}`, `${x%.ext}`, `${x,,}`, `${x:1:2}` and `${#x}` give for a known value.

import { many, type Node, one, rawOp, str } from './shellNodes.ts'

const ASCII = /^[\t\n -~]*$/u
const DIGITS = /^(?:0|[1-9]\d*)$/u
// Pattern text with a meaning of its own beyond `*`.
const SPECIAL = /[?[\]\\()|!+@~]/u
const REGEX_CHAR = /[.*+?^${}()|[\]\\]/gu
// Trying every length costs the square of it.
const MAX_LENGTH = 4096
const FORMS = ['Exp', 'Index', 'Length', 'Slice']
const CASE_OPS = ['^', '^^', ',', ',,']
const TRIM_OPS = ['#', '##', '%', '%%']

export const digitsOf = (n: Node | undefined) => {
  const parts = many(n, 'Parts')
  const text = parts.length === 1 && parts[0]?.Type === 'Lit' ? str(parts[0], 'Value') : undefined
  return text !== undefined && DIGITS.test(text) ? Number(text) : undefined
}
const literally = (text: string) => text.replace(REGEX_CHAR, '\\$&')
const quotedText = (p: Node) => {
  if (p.Type === 'SglQuoted') {
    return p.Dollar === true ? undefined : (str(p, 'Value') ?? '')
  }
  const [only, ...rest] = p.Type === 'DblQuoted' ? many(p, 'Parts') : []
  const text = only?.Type === 'Lit' && rest.length === 0 ? str(only, 'Value') : undefined
  return text?.includes('\\') ? undefined : text
}
// Written-out text and at most two `*`.
const patternOf = (n: Node | undefined) => {
  let stars = 0
  let out = ''
  for (const p of many(n, 'Parts')) {
    const text = p.Type === 'Lit' ? str(p, 'Value') : quotedText(p)
    if (text === undefined || (p.Type === 'Lit' && SPECIAL.test(text))) {
      return
    }
    const pieces = p.Type === 'Lit' ? text.split('*') : [text]
    stars += pieces.length - 1
    out += pieces.map(literally).join('[^]*')
  }
  return stars > 2 ? undefined : new RegExp(`^${out}$`, 'u')
}
const trimmed = (value: string, op: string, pattern: RegExp) => {
  const lengths = Array.from({ length: value.length + 1 }, (_, i) => i)
  if (op.length === 2) {
    lengths.reverse()
  }
  const fromStart = op.startsWith('#')
  const cut = lengths.find((k) =>
    pattern.test(fromStart ? value.slice(0, k) : value.slice(value.length - k)),
  )
  if (cut === undefined) {
    return value
  }
  return fromStart ? value.slice(cut) : value.slice(0, value.length - cut)
}
const cased = (value: string, op: string) => {
  const to = (t: string) => (op.startsWith('^') ? t.toUpperCase() : t.toLowerCase())
  return op.length === 2 ? to(value) : to(value.slice(0, 1)) + value.slice(1)
}
const sliced = (value: string, slice: Node) => {
  const offset = digitsOf(one(slice, 'Offset'))
  const length = slice.Length === undefined ? value.length : digitsOf(one(slice, 'Length'))
  return offset === undefined || length === undefined
    ? undefined
    : value.slice(offset, offset + length)
}
/** The value one such form gives a known value; undefined for any other form of `keys`, and for a value whose
 * length or case depends on the locale. */
export const paramValue = (p: Node, keys: string[], value: string): string | undefined => {
  const [exp, slice] = [one(p, 'Exp'), one(p, 'Slice')]
  const forms = [exp, slice, p.Length === true].filter(Boolean)
  if (
    forms.length !== 1 ||
    keys.some((k) => !FORMS.includes(k) && Boolean(p[k])) ||
    !ASCII.test(value) ||
    value.length > MAX_LENGTH
  ) {
    return
  }
  if (p.Length === true) {
    return String(value.length)
  }
  if (slice) {
    return sliced(value, slice)
  }
  const op = rawOp(exp)
  const word = one(exp, 'Word')
  if (CASE_OPS.includes(op)) {
    return word === undefined ? cased(value, op) : undefined
  }
  const pattern = TRIM_OPS.includes(op) ? patternOf(word) : undefined
  return pattern && trimmed(value, op, pattern)
}
