// What an echo or printf prints.
import { ansiC, beforeStop } from './ansi.ts'
import type { Call, Piece } from './shellNodes.ts'

const ECHO_FLAG = /^-[neE]+$/u
// printf's directives (`%s`, `%b`, `%%`, `%5d`): each takes the next argument, and the format runs again while
// arguments are left.
const PRINTF_DIRECTIVE = /%(?:%|[-+ #0]*\d*(?:\.\d+)?[a-zA-Z])/gu
const printfText = (format: string, args: string[]) => {
  let used = 0
  let stopped = false
  const value = (directive: string, arg: string) => {
    const cut = directive.endsWith('b') ? beforeStop(arg) : undefined
    stopped = cut !== undefined
    if (directive.endsWith('c')) {
      return [...arg][0] ?? ''
    }
    const text = directive.endsWith('b') ? ansiC(cut ?? arg, 'b') : arg
    const precision = PRECISION.exec(directive)?.groups?.digits
    return precision === undefined ? text : text.slice(0, Number(precision))
  }
  const pass = () => {
    let out = ''
    let last = 0
    for (const m of format.matchAll(PRINTF_DIRECTIVE)) {
      out += ansiC(format.slice(last, m.index), 'format')
      last = m.index + m[0].length
      if (m[0] === '%%') {
        out += '%'
      } else {
        out += value(m[0], args[used] ?? '')
        used += 1
        if (stopped) {
          return out
        }
      }
    }
    return out + ansiC(format.slice(last), 'format')
  }
  let out = pass()
  while (!stopped && used > 0 && used < args.length) {
    out += pass()
  }
  return out
}
// A precision counts bytes of a string; on any other conversion, or given as `*`, it is not worked out here.
const PRECISION = /\.(?<digits>\d*)[sb]$/u
const HARD_PRECISION = /%[-+ #0]*(?:\*|\d*\.(?:\*|\d*[ac-rt-zA-Z]))/u
const NOT_ASCII = /[^\t\n -~]/u
export const unworked = (words: string[]) => {
  const [format = ''] = words
  const bare = format.replaceAll('%%', '')
  return HARD_PRECISION.test(bare) || (bare.includes('.') && words.some((w) => NOT_ASCII.test(w)))
}
// echo reads flags only from its leading words.
export const split = (call: Call) => {
  const args = call.argv.slice(1)
  let n = 0
  while (call.name === 'echo' && ECHO_FLAG.test(args[n]?.value ?? '')) {
    n += 1
  }
  const ends = call.name === 'printf' && args[0]?.value === '--'
  return { flags: args.slice(0, n), words: args.slice(ends ? 1 : n) }
}
// What an echo or printf with written-out words prints, escapes decoded as the shell would.
export const literalOutput = (call: Call): Piece | undefined => {
  const { flags, words } = split(call)
  const values = words.map((a) => a.value)
  if (!values.every((v) => v !== undefined) || values[0]?.startsWith('-') === true) {
    return
  }
  const joined = values.join(' ')
  const decodes = flags.some((a) => (a.value ?? '').includes('e'))
  let text = decodes ? ansiC(beforeStop(joined) ?? joined, 'echo') : joined
  if (call.name === 'printf') {
    if (unworked(values)) {
      return
    }
    text = printfText(values[0] ?? '', values.slice(1))
  }
  return { text, base: undefined }
}
