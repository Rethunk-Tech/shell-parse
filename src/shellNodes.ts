// The shape of shfmt's (mvdan/sh) JSON syntax tree, and what a walk over it hands back.

import { isNumber, isString, readJson } from './util.ts'

export type Node = {
  readonly [key: string]: unknown
}
const isNode = (v: unknown): v is Node => typeof v === 'object' && v !== null && !Array.isArray(v)
export const one = (n: Node | undefined, key: string) => {
  const v = n?.[key]
  return isNode(v) ? v : undefined
}
export const many = (n: Node | undefined, key: string): Node[] => {
  const v = n?.[key]
  if (!Array.isArray(v)) {
    return []
  }
  const out: Node[] = []
  // biome-ignore lint/style/useForOf: filter and for-of leave their fast paths under the mod host's frozen prototypes.
  for (let i = 0; i < v.length; i++) {
    if (isNode(v[i])) {
      out.push(v[i])
    }
  }
  return out
}
export const str = (n: Node | undefined, key: string) => {
  const v = n?.[key]
  return isString(v) ? v : undefined
}
const num = (n: Node | undefined, key: string) => {
  const v = n?.[key]
  return isNumber(v) ? v : undefined
}
export const byteAt = (n: Node | undefined, key: string) => num(one(n, key), 'Offset') ?? 0
// A node's character span in its text, through a byte-to-character map from charIndex.
export const spanOf = (at: (b: number) => number, n: Node | undefined) => ({
  start: at(byteAt(n, 'Pos')),
  end: at(byteAt(n, 'End')),
})
// Every node under a value, depth first; a visitor returning true keeps out of that node's children.
export const walkNodes = (v: unknown, visit: (n: Node) => boolean | undefined) => {
  if (Array.isArray(v)) {
    for (const x of v) {
      walkNodes(x, visit)
    }
  } else if (isNode(v) && !visit(v)) {
    for (const x of Object.values(v)) {
      walkNodes(x, visit)
    }
  }
}
// The statements of a left-nested pipeline, stopping at a left side with redirects of its own.
export const pipelineStages = (cmd: Node | undefined): Node[] => {
  const x = one(cmd, 'X')
  const xc = one(x, 'Cmd')
  const left = xc && opName(xc) === '|' && many(x, 'Redirs').length === 0 ? pipelineStages(xc) : [x]
  return [...left, one(cmd, 'Y')].filter((s) => s !== undefined)
}
// `2>&1`, from a redirect's operator, descriptor and target.
export const isStderrToStdout = (op: string, fd: string | undefined, target: string | undefined) =>
  op === '>&' && fd === '2' && target === '1'
// Keys holding the statement lists inside a compound command (a block's, a loop's, a branch's).
export const BODY_LISTS = ['Stmts', 'Cond', 'Then', 'Do']

// Every reader of a tree recurses once or more per level, so a deeper one could overflow the stack or take the
// walk minutes. The deepest real scripts stay under 50 levels.
export const MAX_TREE_DEPTH = 1000
const tooDeep = (root: unknown) => {
  const todo: [unknown, number][] = [[root, 0]]
  for (let next = todo.pop(); next; next = todo.pop()) {
    const [v, depth] = next
    const at = isNode(v) ? depth + 1 : depth
    if (at > MAX_TREE_DEPTH) {
      return true
    }
    if (typeof v === 'object' && v !== null) {
      for (const x of Object.values(v)) {
        todo.push([x, at])
      }
    }
  }
  return false
}
const readFile = (json: string) => {
  const v = readJson(json)
  return isNode(v) && v.Type === 'File' ? v : undefined
}
/** Why `parseJson` refuses a tree shfmt did give, or undefined when it takes it or refuses it for another reason. */
export const depthRefusal = (json: string) => {
  const file = readFile(json)
  return file && tooDeep(file)
    ? `its syntax tree nests more than ${MAX_TREE_DEPTH} levels deep, too deep to read: split the chain or the nesting into separate commands or functions`
    : undefined
}
export const parseJson = (json: string) => {
  const file = readFile(json)
  return file && !tooDeep(file) ? file : undefined
}

// The calls a walk records before it stops, and the Script.nested entry (always undefined) that says it stopped.
export const MAX_CALLS = 100_000
export const CALLS_CUT = '\u0000calls'

// The `calls` calls starting at index `at` of a list ran `times` more times as the same calls: a script file run
// again from the same state is listed once. `after[j]` is how many listed calls follow the span's end before
// repeat j runs (the calls between runs, such as the invoking `bash script`, stay listed, in order). Spans nest
// (an inner run repeated inside a run that is itself repeated).
export type Repeat = { at: number; calls: number; times: number; after: number[] }
export type CallList = Call[] & { repeats: Repeat[] }
// A walk's span while it runs, by the call objects it covers.
export type RepeatSpan = { first: Call; last: Call; cuts: Call[] }

// A value only the run knows: a variable never bound in the command, a substitution's output.
export const DYN = '\u0000'
// An unknown path to the program named after it.
export const PROGRAM_MARK = `${DYN}\u0001`
// $!, the PID of a job this command started.
export const LAST_JOB = '\u0001!'

// shfmt before 3.14 emits operators as mvdan/sh token codes, later versions as their source text; both
// decode to the text. An unknown code or text decodes to '' (fail closed).
const CODE_OPS = new Map<number, string>([
  [10, '&&'],
  [11, '||'],
  [12, '|'],
  [13, '|&'],
  [84, '@'],
  [110, '-v'],
  [116, '-eq'],
  [117, '-ne'],
  [118, '-le'],
  [119, '-ge'],
  [120, '-lt'],
  [121, '-gt'],
])
// The redirect operators in shfmt's order, from its first code on.
const FIRST_REDIRECT = 54
const REDIRECT_OPS = ['>', '>>', '<', '<>', '<&', '>&', '>|', '<<', '<<-', '<<<', '&>', '&>>']
for (const [i, op] of REDIRECT_OPS.entries()) {
  CODE_OPS.set(FIRST_REDIRECT + i, op)
}
// ${X:-d}, ${X-d}, ${X:?m}, ${X?m} and ${X+d} arrive as text only (shfmt 3.13 and later).
// ${X%P}, ${X^^} and their like too.
const PARAM_OPS = [':-', '-', ':?', '?', '+', '#', '##', '%', '%%', '^', '^^', ',', ',,']
const KNOWN_OPS = new Set([...CODE_OPS.values(), ...PARAM_OPS])
const decodeOp = (v: unknown) => {
  const op = isNumber(v) ? CODE_OPS.get(v) : v
  return isString(op) && KNOWN_OPS.has(op) ? op : ''
}
export const rawOp = (n: Node | undefined) => decodeOp(n?.Op)
const CALL_OPS = new Set([...REDIRECT_OPS, '&&', '||', '|'])
export const opName = (n: Node) => {
  const op = rawOp(n)
  if (op === '|&') {
    return '|'
  }
  return CALL_OPS.has(op) ? op : ''
}

// shfmt counts bytes; JavaScript strings count UTF-16 units.
const ASCII = /^[\t\n\r\x20-\x7e]*$/u
// The UTF-8 width of each code point below each bound: 1, 2, 3, else 4 bytes.
const ONE_BYTE = 0x80
const TWO_BYTES = 0x8_00
const SURROGATE_PAIR = 0x1_00_00
const UTF8_BOUNDS = [ONE_BYTE, TWO_BYTES, SURROGATE_PAIR]
const utf8Width = (c: number) => {
  const below = UTF8_BOUNDS.findIndex((bound) => c < bound)
  return below < 0 ? UTF8_BOUNDS.length + 1 : below + 1
}
export const charIndex = (text: string) => {
  if (ASCII.test(text)) {
    return (b: number) => b
  }
  const map: number[] = []
  let byte = 0
  for (let i = 0; i < text.length; i += 1) {
    const c = text.codePointAt(i) ?? 0
    const width = utf8Width(c)
    for (let k = 0; k < width; k++) {
      map[byte + k] = i
    }
    byte += width
    i += c >= SURROGATE_PAIR ? 1 : 0
  }
  map[byte] = text.length
  return (b: number) => map[b] ?? text.length
}

// The grammar a script text is parsed under; zsh trees are walked only when every node type is one the walker knows.
export type Dialect = 'bash' | 'zsh'
const ZSH_KEY = '\0zsh\0'
// Script.nested key: a text parsed as zsh never shares an entry with the same text parsed as bash.
export const nestedKey = (text: string, dialect: Dialect = 'bash') =>
  dialect === 'zsh' ? ZSH_KEY + text : text
export const fromNestedKey = (key: string): { text: string; dialect: Dialect } =>
  key.startsWith(ZSH_KEY)
    ? { text: key.slice(ZSH_KEY.length), dialect: 'zsh' }
    : { text: key, dialect: 'bash' }

// Text a shell runs, and where it starts in the command when its bytes are the command's own.
export type Piece = {
  text: string
  base: number | undefined
  // Set when zsh runs the text; unset text is parsed as the shell that holds it does.
  dialect?: Dialect
  // The script file the text was read from, and its name as the call writes it: what $0 holds.
  file?: string
  spelled?: string | undefined
  // The text runs detached from the call that carries it.
  background?: boolean
  // The word naming the directory the text runs in, joined onto the call's own; a computed one leaves it unknown.
  dir?: Word
}
export type ShellEnv = {
  aliases: Map<string, string>
  functions: Map<string, { body: Node; text: string }>
  gitAliases?: Map<string, string>
}
// A parsed command, every script it runs as text (`bash -c`, eval, a heredoc fed to a shell) parsed too.
export type Script = {
  text: string
  file: Node
  // By nestedKey.
  nested: Map<string, Node | undefined>
  env: ShellEnv | undefined
  // Script files the command runs (`bash x.sh`, `source x`), by absolute path, as read from disk.
  files?: Map<string, string>
  // Where relative script paths resolve when the parse is completed.
  cwd?: string | undefined
  // Programs read beyond the built-in ones, such as `rgit` and `gate` (see `src/tools`), set when the script is read.
  tools?: readonly ToolRule[] | undefined
  // What an async walk of this script waits on when it hands the event loop back; the host's yielder otherwise.
  wait?: (() => Promise<unknown>) | undefined
  // Files this command writes whose content only the run knows: a script run from one is unread.
  unknown?: Set<string>
  // cp, mv and ln destinations whose source is a file on disk, not yet read: destination -> source.
  copies?: Map<string, string>
  // Paths `realpath` is asked for, as the reader resolved them; '' where the run may find another.
  real?: Map<string, string>
  // Trees of the script files read, by nested key, for a walk inside a word: it cannot wait for a parse.
  ready?: Map<string, Node | undefined>
}
export type Word = {
  // The word as the shell would pass it, DYN where only the run knows.
  text: string
  value: string | undefined
  expands: boolean
  subst: boolean
  // An unquoted brace list or variable the shell turns into several words.
  splits?: boolean
  // An unquoted expansion of a known empty value: the shell drops the word.
  empty?: boolean
  // What a variable of known value splits into at the default IFS.
  fields?: string[]
  start: number | undefined
  end: number | undefined
  raw: string
  script: Piece
}
export type Redirect = {
  op: string
  fd: string | undefined
  target: Word | undefined
  body: Piece | undefined
}
export type Wrapper = {
  name: string
  words: Word[]
}
export type Pipe = {
  id: number
  stage: number
}
// A host path a container sees at `path`; `host` starts with DYN where only the run knows it.
export type Mount = { host: string; path: string }
// `mounts` is undefined when the command does not say what the container was given.
export type Remote = { mounts?: Mount[] }
export type Call = {
  argv: Word[]
  name: string
  wrappers: Wrapper[]
  // Prefix assignments, or a standalone assignment's (argv empty) bindings.
  assigns: Map<string, string>
  env: Map<string, string>
  redirects: Redirect[]
  cwd: string | undefined
  start: number | undefined
  end: number | undefined
  subst: boolean
  loop: boolean
  bounded?: boolean
  background: boolean
  nested: boolean
  stdinArgs: boolean
  // A shell reading its script from a pipe whose producer is not a written-out echo, printf or heredoc.
  opaqueStdin: boolean
  // A shell whose written-out -c text was read whole: what it does is in the calls that follow.
  parsedScript?: boolean
  // The script or program file this call runs, when its text was on record as the call ran.
  readFile?: string
  // The text a pipe feeds this call when its producer is a written-out echo, printf or heredoc cat.
  fed?: Piece | undefined
  pipes: Pipe[]
  via: string | undefined
  // The script file this call's line was read from, when a file the command runs holds it.
  file: string | undefined
  // The wrappers of the calls whose scripts hold this one: a shell run under systemd-run passes it on.
  outer: readonly string[]
  // Set when the call runs in a container: its cwd and every path it names are the container's.
  remote?: Remote | undefined
  // The rule of the script's tools that names this program.
  tool?: ToolRule | undefined
}
// A program the walk reads beyond the built-in ones, supplied by the consumer when it reads the script.
export type ToolRule = {
  name: string
  // A git front end: its words are git's, and these global options take the next word as their value.
  // `pushVerbs` are the verbs that send commits; the front end's own `push` is a push only when listed.
  gitLike?: { valueOpts: ReadonlySet<string>; pushVerbs?: ReadonlySet<string> }
  // The command texts the program runs from its own arguments (those after its name).
  pieces?: (args: Word[]) => Piece[]
}
export type WalkOptions = {
  cwd?: string | undefined
  home?: string | undefined
  vars?: Record<string, string>
  // The value of a $(...) holding this one call, when its run is known not to matter.
  known?: (call: Call) => string | undefined
}
// A redirect that writes a file: `>`, `>|`, `<>`, `&>` and the stdout+stderr form `>& file`. A descriptor copy or
// close (`2>&1`, `>&2`, `>&-`) names no file.
const DESCRIPTOR = /^(?:\d+-?|-)$/u
export const writesRedirect = (r: Redirect) =>
  r.op.includes('>') && !(r.op === '>&' && DESCRIPTOR.test(r.target?.value ?? ''))

const QUOTED_PART = /\\.|'[^']*'|"(?:\\.|[^"\\])*"/gsu
/** A word's source without its quoted and escaped parts: what bash still expands, splits and globs. */
export const unquotedPart = (raw: string) => raw.replace(QUOTED_PART, '')
