// Decoding of $'...' and printf %b escapes.
// $'...' words carry C escapes bash decodes before the call runs: `git $'\x70ush'` is a push.
const ANSI_C =
  /\\(?:x\{(?<long>[0-9a-fA-F]*)\}?|x(?<hex>[0-9a-fA-F]{1,2})|(?:u(?<uni>[0-9a-fA-F]{1,4})|U(?<wide>[0-9a-fA-F]{1,8}))|(?<oct>0[0-7]{0,3}|[0-7]{1,3})|c(?<ctl>\\\\|.)|(?<one>.))/gsu
const ANSI_C_ONE: Record<string, string> = {
  a: '\x07',
  b: '\b',
  e: '\x1b',
  E: '\x1b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
  v: '\v',
}
const HEX = 16
const OCTAL = 8
const BYTE = 256
const CONTROLS = 0x20
const DELETE = '\x7f'
const MAX_CODE_POINT = 0x10_ff_ff
// A code point no character holds (bash writes its bytes raw) keeps the escape's own text.
const codePoint = (value: number, all: string) =>
  Number.isFinite(value) && value >= 0 && value <= MAX_CODE_POINT
    ? String.fromCodePoint(value)
    : all
// Who decodes: `$'..'` and a printf format read \nnn (1-3 digits); echo -e and printf %b read \0nnn (a 0 and up to 3
// digits), and %b reads \nnn too, while echo -e leaves it as written.
export type AnsiMode = 'string' | 'format' | 'echo' | 'b'
// What `echo -e` and `printf %b` read before a `\c`, which ends their output.
const BEFORE_STOP = /^(?:[^\\]|\\[^c])*(?=\\c)/su
export const beforeStop = (text: string) => BEFORE_STOP.exec(text)?.[0]
const fromOctal = (digits: string) => String.fromCharCode(Number.parseInt(digits, OCTAL) % BYTE)
const octal = (digits: string, all: string, mode: AnsiMode) => {
  if (mode === 'string' || mode === 'format') {
    // At most three digits: `\0147` is \014 then 7.
    return fromOctal(digits.slice(0, 3)) + digits.slice(3)
  }
  if (digits.startsWith('0')) {
    return fromOctal(digits.slice(1) || '0')
  }
  return mode === 'b' ? fromOctal(digits) : all
}
export const ansiC = (text: string, mode: AnsiMode = 'string') =>
  text.replace(ANSI_C, (all, ...rest) => {
    const g = rest.at(-1) as Record<string, string | undefined>
    if (g.long !== undefined) {
      // Only `$'..'` reads braces, any number of digits, keeping the last byte; printf and echo keep the text.
      return mode === 'string'
        ? String.fromCharCode(Number.parseInt(g.long.slice(-2) || '0', HEX))
        : all
    }
    if (g.hex !== undefined) {
      return String.fromCharCode(Number.parseInt(g.hex, HEX))
    }
    const uni = g.uni ?? g.wide
    if (uni !== undefined) {
      return codePoint(Number.parseInt(uni, HEX), all)
    }
    if (g.oct !== undefined) {
      return octal(g.oct, all, mode)
    }
    if (g.ctl !== undefined) {
      return g.ctl === '?' ? DELETE : String.fromCharCode(g.ctl.charCodeAt(0) % CONTROLS)
    }
    return ANSI_C_ONE[g.one ?? ''] ?? g.one ?? all
  })
