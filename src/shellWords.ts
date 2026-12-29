// What a shell makes of the words of a command: quotes, escapes, variables, substitutions, redirects
// and the wrappers that run another command.

// biome-ignore lint/style/noExcessiveLinesPerFile: Word reading is one recursion.
import { ansiC } from './ansi.ts'
import { digitsOf, paramValue } from './paramValue.ts'
import { nthArg, splitAt } from './positionals.ts'
import { trackedMap, trackedSet } from './scopeReads.ts'
import {
  evaluated,
  evaluatedArithm,
  evaluatedClause,
  forget,
  noteAssigned,
  UNREAD,
} from './shellEval.ts'
import { globs, knownFields, mayBraceExpand, positionalAll, splits } from './shellFields.ts'
import {
  type Call,
  charIndex,
  type Dialect,
  DYN,
  LAST_JOB,
  many,
  type Node,
  one,
  opName,
  type Piece,
  type Pipe,
  PROGRAM_MARK,
  type Redirect,
  type Remote,
  type RepeatSpan,
  rawOp,
  type Script,
  spanOf,
  str,
  type WalkOptions,
  type Word,
  type Wrapper,
  walkNodes,
} from './shellNodes.ts'
import { isCdFlag, joinPath } from './shellPath.ts'
import { PRINTERS, substValue } from './substValue.ts'
import type { Walking } from './walkSteps.ts'
import { ASSIGN_WORD, commandAt, envSplitAt } from './wrapperOptions.ts'
import { WRAPPERS } from './wrappers.ts'

export { ASSIGN_WORD }

type Src = {
  text: string
  at: (byte: number) => number
  base: number | undefined
}
export type Scope = {
  env: Map<string, string>
  exported: Set<string>
  // set -a: every later assignment is exported.
  allexport?: boolean | undefined
  // set -C: `>` does not overwrite.
  noclobber?: boolean | undefined
  cwd: string | undefined
  funcs: Map<string, { body: Node; src: Src }>
  // Which shell process this is, by the texts that lead to it: one runs only the functions it declared itself.
  shell?: string | undefined
  aliases: Map<string, string>
  // Inside a function: the words of its call site ($1, $2, "$@"), DYN for one only the run knows.
  positional?: string[]
  // Arrays assigned from written-out words, for "${a[@]}".
  arrays?: Map<string, string[]>
}
export type Ctx = {
  src: Src
  scope: Scope
  subst: boolean
  loop: boolean
  // A trial walk of a loop body, whose calls are dropped.
  dry?: boolean
  // A function definition's walk, which runs nothing.
  defining?: boolean
  // Every loop around the call runs over a list of words written in the command: a fixed repeat count.
  bounded?: boolean
  background: boolean
  nested: boolean
  pipes: Pipe[]
  redirects: Redirect[]
  stdin: Piece | undefined
  // The stdin redirect of the nearest compound around the statement, which replaces what a pipe feeds.
  input?: Redirect | undefined
  depth: number
  // How many function bodies the walk is inside.
  fdepth: number
  expanding: ReadonlySet<string>
  via: string | undefined
  file: string | undefined
  dialect?: Dialect
  // The wrappers (systemd-run, sudo, ...) of the calls whose scripts hold this one.
  outer: readonly string[]
  remote?: Remote | undefined
}
// One walk's state, and the statement walkers words call back into for their substitutions.
export type W = {
  script: Script
  opts: WalkOptions
  out: {
    calls: Call[]
    repeats: RepeatSpan[]
    missing: Set<string>
    pipes: number
    expanded: number
  }
  // The nested texts being walked, outermost first.
  chain: string[]
  // Trap handlers read at their trap line, to read again with the state their shell ends in.
  traps?: { ctx: Ctx; listed: string; run: (at: Ctx) => Walking }[]
  // Statements walked so far: where a walk yields.
  steps: number
  // Every function name declared so far, in any scope: a sourced file's functions reach this shell unseen.
  declared?: Set<string>
  // The functions whose definition is walked where it stands: a run names them without the walk expanding them.
  wanted: Pick<ReadonlySet<string>, 'has'>
  // A path with its symlinks followed, where the script's reader resolved it.
  real: (path: string) => string | undefined
  stmts: (ctx: Ctx, stmts: Node[]) => void
  stmt: (ctx: Ctx, s: Node) => Call | undefined
  // `stmt` as steps: the walk of a function body, which yields.
  walkStmt: (ctx: Ctx, s: Node) => Walking<Call | undefined>
  // Walks text a shell would evaluate as code.
  nest: (ctx: Ctx, text: string) => void
}
type Val = {
  text: string
  expands: boolean
  subst: boolean
  // The word is several words once the shell splits or brace-expands it.
  splits?: boolean
  // What a variable of known value splits into at the default IFS: a command line the walk can read.
  fields?: string[]
  // An unquoted expansion of a known empty value: the shell drops the word.
  empty?: boolean
}

// A backslash that is itself escaped continues nothing.
const LINE_CONT = /(?<!\\)((?:\\\\)*)\\\n/gu
const BARE_ESC = /\\(.)/gsu
const QUOTED_ESC = /\\([$`"\\])/gu
const EVALUATING = new Set(['ArithmCmd', 'CStyleLoop', 'LetClause', 'TestClause'])
const COMPLEX_PARAM = [
  'Exp',
  'Index',
  'Length',
  'Excl',
  'Repl',
  'Slice',
  'Names',
  'Width',
  'Flags',
  'Modifiers',
  'IsSet',
  'NestedParam',
]
const LOOKUP = /^-[A-Za-z]*[vV]/u
// `command`'s own options end at `--` or the first other word; any of them holding v or V only looks the name up.
const looksUp = (words: Word[]) => {
  for (const { value } of words) {
    if (value === '--' || !value?.startsWith('-')) {
      return false
    }
    if (LOOKUP.test(value)) {
      return true
    }
  }
  return false
}
const POSITIONAL = /^[1-9]$/u
export const srcOf = (text: string, base: number | undefined): Src => ({
  text,
  at: charIndex(text),
  base,
})
export const cloneScope = (s: Scope, keepArgs = true): Scope => ({
  env: trackedMap('env', s.env),
  exported: trackedSet(s.exported),
  allexport: s.allexport,
  noclobber: s.noclobber,
  cwd: s.cwd,
  funcs: trackedMap('funcs', s.funcs),
  shell: s.shell,
  aliases: trackedMap('aliases', s.aliases),
  positional: keepArgs ? s.positional : undefined,
  arrays: trackedMap('arrays', s.arrays),
})
export const range = (ctx: Ctx, n: Node) => {
  const { start, end } = spanOf(ctx.src.at, n)
  const base = ctx.src.base
  const pos = (i: number) => (base === undefined ? undefined : base + i)
  return { raw: ctx.src.text.slice(start, end), start: pos(start), end: pos(end) }
}
// git's option parser takes any unambiguous prefix of a long option (`--ha` is `--hard`), at least two
// characters of the name; `=value` is not part of the option.
const MIN_ABBREVIATION = 4
export const isLongOpt = (arg: string, name: string) => {
  const given = arg.split('=')[0] ?? ''
  return given.length >= MIN_ABBREVIATION && given.startsWith('--') && `--${name}`.startsWith(given)
}
// A short-option group (`-fq`) that holds one of `letters`.
const SHORT_GROUP = /^-[a-zA-Z]+$/u
export const hasShort = (arg: string, letters: string) =>
  SHORT_GROUP.test(arg) && [...arg.slice(1)].some((l) => letters.includes(l))
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1)
const PROGRAM_NAME = /^[\w.+-]+$/u
// A `$(command -v NAME)` word has no known value and still names its program.
export const nameOf = (w: Word | undefined) => {
  if (w?.value !== undefined) {
    return baseName(w.value)
  }
  const named = w?.text.startsWith(PROGRAM_MARK) ? w.text.slice(PROGRAM_MARK.length) : ''
  return PROGRAM_NAME.test(named) ? named : ''
}

export { joinPath }

// bash ends a $'..' word at its first NUL.
const cutAtNul = (text: string) => text.split('\0')[0] ?? ''
const lit = (text: string): Val => ({ text, expands: false, subst: false })
const dyn = (subst: boolean): Val => ({ text: DYN, expands: true, subst })
const joined = (vals: Val[]): Val => {
  // Text beside a many-word `$@` attaches to its ends, so no one value holds the words.
  const many_ = vals.length > 1 && vals.some((v) => (v.fields?.length ?? 0) > 1)
  return {
    text: many_ ? DYN : vals.map((v) => v.text).join(''),
    expands: vals.some((v) => v.expands),
    subst: vals.some((v) => v.subst),
    splits: many_ || vals.some((v) => v.splits),
    fields: vals.length === 1 ? vals[0]?.fields : undefined,
    empty: vals.length > 0 && vals.every((v) => v.empty === true),
  }
}
const substCtx = (ctx: Ctx): Ctx => ({
  ...ctx,
  scope: cloneScope(ctx.scope),
  subst: true,
  pipes: [],
  stdin: undefined,
  redirects: [],
})

// Substitutions anywhere under a node no other rule reads (a test, arithmetic, a case pattern).
export const anyIn = (w: W, ctx: Ctx, n: unknown) =>
  walkNodes(n, (node) => {
    if (EVALUATING.has(String(node.Type))) {
      evaluatedClause(w, ctx, node)
    }
    noteAssigned(ctx, node)
    const subst = node.Type === 'CmdSubst' || node.Type === 'ProcSubst'
    if (subst) {
      w.stmts(substCtx(ctx), many(node, 'Stmts'))
    }
    return subst
  })

export const homeOf = (w: W, ctx: Ctx) => ctx.scope.env.get('HOME') ?? w.opts.home
const TILDE = /^~[^/]*/u
const ASSIGNS_TILDE = /^[A-Za-z_]\w*\+?=(?=~(?:[/:]|$))/u
// `~`, `~+` and `~-` are known directories; another user's home or a stack entry is not.
const tilde = (w: W, ctx: Ctx, text: string) => {
  const [prefix = ''] = TILDE.exec(text) ?? []
  const rest = text.slice(prefix.length)
  if (prefix === '~') {
    const home = homeOf(w, ctx)
    return home === undefined ? text : home + rest
  }
  const named: Record<string, string | undefined> = {
    '~+': ctx.scope.cwd,
    '~-': ctx.scope.env.get('OLDPWD'),
  }
  return (named[prefix] ?? DYN) + rest
}
// A word's first literal; bash expands the tilde of `name=~` in any word, as in an assignment.
const leadTilde = (w: W, ctx: Ctx, v: string, bare: string) => {
  const [named = ''] = ASSIGNS_TILDE.exec(v) ?? []
  return named || v.startsWith('~') ? named + tilde(w, ctx, bare.slice(named.length)) : bare
}
// `${BASH_SOURCE[0]}` is the script's own path, like $0 and $BASH_SOURCE.
const isSourceZero = (p: Node) =>
  namesSourceZero(p) && !COMPLEX_PARAM.some((k) => k !== 'Index' && Boolean(p[k]))
const namesSourceZero = (p: Node) => {
  const parts = many(one(p, 'Index'), 'Parts')
  return (
    str(one(p, 'Param'), 'Value') === 'BASH_SOURCE' &&
    parts.length === 1 &&
    str(parts[0], 'Value') === '0'
  )
}
// Text that arithmetic, a test, a declared name or `${x@P}` evaluates runs the `$(...)` it holds, even
// when it sits in single quotes or in a variable.
const param = (w: W, ctx: Ctx, p: Node, quoted: boolean): Val => {
  const exp = one(p, 'Exp')
  const prompted = rawOp(exp) === '@' && str(many(one(exp, 'Word'), 'Parts')[0], 'Value') === 'P'
  // `${!x}` reads the name x holds, subscript and all.
  if (prompted || (p.Excl === true && !p.Index)) {
    evaluated(w, ctx, { Type: 'ParamExp', Param: one(p, 'Param') })
  }
  const pname = str(one(p, 'Param'), 'Value') ?? ''
  // `${x:=d}` and `${x=d}` may assign x.
  noteAssigned(ctx, p)
  const list = listAll(ctx, p, pname)
  if (list) {
    const ifs = ctx.scope.env.get('IFS')
    return (
      positionalAll(list.all, list.star, quoted || list.quoted === true, ifs) ?? {
        ...dyn(false),
        splits: true,
      }
    )
  }
  const dflt = withDefault(w, ctx, p, pname)
  if (dflt !== undefined) {
    return { ...dflt, empty: !quoted && dflt.empty }
  }
  const name = namesSourceZero(p) ? 'BASH_SOURCE' : pname
  const env = heldBy(ctx, name)
  const complex = !isSourceZero(p) && COMPLEX_PARAM.some((k) => Boolean(p[k]))
  const formed = complex ? formedValue(ctx, p, name, env) : undefined
  // A default withDefault could not settle still runs any command it holds, so walk it.
  if (complex && formed === undefined) {
    // A subscript and a slice's offset and length are arithmetic.
    evaluated(w, ctx, [p.Index, p.Slice])
    anyIn(w, ctx, p)
    return dyn(false)
  }
  const text = name === '!' ? LAST_JOB : (formed ?? env)
  // An unquoted variable splits into words at the IFS in effect.
  const ifs = ctx.scope.env.get('IFS')
  if (!quoted && splits(text, ifs)) {
    return { ...dyn(false), splits: true, fields: knownFields(text, ifs) }
  }
  if (!quoted && globs(text)) {
    return dyn(false)
  }
  return { text, expands: true, subst: false, empty: !quoted && text === '' }
}
const PLAIN_NAME = /^\w+$/u
// `${x%/*}` and the like of a known value, and the length of a known array.
const formedValue = (ctx: Ctx, p: Node, name: string, env: string) => {
  const all = ctx.scope.arrays?.get(name)
  if (one(p, 'Index') && name !== 'BASH_SOURCE') {
    const at = str(many(one(p, 'Index'), 'Parts')[0], 'Value') ?? ''
    const alone = !COMPLEX_PARAM.some((k) => k !== 'Index' && k !== 'Length' && Boolean(p[k]))
    const counted = p.Length === true && alone && (at === '@' || at === '*')
    return all && counted && splitAt(all) === undefined ? String(all.length) : undefined
  }
  // An array's name alone is its first element, which env does not hold.
  const read = PLAIN_NAME.test(name) && !env.includes(DYN) && !all
  return read ? paramValue(p, COMPLEX_PARAM, env) : undefined
}
// What a name holds: one of the known arguments ($1 to $9), or a variable.
const heldBy = (ctx: Ctx, name: string) => {
  const given = ctx.scope.positional
  return given !== undefined && POSITIONAL.test(name)
    ? nthArg(given, Number(name))
    : (ctx.scope.env.get(name) ?? pwdOf(ctx, name))
}
// $PWD is the cwd the caller passed, until the command assigns it.
const pwdOf = (ctx: Ctx, name: string) =>
  name === 'PWD' && ctx.scope.cwd !== undefined && !ctx.scope.cwd.includes(DYN)
    ? ctx.scope.cwd
    : DYN
// `${a[@]}` / `${a[*]}` of an array assigned from written-out words, `$@` / `$*`, and their literal slices.
const listAll = (ctx: Ctx, p: Node, name: string) => {
  const idx = many(one(p, 'Index'), 'Parts')
  const at = idx.length === 1 ? str(idx[0], 'Value') : undefined
  const params = name === '@' || name === '*'
  if (COMPLEX_PARAM.some((k) => k !== 'Index' && k !== 'Slice' && k !== 'Exp' && Boolean(p[k]))) {
    return
  }
  let all: string[] | undefined
  if (params) {
    all = ctx.scope.positional
  } else if (at === '@' || at === '*') {
    all = ctx.scope.arrays?.get(name)
  }
  if (all === undefined) {
    return
  }
  const star = (params ? name : at) === '*'
  const exp = one(p, 'Exp')
  if (exp) {
    // `${a[@]+"${a[@]}"}`: the array itself, or no word when it has no element.
    const itself = range(ctx, one(exp, 'Word') ?? {}).raw === `"\${${name}[@]}"`
    return at === '@' && rawOp(exp) === '+' && itself ? { all, star, quoted: true } : undefined
  }
  const slice = one(p, 'Slice')
  if (!slice) {
    return { all, star }
  }
  const offset = slice.Offset === undefined ? undefined : digitsOf(one(slice, 'Offset'))
  const length = slice.Length === undefined ? all.length : digitsOf(one(slice, 'Length'))
  // ${@:0} holds $0, and past a word that may be several no position is known.
  const from = params ? (offset ?? 0) - 1 : offset
  if (from === undefined || from < 0 || length === undefined || splitAt(all) !== undefined) {
    return
  }
  return { all: all.slice(from, from + length), star }
}
const DEFAULT_OPS = [':-', '-', ':?', '?']
const isPlainDefault = (p: Node) => {
  const op = rawOp(one(p, 'Exp'))
  return DEFAULT_OPS.includes(op) && !COMPLEX_PARAM.some((k) => k !== 'Exp' && Boolean(p[k]))
}
// `${VAR:-d}` / `${VAR-d}` where the walk knows VAR (assigned, passed in vars, or a known argument): its value, else
// the default. `${VAR:?message}` / `${VAR?message}` is the value too, or ends the shell.
// A name the walk never saw may be set in the real environment, so it stays DYN.
// Marks, under an env key no shell name can spell, a name set only on a path that may not have run.
export const MAYBE = '\0maybe:'
const withDefault = (w: W, ctx: Ctx, p: Node, name: string): Val | undefined => {
  const exp = one(p, 'Exp')
  const known = isPlainDefault(p) && !ctx.scope.env.has(MAYBE + name) ? heldBy(ctx, name) : DYN
  const op = rawOp(exp)
  const colon = op.startsWith(':')
  // An argument that reads as empty may be unset, which only the colon forms treat alike.
  const unsure = op.endsWith('?') || (!colon && POSITIONAL.test(name))
  if (known.includes(DYN) || (known === '' && unsure)) {
    return undefined
  }
  if (known !== '' || !colon) {
    return known.length > 0 && splits(known, ctx.scope.env.get('IFS'))
      ? undefined
      : { ...lit(known), empty: known === '' }
  }
  const d = word(w, ctx, one(exp, 'Word') ?? {})
  const { text, subst, fields } = d
  // No default at all, or one that itself vanishes; `''` keeps an empty word.
  const empty = d.empty === true || d.raw === ''
  return { text, expands: true, subst, splits: d.splits, fields, empty }
}
const GLOB = /[*?[{]/u
export const literalOf = (n: Node | undefined) => {
  const parts = many(n, 'Parts')
  return parts.length === 1 && parts[0]?.Type === 'Lit' ? str(parts[0], 'Value') : undefined
}
// The calls of a chain joined by `;` and `&&`, or undefined when anything else is in it.
const chainCalls = (stmts: Node[]): Node[] | undefined => {
  const out: Node[] = []
  for (const s of stmts) {
    const cmd = one(s, 'Cmd')
    if (many(s, 'Redirs').length > 0 || s.Background === true || s.Negated === true) {
      return undefined
    }
    if (cmd?.Type === 'CallExpr') {
      out.push(cmd)
    } else if (cmd?.Type === 'BinaryCmd' && opName(cmd) === '&&') {
      const sub = chainCalls([one(cmd, 'X'), one(cmd, 'Y')].filter((x) => x !== undefined))
      if (!sub) {
        return undefined
      }
      out.push(...sub)
    } else {
      return undefined
    }
  }
  return out
}
// The declared names a `$(...)` value depends on: part of a kept walk's key.
export const shadowedPrinters = (w: W) => PRINTERS.filter((name) => w.declared?.has(name))
// A function or alias of the name runs instead of the program.
const shadows = (w: W, ctx: Ctx) => (name: string) =>
  w.declared?.has(name) === true ||
  ctx.scope.env.has(UNREAD) ||
  ctx.scope.funcs.has(name) ||
  ctx.scope.aliases.has(name) ||
  w.script.env?.functions.has(name) === true ||
  w.script.env?.aliases.has(name) === true
// `cd PATH && pwd`: the directory a chain of one-operand cds then a plain pwd reaches.
const cdPwdValue = (w: W, ctx: Ctx, stmts: Node[]): { value?: string; walked: boolean } => {
  const calls = chainCalls(stmts)
  const last = calls?.pop()
  if (!(calls?.length && last)) {
    return { walked: false }
  }
  const [pwd, ...flags] = many(last, 'Args').map(literalOf)
  const plainCd = (c: Node) => {
    const [name, ...args] = many(c, 'Args')
    const ended = literalOf(args[0]) === '--'
    const [arg, ...rest] = ended ? args.slice(1) : args
    return (
      literalOf(name) === 'cd' &&
      arg !== undefined &&
      rest.length === 0 &&
      (ended || !isCdFlag(literalOf(arg)))
    )
  }
  if (
    ['cd', 'pwd'].some(shadows(w, ctx)) ||
    pwd !== 'pwd' ||
    !flags.every((f) => f === '-P' || f === '-L') ||
    !calls.every(plainCd)
  ) {
    return { walked: false }
  }
  const inner = substCtx(ctx)
  w.stmts(inner, stmts)
  const cwd = inner.scope.cwd
  const value = cwd?.includes(DYN) === false ? cwd : undefined
  const followed = value && flags.at(-1) === '-P' ? w.real(value) : undefined
  return { value: followed ?? value, walked: true }
}
// `cat <<EOF` and `cat <<<TEXT`.
const printsInput = (stmt: Node) => {
  const words = many(one(stmt, 'Cmd'), 'Args')
  const [input, ...rest] = many(stmt, 'Redirs')
  return (
    words.length === 1 &&
    literalOf(words[0]) === 'cat' &&
    input !== undefined &&
    rest.length === 0 &&
    ['<<', '<<<'].includes(opName(input))
  )
}
const cmdSubst = (w: W, ctx: Ctx, p: Node, quoted: boolean): Val => {
  const stmts = many(p, 'Stmts')
  const pwd = cdPwdValue(w, ctx, stmts)
  if (pwd.walked) {
    // The chain was walked to find its directory: walking it again would run its substitutions twice.
    return { text: pwd.value ?? DYN, expands: true, subst: true }
  }
  // `${ CMD; }` and `${| CMD; }` run in this shell.
  const inner =
    p.TempFile === true || p.ReplyVar === true
      ? { ...substCtx(ctx), scope: ctx.scope }
      : substCtx(ctx)
  const [only] = stmts
  if (
    !only ||
    stmts.length > 1 ||
    one(only, 'Cmd')?.Type !== 'CallExpr' ||
    (many(only, 'Redirs').length > 0 && !printsInput(only))
  ) {
    w.stmts(inner, stmts)
    return dyn(true)
  }
  const call = w.stmt(inner, only)
  const given = call && !printsInput(only) ? w.opts.known?.(call) : undefined
  if (given !== undefined) {
    return { text: given, expands: true, subst: true }
  }
  const text = (call && substValue(call, { shadowed: shadows(w, ctx), real: w.real })) ?? DYN
  const ifs = ctx.scope.env.get('IFS')
  if (!quoted && splits(text, ifs)) {
    return { ...dyn(true), splits: true, fields: knownFields(text, ifs) }
  }
  if (!quoted && globs(text)) {
    return dyn(true)
  }
  return { text, expands: true, subst: true, empty: !quoted && text === '' }
}
const partValue = (w: W, ctx: Ctx, p: Node, at: { quoted: boolean; lead: boolean }): Val => {
  const { quoted, lead } = at
  switch (p.Type) {
    case 'Lit': {
      const raw = str(p, 'Value') ?? ''
      // Every unescape below needs a backslash; a regex replace is far slower under frozen prototypes.
      const esc = raw.includes('\\')
      const v = esc ? raw.replace(LINE_CONT, '$1') : raw
      if (quoted) {
        return lit(esc ? v.replace(QUOTED_ESC, '$1') : v)
      }
      if (mayBraceExpand(v)) {
        return { ...dyn(false), splits: true }
      }
      const bare = esc ? v.replace(BARE_ESC, '$1') : v
      return lit(lead ? leadTilde(w, ctx, v, bare) : bare)
    }
    case 'SglQuoted':
      return lit(
        p.Dollar === true ? cutAtNul(ansiC(str(p, 'Value') ?? '')) : (str(p, 'Value') ?? ''),
      )
    case 'DblQuoted':
      return joined(
        many(p, 'Parts').map((q) => partValue(w, ctx, q, { quoted: true, lead: false })),
      )
    case 'ParamExp':
      return param(w, ctx, p, quoted)
    case 'CmdSubst':
      return cmdSubst(w, ctx, p, quoted)
    case 'ProcSubst':
      w.stmts(substCtx(ctx), many(p, 'Stmts'))
      return dyn(true)
    default:
      if (p.Type === 'ArithmExp') {
        evaluatedArithm(w, ctx, p)
      }
      anyIn(w, ctx, p)
      return dyn(false)
  }
}
// The script a word holds when a shell runs it, and where it sits when its bytes are the script's own.
const pieceOf = (parts: Node[], v: Val, r: ReturnType<typeof range>): Piece => {
  const [only] = parts
  const inside = r.start === undefined ? undefined : r.start + 1
  if (parts.length === 1 && only?.Type === 'SglQuoted' && only.Dollar !== true) {
    return { text: str(only, 'Value') ?? '', base: inside }
  }
  if (parts.length === 1 && only?.Type === 'DblQuoted') {
    const text = r.raw.slice(1, -1)
    // A word holding a variable hands the shell the value it holds, not the source bytes: it has no base.
    const escaped = text.includes('\\')
    const shown = escaped ? text.replace(LINE_CONT, '$1').replace(QUOTED_ESC, '$1') : text
    return v.expands && !v.text.includes(DYN)
      ? { text: v.text, base: undefined }
      : { text: shown, base: escaped ? undefined : inside }
  }
  if (parts.every((p) => p.Type === 'Lit') && !r.raw.includes('\\')) {
    return { text: r.raw, base: r.start }
  }
  return { text: v.text.includes(DYN) ? r.raw : v.text, base: undefined }
}
export const word = (w: W, ctx: Ctx, n: Node): Word => {
  const parts = many(n, 'Parts')
  // A loop, not map: Array.prototype.map leaves its fast path under frozen prototypes.
  const vals: Val[] = []
  for (let i = 0; i < parts.length; i++) {
    vals.push(partValue(w, ctx, parts[i] as Node, { quoted: false, lead: i === 0 }))
  }
  const joinedVal = joined(vals)
  // A brace list may span quoted parts (`{"git",push}`): only the unquoted text counts, every other part stands in as a letter.
  const braced = mayBraceExpand(
    parts.map((p) => (p.Type === 'Lit' ? (str(p, 'Value') ?? '') : 'x')).join(''),
  )
  const read = joinedVal.text.includes(UNKNOWN_MARK)
    ? { ...joinedVal, text: unmarked(joinedVal.text), expands: true }
    : joinedVal
  const v = braced ? { ...read, text: DYN, expands: true, splits: true, fields: undefined } : read
  const r = range(ctx, n)
  return {
    ...v,
    empty: v.empty === true || undefined,
    value: v.text.includes(DYN) ? undefined : v.text,
    start: r.start,
    end: r.end,
    raw: r.raw,
    script: pieceOf(parts, v, r),
  }
}

// Stands for an unknown value in a text handed to a parser, which would drop a NUL.
export const UNKNOWN_MARK = '\uE000'
const unmarked = (text: string) => text.replaceAll(UNKNOWN_MARK, DYN)
// In an unquoted heredoc a backslash escapes only these; quotes are literal.
const HEREDOC_ESC = /\\([$`\\\n])/gu
const QUOTED_DELIMITER = /['"\\]/u
const heredocText = (w: W, ctx: Ctx, hdoc: Node) => {
  let text = ''
  for (const p of many(hdoc, 'Parts')) {
    text +=
      p.Type === 'Lit'
        ? (str(p, 'Value') ?? '').replace(HEREDOC_ESC, (_, c: string) => (c === '\n' ? '' : c))
        : partValue(w, ctx, p, { quoted: true, lead: false }).text
  }
  return text
}
const heredocBody = (w: W, ctx: Ctx, hdoc: Node, delim: Word | undefined): Piece => {
  const r = range(ctx, hdoc)
  const end = delim?.text ?? ''
  const raw = r.raw.endsWith(end) ? r.raw.slice(0, -end.length || undefined) : r.raw
  if (QUOTED_DELIMITER.test((delim?.raw ?? '').replace(LINE_CONT, '$1'))) {
    anyIn(w, ctx, hdoc)
    return { text: unmarked(raw), base: r.start }
  }
  const text = unmarked(heredocText(w, ctx, hdoc))
  return { text, base: text === raw ? r.start : undefined }
}
export const redirect = (w: W, ctx: Ctx, n: Node): Redirect => {
  const op = opName(n)
  const target = one(n, 'Word')
  const word_ = target ? word(w, ctx, target) : undefined
  const fd = str(one(n, 'N'), 'Value')
  // `{A}>file` sets A to the descriptor the shell picks.
  if (fd?.startsWith('{')) {
    forget(ctx, fd.slice(1, -1))
  }
  const hdoc = one(n, 'Hdoc')
  let body: Piece | undefined
  if (op === '<<<') {
    body = word_?.script
  } else if (hdoc) {
    body = heredocBody(w, ctx, hdoc, word_)
  } else if (op === '<<' || op === '<<-') {
    body = { text: '', base: undefined }
  }
  return { op, fd, target: word_, body }
}
// With no command word the assignments bind in order, each visible to the next: `A=1 B=$A` sets B to 1.
// The elements of `a=(x y)` when every one is a plain written-out word.
const literalItems = (w: W, ctx: Ctx, a: Node) => {
  const words = many(one(a, 'Array'), 'Elems').map((e) => {
    const v = one(e, 'Value')
    const indexed = one(e, 'Index') !== undefined
    if (indexed) {
      anyIn(w, ctx, e)
    }
    return v && !indexed ? word(w, ctx, v) : undefined
  })
  return words.every((x) => x?.value !== undefined && !x.splits && !GLOB.test(x.raw))
    ? words.flatMap((x) => (x?.empty ? [] : [x?.value ?? '']))
    : undefined
}
const DECLARED_NAME = /^[A-Za-z_]\w*$/u
const NAME_PART = /^\w*$/u
const NAME_TAIL = /(?:\[.*\])?\+?$/u
const APPENDS = /(?:\]|\+)$/u
const LOOKS_UP_ONLY = /^-\w*[fFp]/u
// A declaration's word read only once expanded (`"A=2"`): it binds into `bound`, and a computed name leaves
// every name it could spell unknown.
export const declaredWord = (ctx: Ctx, text: string, bound: Map<string, string>) => {
  if (text.startsWith('-') || text.startsWith('+')) {
    return
  }
  const eq = text.indexOf('=')
  const target = eq < 0 ? text : text.slice(0, eq)
  const name = target.replace(NAME_TAIL, '')
  if (!name.includes(DYN)) {
    if (eq >= 0 && DECLARED_NAME.test(name)) {
      bound.set(name, APPENDS.test(target) ? DYN : text.slice(eq + 1))
    }
    return
  }
  const parts = name.split(DYN)
  if (!parts.every((p) => NAME_PART.test(p))) {
    return
  }
  const spelled = new RegExp(`^${parts.join('\\w*')}$`, 'u')
  for (const k of [...ctx.scope.env.keys(), ...bound.keys()]) {
    if (DECLARED_NAME.test(k) && spelled.test(k)) {
      forget(ctx, k)
      if (bound.has(k)) {
        bound.set(k, DYN)
      }
    }
  }
}
// Binds what a declaration's word assigns; true for a flag after which its words assign nothing
// (`declare -p "$v"`, `export -f "$f"`).
const nakedWord = (w: W, ctx: Ctx, value: Node, bound: Map<string, string> | undefined) => {
  const { text } = word(w, ctx, value)
  const lookup = LOOKS_UP_ONLY.test(text)
  if (!lookup && bound) {
    declaredWord(ctx, text, bound)
  }
  return lookup
}
// The value one assignment gives its name; an array's elements are kept in the scope.
const assigned = (w: W, ctx: Ctx, a: Node, name: string) => {
  // `a+=(...)` extends an array already known.
  const before = a.Append === true && !one(a, 'Index') ? ctx.scope.arrays?.get(name) : []
  ctx.scope.arrays?.delete(name)
  const arrayWalked = one(a, 'Array') !== undefined && before !== undefined
  const items = arrayWalked ? literalItems(w, ctx, a) : undefined
  if (before && items) {
    ctx.scope.arrays ??= trackedMap('arrays')
    ctx.scope.arrays.set(name, [...before, ...items])
    return DYN
  }
  if (a.Append === true || one(a, 'Array') || one(a, 'Index')) {
    evaluated(w, ctx, one(a, 'Index'))
    // A literal-array attempt walked the elements already.
    anyIn(w, ctx, arrayWalked ? one(a, 'Index') : a)
    return DYN
  }
  const value = one(a, 'Value')
  return value ? word(w, ctx, value).text : ''
}
export const assignsOf = (w: W, ctx: Ctx, nodes: Node[], inOrder = false) => {
  const bound = new Map<string, string>()
  let lookup = false
  for (const a of nodes) {
    const name = str(one(a, 'Name'), 'Value')
    const value = one(a, 'Value')
    if (name === undefined || a.Naked === true) {
      // `export $(git push)`: a naked argument is a word the shell expands, so its substitutions run.
      if (name === undefined && value) {
        lookup = nakedWord(w, ctx, value, lookup ? undefined : bound) || lookup
      }
      continue
    }
    bound.set(name, assigned(w, ctx, a, name))
    if (inOrder) {
      ctx.scope.env.set(name, bound.get(name) ?? '')
    }
  }
  return bound
}

export const ZSH_PREFIXES = new Set(['noglob', 'nocorrect'])
const DASHES = /^--?$/u
const pastAssigns = (words: Word[], from: number, assigns: Map<string, string>) => {
  let i = from
  for (let a = ASSIGN_WORD.exec(words[i]?.text ?? ''); a && i + 1 < words.length; ) {
    assigns.set(a.groups?.name ?? '', a.groups?.value ?? DYN)
    i += 1
    a = ASSIGN_WORD.exec(words[i]?.text ?? '')
  }
  return i
}
export const peel = (words: Word[]) => {
  const wrappers: Wrapper[] = []
  const assigns = new Map<string, string>()
  let i = 0
  while (i < words.length) {
    const name = nameOf(words[i])
    // `--` and zsh's `-` stand before a command (`time -- CMD`), as zsh's noglob and nocorrect do.
    const prefix = ZSH_PREFIXES.has(name)
    if (i + 1 < words.length && (prefix || (i === 0 && DASHES.test(words[i]?.raw ?? '')))) {
      if (prefix) {
        wrappers.push({ name, words: words.slice(i, i + 1) })
      }
      // `time -- A=1 cmd`: the words after it still assign.
      i = prefix ? i + 1 : pastAssigns(words, i + 1, assigns)
      continue
    }
    const spec = WRAPPERS.get(name)
    if (!spec || (name === 'command' && looksUp(words.slice(i + 1)))) {
      break
    }
    const env = name === 'env' ? assigns : undefined
    const j = commandAt(words, i, spec, env)
    // env runs its split string, read with env's own options, and none of the words after it on their own.
    if (j < 0 || j >= words.length || (env && envSplitAt(words.slice(i + 1, j)) >= 0)) {
      break
    }
    wrappers.push({ name, words: words.slice(i, j) })
    i = j
  }
  return { wrappers, argv: words.slice(i), assigns }
}
