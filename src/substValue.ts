// What `$(...)` of one command prints, where its words alone say so, or, for what follows a symlink (realpath,
// readlink -f, pwd -P), the paths the script's reader resolved.

import { literalOutput } from './echoText.ts'
import { realPathAsked } from './realPathAsked.ts'
import { type Call, DYN, PROGRAM_MARK } from './shellNodes.ts'

const UNQUOTED = /'[^']*'|"(?:\\.|[^"\\])*"|\\.|\$\{[^}]*\}/gu
const GLOB = /[*?[{]/u
// A format whose directives print their argument as it is.
const PLAIN_FORMAT = /^(?:[^%\\]|%s|%%|\\[nt\\])*$/u
const PROGRAM = /^[\w.+][\w.+-]*$/u
const TRAILING_SLASHES = /(?<!\/)\/+$/u
const TRAILING_NEWLINES = /(?<!\n)\n+$/u

const trimmed = (path: string) => path.replace(TRAILING_SLASHES, '') || path.slice(0, 1)
const dirname = (path: string) => {
  const p = trimmed(path)
  const at = p.lastIndexOf('/')
  return at < 0 ? '.' : trimmed(p.slice(0, at)) || '/'
}
const basename = (path: string, suffix = '') => {
  const p = trimmed(path)
  const name = p === '/' ? p : p.slice(p.lastIndexOf('/') + 1)
  return name !== suffix && name.endsWith(suffix)
    ? name.slice(0, name.length - suffix.length)
    : name
}
// Where NAME is found is the run's to say: only the program it names is known.
const named = (name: string | undefined, shadowed: (name: string) => boolean) =>
  name !== undefined && PROGRAM.test(name) && !shadowed(name) ? `${PROGRAM_MARK}${name}` : undefined
// The heredoc or here-string a call reads.
const inputText = ({ redirects: [input] }: Call) => {
  const text = input?.op === '<<<' ? input.target?.value : input?.body?.text
  return input?.fd !== undefined || text?.includes(DYN) ? undefined : text
}
export const PRINTERS =
  'basename cat cd command dirname echo printf pwd readlink realpath which'.split(' ')
type Lookup = { shadowed: (name: string) => boolean; real: (path: string) => string | undefined }
const printed = (call: Call, args: string[], shadowed: Lookup['shadowed']) => {
  const [first = ''] = args
  const operands = first === '--' ? args.slice(1) : args
  const [path, suffix] = operands
  const plain = path !== undefined && (first === '--' || !path.startsWith('-'))
  switch (call.argv[0]?.raw) {
    case 'dirname':
      return plain && operands.length === 1 ? dirname(path) : undefined
    case 'basename':
      return plain && operands.length <= 2 ? basename(path, suffix) : undefined
    case 'pwd':
      return args.every((a) => a === '-L') && call.cwd?.startsWith('/') === true
        ? call.cwd
        : undefined
    case 'cat':
      return args.length > 0 ? undefined : inputText(call)
    // Some shells decode echo's escapes without -e.
    case 'echo':
      return args.some((a) => a.includes('\\')) ? undefined : literalOutput(call)?.text
    case 'printf':
      return PLAIN_FORMAT.test(operands[0] ?? '%') ? literalOutput(call)?.text : undefined
    case 'command':
      return first === '-v' && args.length === 2 ? named(suffix, shadowed) : undefined
    case 'which':
      return args.length === 1 ? named(first, shadowed) : undefined
    default:
      return
  }
}
// echo and printf print the newline themselves; the others' output is one line.
export const substValue = (call: Call, lookup: Lookup) => {
  const [program, ...args] = call.argv
  const known = args.every(
    (a) =>
      a.value !== undefined && !a.value.includes(DYN) && !GLOB.test(a.raw.replace(UNQUOTED, '')),
  )
  // Written plainly, so neither a path nor a quoted spelling stands for another program.
  if (
    !known ||
    program?.raw !== program?.value ||
    call.wrappers.length > 0 ||
    lookup.shadowed(call.name)
  ) {
    return
  }
  const values = args.map((a) => a.value as string)
  const asked = realPathAsked(call)
  const text = asked === undefined ? printed(call, values, lookup.shadowed) : lookup.real(asked)
  // $(...) drops every trailing newline.
  return text?.replace(TRAILING_NEWLINES, '')
}
