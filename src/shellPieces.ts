// What a call feeds the next stage of a pipeline, and how a shell call reads its script.
import { ansiC, beforeStop } from './ansi.ts'
import { argsOf } from './positionals.ts'
import { wrapperCwd } from './runners.ts'
import { noteListed, peek, trackedMap } from './scopeReads.ts'
import { onStdin, readsStdin, SHELLS, shellFlags, stdinRedirect } from './shellCall.ts'
import {
  type Call,
  DYN,
  type Piece,
  type Redirect,
  type ToolRule,
  type Word,
  type Wrapper,
} from './shellNodes.ts'
import { type Ctx, nameOf } from './shellWords.ts'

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
      out += ansiC(format.slice(last, m.index))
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
    return out + ansiC(format.slice(last))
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
const unworked = (words: string[]) => {
  const [format = ''] = words
  const bare = format.replaceAll('%%', '')
  return HARD_PRECISION.test(bare) || (bare.includes('.') && words.some((w) => NOT_ASCII.test(w)))
}
// echo reads flags only from its leading words.
const split = (call: Call) => {
  const args = call.argv.slice(1)
  let n = 0
  while (call.name === 'echo' && ECHO_FLAG.test(args[n]?.value ?? '')) {
    n += 1
  }
  const ends = call.name === 'printf' && args[0]?.value === '--'
  return { flags: args.slice(0, n), words: args.slice(ends ? 1 : n) }
}
// What an echo or printf with written-out words prints, escapes decoded as the shell would.
const literalOutput = (call: Call): Piece | undefined => {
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
// The redirect a command reads stdin from: its own last one, else the nearest compound's.
export const stdinOf = (own: Redirect[], ctx: Ctx) => own.findLast(onStdin) ?? ctx.input
export const output = (call: Call): Piece | undefined => {
  if (call.name !== 'echo' && call.name !== 'printf') {
    return call.name === 'cat' && call.argv.length === 1 ? stdinRedirect(call)?.body : undefined
  }
  const { flags, words: args } = split(call)
  const [only] = args
  // `printf -v NAME` writes the variable, not stdout.
  if (call.name === 'printf' && args[0]?.value === '-v') {
    return { text: '', base: undefined }
  }
  const raw =
    args.length === 1 && only
      ? only.script
      : { text: args.map((a) => a.script.text).join(' '), base: undefined }
  // Keep the command's own bytes (and their positions) when decoding changes nothing.
  const literal = literalOutput(call)
  if (call.name === 'printf' && unworked(args.map((a) => a.value ?? DYN))) {
    return { text: DYN, base: undefined }
  }
  const piece = literal && literal.text !== raw.text ? literal : raw
  const stops =
    flags.some((a) => a.value?.includes('e') === true) && beforeStop(raw.text) !== undefined
  return call.name === 'printf' || stops || flags.some((a) => a.value?.includes('n') === true)
    ? piece
    : { ...piece, text: `${piece.text}\n` }
}
// A shell that takes its script from a pipe (`cmd | sh`, `| bash -s`) whose producer is no echo, printf or heredoc cat.
export const shellFromPipe = (call: Call, own: Redirect[], ctx: Ctx) => {
  const args = call.argv.slice(1)
  const { i, dashC, dashS } = shellFlags(args)
  const fedByPipe = (ctx.pipes.at(-1)?.stage ?? 0) > 0
  return (
    fedByPipe &&
    (readsStdin(call, args) ||
      (SHELLS.has(call.name) && !dashC && (dashS || i >= args.length || args[i]?.value === '-'))) &&
    !stdinOf(own, ctx)
  )
}
export const readsScript = (call: Call) => {
  const args = call.argv.slice(1)
  const { i, dashC, dashS } = shellFlags(args)
  return SHELLS.has(call.name) && !dashC && (dashS || i >= args.length || args[i]?.value === '-')
}
// A shell reading its script from a redirect whose source only the run knows (`sh < <(echo x)`, `sh <&3`).
export const shellFromRedirect = (call: Call, input: Redirect | undefined) =>
  readsScript(call) &&
  input !== undefined &&
  !input.body &&
  !(input.op === '<' && input.target?.value !== undefined)
export const scriptRuns = (call: Call) => {
  if (call.name === 'source' || call.name === '.') {
    return 'source'
  }
  return SHELLS.has(call.name) || call.argv[0]?.value?.includes('/') === true
    ? 'program'
    : undefined
}
const STDIN_OPERAND = /^(?:-|\/dev\/stdin|\/dev\/fd\/0|\/proc\/self\/fd\/0)$/u
// The words a script's call hands it: after the name of a program run by path, after a shell's script operand
// (`bash x.sh A B`), and from the first operand under -s, which names no script.
export const scriptArgs = (call: Call) => {
  if (!SHELLS.has(call.name)) {
    return call.argv.slice(1)
  }
  const args = call.argv.slice(1)
  const { i, dashC, dashS } = shellFlags(args)
  const bare = !dashC && dashS && !STDIN_OPERAND.test(args[i]?.value ?? '')
  return args.slice(bare ? i : i + 1)
}
const UNQUOTED_GLOB = /^[^'"\\]*[*?[][^'"\\]*$/u
// $0 and $1.. of a `-c` text or a script on stdin. A word the run supplies (xargs, `{}`) or an unknown or globbed
// one can shift every parameter, so then none is known.
export const shellParams = (call: Call) => {
  const words = scriptArgs(call)
  const { dashC } = shellFlags(call.argv.slice(1))
  const rest = dashC ? words.slice(1) : words
  const known =
    !call.stdinArgs &&
    rest.every(
      (a) => a.value !== undefined && !a.value.includes('{}') && !UNQUOTED_GLOB.test(a.raw),
    )
  return {
    zero: dashC && words[0] ? (words[0].value ?? DYN) : undefined,
    positional: known ? rest.map((a) => a.value as string) : undefined,
  }
}
const prints = (call: Call) =>
  (call.name === 'echo' || call.name === 'printf') && literalOutput(call) !== undefined
const stageOutput = (call: Call) =>
  (call.name === 'echo' || call.name === 'printf') && !literalOutput(call)
    ? undefined
    : output(call)
// What a pipeline stage feeds the next. A compound stage writes what all its calls write: none unless one call
// alone makes it up, or every one is a written-out echo or printf whose stdout stays in the pipe.
export const feedOf = (call: Call | undefined, stage: Call[]): Piece | undefined => {
  const [first] = stage
  if (call || stage.length === 1) {
    const only = call ?? first
    return only && stageOutput(only)
  }
  const joinable = stage.every(
    (c) => prints(c) && !c.redirects.some((r) => r.op.includes('>') && (r.fd ?? '1') === '1'),
  )
  return first && joinable
    ? { text: stage.map((c) => output(c)?.text ?? '').join(''), base: undefined }
    : undefined
}
// The shell a nested script runs in. A child process gets the exported names only and starts in cwd (`env -C`
// moves it); the call's prefix assignments reach it. A script read by path knows its own name (`$(dirname "$0")`
// resolves) and takes the call's words as $1.. ; a sourced file keeps its caller's $0, and its parameters unless
// it is given words.
export const bindScope = (
  scope: Ctx['scope'],
  parent: Ctx['scope'],
  o: {
    sameShell: boolean
    cwd: string | undefined
    assigns: Map<string, string> | undefined
    file: string | undefined
    runs: 'program' | 'source' | undefined
    args: Word[] | undefined
  },
) => {
  if (!o.sameShell) {
    scope.env = trackedMap('env', exportedEnv(parent))
    scope.cwd = o.cwd
    scope.noclobber = undefined
  }
  for (const [k, v] of o.assigns ?? []) {
    scope.env.set(k, v)
  }
  if (o.file !== undefined && o.runs !== undefined) {
    if (o.runs === 'program') {
      scope.env.set('0', o.file)
      scope.positional = o.args && argsOf(o.args, parent.positional)
    } else {
      // The words after `source` are the file, then its parameters.
      const words = o.args?.slice(o.args[0]?.value === '--' ? 2 : 1)
      if (words?.length) {
        scope.positional = argsOf(words, parent.positional)
      }
    }
    scope.env.set('BASH_SOURCE', o.file)
  }
}

const GIT_PROGRAM = /^git-(?<verb>[a-z][a-z-]*)$/u
// git's own programs (`git-reset`) are git run with the verb, so every rule on the verb applies.
export const gitProgramSpelled = (argv: Word[]): Word[] => {
  const dash = GIT_PROGRAM.exec(nameOf(argv[0]))?.groups?.verb
  const [first] = argv
  return dash !== undefined && first
    ? [
        { ...first, text: 'git', value: 'git', raw: 'git' },
        { ...first, text: dash, value: dash, raw: dash, start: undefined, end: undefined },
        ...argv.slice(1),
      ]
    : argv
}

// A long script sets hundreds of variables and exports a few, and every call takes a copy: walk the smaller side.
export const exportedEnv = ({ env, exported }: Ctx['scope']): [string, string][] => {
  const small = exported.size < env.size
  const listed = small
    ? [...exported].flatMap((k) => {
        const v = peek(env, k)
        return v === undefined ? [] : [[k, v] as [string, string]]
      })
    : [...env].filter(([k]) => exported.has(k))
  // One name has no order to depend on.
  if (listed.length > 1) {
    noteListed(!small)
  }
  return listed
}
// Consecutive calls of one scope whose environment did not change share one Map (read-only to consumers).
const lastEnv = new WeakMap<Ctx['scope'], Map<string, string>>()
const envOf = (scope: Ctx['scope'], assigns: Map<string, string>) => {
  const next = new Map([...exportedEnv(scope), ...assigns])
  const last = lastEnv.get(scope)
  if (
    last !== undefined &&
    last.size === next.size &&
    [...next].every(([k, v]) => last.get(k) === v)
  ) {
    return last
  }
  lastEnv.set(scope, next)
  return next
}
export const callOf = (
  ctx: Ctx,
  {
    argv,
    wrappers,
    tools,
  }: { argv: Word[]; wrappers: Wrapper[]; tools?: readonly ToolRule[] | undefined },
  assigns: Map<string, string>,
  r: { start: number | undefined; end: number | undefined },
): Call => {
  const spelled = gitProgramSpelled(argv)
  const name = nameOf(spelled[0])
  return {
    argv: spelled,
    name,
    tool: tools?.find((t) => t.name === name),
    wrappers,
    assigns,
    env: envOf(ctx.scope, assigns),
    redirects: ctx.redirects,
    cwd: wrapperCwd(wrappers, ctx.scope.cwd),
    start: r.start,
    end: r.end,
    subst: ctx.subst,
    loop: ctx.loop,
    bounded: ctx.loop && ctx.bounded === true,
    background: ctx.background,
    nested: ctx.nested,
    opaqueStdin: false,
    fed: ctx.stdin,
    stdinArgs: wrappers.some((x) => x.name === 'xargs') || ctx.outer.includes('xargs'),
    pipes: ctx.pipes,
    via: ctx.via,
    file: ctx.file,
    outer: ctx.outer,
  }
}
