// env -S: the split string env reads as its own argument list. No engine imports.
import { type Call, DYN, type Piece, type Word } from './shellNodes.ts'
import { envSplitAt } from './wrapperOptions.ts'

// env's -S takes its script attached too: `-S'git stash'`, `-vS'git stash'`.
export const ENV_SPLIT = /^-[iv0]*S(?<script>.+)$/su
// env -S text as env reads it: `\_` is a space and `${NAME}` its environment's value, both outside single quotes.
const ENV_VAR = /^\$\{(?<name>[A-Za-z_]\w*)\}/u
const envValue = (rest: string, env: Map<string, string>) => {
  const match = ENV_VAR.exec(rest)
  const value = env.get(match?.groups?.name ?? '')
  return match && value !== undefined && !value.includes(DYN)
    ? { value, length: match[0].length }
    : undefined
}
const envSplitText = (text: string, env: Map<string, string>) => {
  let out = ''
  let single = false
  let double = false
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i] ?? ''
    const known = single ? undefined : envValue(text.slice(i), env)
    if (c === '\\' && !single) {
      out += text[i + 1] === '_' ? ' ' : c + (text[i + 1] ?? '')
      i += 1
    } else if (known) {
      out += known.value
      i += known.length - 1
    } else {
      single = c === "'" && !double ? !single : single
      double = c === '"' && !single ? !double : double
      out += c
    }
  }
  return out
}
// env -S: the split text, with env's options before it and its command words after, is one env call.
export const envSplitPieces = (call: Call, args: Word[]): Piece[] => {
  const k = envSplitAt(args)
  if (k < 0) {
    return []
  }
  const v = args[k]?.value ?? ''
  const eq = v.indexOf('=')
  const long = v.startsWith('--')
  const attached = long ? undefined : ENV_SPLIT.exec(v)?.groups?.script
  const longValue = long && eq > 0 ? v.slice(eq + 1) : undefined
  const inline = longValue ?? attached
  const next = inline === undefined ? args[k + 1] : undefined
  const text = inline ?? next?.value
  if (text === undefined) {
    return next ? [next.script] : []
  }
  const cluster = long ? '-' : v.slice(0, v.indexOf('S'))
  const words = [
    'env',
    ...args.slice(0, k).map((a) => a.raw),
    ...(cluster === '-' ? [] : [cluster]),
    envSplitText(text, call.env),
    ...args.slice(k + (next ? 2 : 1)).map((a) => a.value ?? a.raw),
  ]
  return [{ text: words.join(' '), base: undefined }]
}
