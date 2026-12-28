// Which shell variables reach a child's environment: export, an -x flag on declare, typeset or
// local, and set -a mark them; and which names a function's local keeps to its call.

import { type Call, MAX_CALLS, many, type Node, one, str, type Word } from './shellNodes.ts'
import { type Ctx, cloneScope, range, type Scope, type W, word } from './shellWords.ts'
import type { Walking } from './walkSteps.ts'

const EXPORT_FLAG = /^-\w*x/u
const UNEXPORT_FLAG = /^\+\w*x/u
const NO_EXPORT_FLAG = /^-\w*n/u

const exportsAll = (w: W, ctx: Ctx, n: Node) =>
  ctx.scope.allexport === true ||
  str(one(n, 'Variant'), 'Value') === 'export' ||
  many(n, 'Args').some((a) => {
    const v = one(a, 'Value')
    return (
      a.Naked === true &&
      !one(a, 'Name') &&
      v !== undefined &&
      EXPORT_FLAG.test(word(w, ctx, v).text)
    )
  })

// The assignments a bare assignment or declaration makes, plus the names `export NAME` marks.
const markExported = (w: W, ctx: Ctx, n: Node, assigned: Iterable<string>) => {
  // `export -n` and `+x` take the names out of the environment.
  const isExport = str(one(n, 'Variant'), 'Value') === 'export'
  const unexports = many(n, 'Args').some((a) => {
    const v = one(a, 'Value')
    const flag = a.Naked === true && !one(a, 'Name') && v ? range(ctx, v).raw : ''
    return UNEXPORT_FLAG.test(flag) || (isExport && NO_EXPORT_FLAG.test(flag))
  })
  if (!(unexports || exportsAll(w, ctx, n))) {
    return
  }
  const naked = many(n, 'Args').flatMap((a) => {
    const name = a.Naked === true ? str(one(a, 'Name'), 'Value') : undefined
    return name === undefined ? [] : [name]
  })
  for (const name of [...assigned, ...naked]) {
    if (unexports) {
      ctx.scope.exported.delete(name)
    } else {
      ctx.scope.exported.add(name)
    }
  }
}

// `set -a` / `set -o allexport` turns an option on, `+a` / `+o allexport` turns it off, and the words
// after `--` are positional parameters, not options. The last one named wins; none named leaves it be.
export const setsOption = (
  values: (string | undefined)[],
  letter: 'a' | 'C',
  option: string,
): boolean | undefined => {
  const cluster = new RegExp(`^([-+])\\w*${letter}`, 'u')
  let on: boolean | undefined
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? ''
    if (v === '--') {
      break
    }
    if (v === '-o' || v === '+o') {
      if (values[i + 1] === option) {
        on = v === '-o'
      }
      i += 1
    } else {
      const sign = cluster.exec(v)?.[1]
      on = sign === undefined ? on : sign === '-'
    }
  }
  return on
}

// What each name a running function's local shadows held in the caller, by the shell it runs in.
type Saved = Map<string, { value: string | undefined; exported: boolean }>
const frames = new WeakMap<Scope, Saved>()
const LOCAL_VARIANTS = new Set(['local', 'declare', 'typeset'])
const GLOBAL_FLAG = /^-\w*g/u

// local, and declare or typeset without -g, inside a function keep each name they set to that call.
const shadowLocals = (w: W, ctx: Ctx, n: Node) => {
  const saved = frames.get(ctx.scope)
  const args = many(n, 'Args')
  if (
    !(saved && LOCAL_VARIANTS.has(str(one(n, 'Variant'), 'Value') ?? '')) ||
    args.some((a) => {
      const v = one(a, 'Value')
      return !one(a, 'Name') && v !== undefined && GLOBAL_FLAG.test(word(w, ctx, v).text)
    })
  ) {
    return
  }
  for (const a of args) {
    const name = str(one(a, 'Name'), 'Value')
    if (name !== undefined && !saved.has(name)) {
      saved.set(name, { value: ctx.scope.env.get(name), exported: ctx.scope.exported.has(name) })
      // `local X` starts with no value, whatever the caller's X holds.
      if (a.Naked === true) {
        ctx.scope.env.delete(name)
        ctx.scope.arrays?.delete(name)
      }
    }
  }
}

// Sets the names an assignment or declaration assigns, and marks the ones it exports.
export const bindNames = (w: W, ctx: Ctx, n: Node, assigns: Map<string, string>) => {
  shadowLocals(w, ctx, n)
  for (const [k, v] of assigns) {
    ctx.scope.env.set(k, v)
  }
  markExported(w, ctx, n, assigns.keys())
}

const POSITIONAL_REF = /\$\{?[@*1-9]/u
// The calls a function's definition walk produced, read with no call site: those that name a positional
// parameter are unknowns until a call supplies its words.
// Per walk: a caller may keep one parse of a text, and two walks of it at once would share its nodes.
const definitionsOf = new WeakMap<W, Map<Node, Call[]>>()
const definitionCalls = (w: W) => {
  const known = definitionsOf.get(w) ?? new Map<Node, Call[]>()
  definitionsOf.set(w, known)
  return known
}
// The functions only another function's definition walk has called so far: whether that one runs, and this one
// with it, is known once the walk is done (dropUncalled).
const metIn = new WeakMap<W, Set<Node>>()
const metOf = (w: W) => {
  const known = metIn.get(w) ?? new Set<Node>()
  metIn.set(w, known)
  return known
}
const fromDefinition = new WeakSet<Call>()
export const isDefinitionCall = (c: Call) => fromDefinition.has(c)
// The definitions a later run of the same script declared again, still uncalled when it did.
const earlierIn = new WeakMap<W, (Defined & { own: Call[]; guesses: Call[] })[]>()
const noteDefinition = (w: W, defined: Defined, calls: Call[]) => {
  const { body } = defined
  const own = definitionCalls(w).get(body)
  if (own !== undefined) {
    const earlier = earlierIn.get(w) ?? []
    earlierIn.set(w, earlier)
    earlier.push({ ...defined, own, guesses: metOf(w).has(body) ? guessesOf(w, body) : [] })
    metOf(w).delete(body)
  }
  definitionCalls(w).set(body, calls)
  for (const c of calls) {
    fromDefinition.add(c)
  }
}
const declareNames = (w: W, functions: { name: string }[]) => {
  w.declared ??= new Set()
  for (const { name } of functions) {
    w.declared.add(name)
  }
}
export function* declareFunction(w: W, ctx: Ctx, cmd: Node): Walking {
  const name = str(one(cmd, 'Name'), 'Value') ?? ''
  const body = one(cmd, 'Body')
  if (body) {
    ctx.scope.funcs.set(name, { body, src: ctx.src })
    const { shell, allexport } = ctx.scope
    const defined = {
      name,
      body,
      shell,
      exported: allexport === true,
      typed: ctx.src.base !== undefined,
    }
    const skipped = !walksDefinition(w, defined)
    if (!skipped) {
      const before = w.out.calls.length
      const expanding = new Set([...ctx.expanding, name])
      // The definition runs with no call site, so `$1` is unknown there, never the enclosing script's own argument.
      yield* w.walkStmt(
        { ...ctx, scope: cloneScope(ctx.scope, false), expanding, defining: true },
        body,
      )
      noteDefinition(w, defined, w.out.calls.slice(before))
    }
    definedIn.set(w, [...(definedIn.get(w) ?? []), { ...defined, skipped }])
    declareNames(w, [{ name }])
  }
}
// `exported`: declared under `set -a`, so a child shell has it too. `typed`: it stands in the command's own text, and
// only its definition's calls say where.
type Defined = {
  name: string
  body: Node
  shell: string | undefined
  exported: boolean
  typed: boolean
}
const definedIn = new WeakMap<W, (Defined & { skipped: boolean })[]>()
// What a stretch of a walk declared, for a kept walk of a script file (walkMemo): each function, and where in
// the stretch's calls its definition calls sit (none once a call has retired them).
export type Declared = Defined & {
  // Its definition was not walked: no run had named it.
  skipped: boolean
  calls: number[] | undefined
  met: boolean
}
export const isOpen = (w: W, body: Node) => definitionCalls(w).has(body) && !metOf(w).has(body)
export const declaredCount = (w: W) => definedIn.get(w)?.length ?? 0
export const declaredSince = (w: W, from: number, calls: Call[]): Declared[] => {
  const at = new Map(calls.map((c, i) => [c, i]))
  return (definedIn.get(w) ?? []).slice(from).map((d) => ({
    ...d,
    calls: definitionCalls(w)
      .get(d.body)
      ?.flatMap((c) => at.get(c) ?? []),
    met: metOf(w).has(d.body),
  }))
}
export const redeclare = (w: W, declared: Declared[], calls: Call[]) => {
  for (const d of declared) {
    const { body, calls: own, met } = d
    if (own === undefined) {
      definitionCalls(w).delete(body)
    } else {
      noteDefinition(
        w,
        d,
        own.flatMap((i) => calls[i] ?? []),
      )
      if (met) {
        metOf(w).add(body)
      }
    }
  }
  definedIn.set(w, [...(definedIn.get(w) ?? []), ...declared])
  declareNames(w, declared)
}
const FUNCTION_FLAG = /^-[a-zA-Z]*f/u
const NOT_NAME = /[^\w.:-]+/u
const SETS_FUNCTION_ATTRS = new Set(['export', 'declare', 'typeset', 'readonly', 'local'])
// A run reaches a function the walk cannot see through a name only the run knows, eval, a script it
// cannot read, or an exported function a child shell calls.
const mayRunAnyFunction = (c: Call) =>
  (c.argv.length > 0 && c.argv[0]?.value === undefined) ||
  c.name === 'eval' ||
  ((c.name === 'source' || c.name === '.') && c.argv[1]?.value === undefined) ||
  (SETS_FUNCTION_ATTRS.has(c.name) && c.argv.some((a) => FUNCTION_FLAG.test(a.raw)))
// Functions the shell itself calls (bash's not-found handler, zsh's hook functions and TRAP handlers).
const HOOK_FUNCTION =
  /^(?:command_not_found_handl[er]|precmd|preexec|chpwd|periodic|zshaddhistory|zshexit|TRAP[A-Z0-9]+)$/u
// Where each such call stands, by its argv, which a replayed call shares.
const shellAt = new WeakMap<Word[], string | undefined>()
// Calls the walk followed into the function they name, by argv.
const followed = new WeakSet<Word[]>()
export const noteFollowed = (c: Call) => followed.add(c.argv)
export const noteUnread = (ctx: Ctx, c: Call) => {
  if (mayRunAnyFunction(c)) {
    shellAt.set(c.argv, ctx.scope.shell)
  }
}
// One quoted word that ends in a written-out file name can only name a function that ends so.
const QUOTED_TAIL = /^"[^"@]*(?<tail>\/[\w.-]+)"$/u
const mayRun = (c: Call) => {
  const [first] = c.argv
  const tail =
    first && first.value === undefined ? QUOTED_TAIL.exec(first.raw)?.groups?.tail : undefined
  const anywhere = !shellAt.has(c.argv)
  const shell = shellAt.get(c.argv)
  return (d: Defined) =>
    (anywhere || d.exported || d.shell === shell) && (tail === undefined || d.name.endsWith(tail))
}
// The names `export -f` hands to children, held by the declaration's argv, which a replayed call shares. An
// absent name is one only the run knows.
const exportedFunctions = new WeakMap<Word[], (string | undefined)[]>()
export const noteExportedFunctions = (w: W, ctx: Ctx, n: Node, call: Call | undefined) => {
  const variant = str(one(n, 'Variant'), 'Value') ?? ''
  const args = many(n, 'Args')
  const flags = args.map((a) => {
    const v = one(a, 'Value')
    return a.Naked === true && !one(a, 'Name') && v ? range(ctx, v).raw : ''
  })
  const has = (flag: RegExp) => flags.some((f) => flag.test(f))
  if (call && has(FUNCTION_FLAG) && (variant === 'export' || has(EXPORT_FLAG))) {
    exportedFunctions.set(
      call.argv,
      args.flatMap((a) => {
        const v = one(a, 'Value')
        const name = str(one(a, 'Name'), 'Value') ?? (v && word(w, ctx, v).value)
        return name?.startsWith('-') ? [] : [name]
      }),
    )
  }
}
// The calls of a definition walk that name a positional parameter.
const guessesOf = (w: W, body: Node) =>
  (definitionCalls(w).get(body) ?? []).filter((c) => c.argv.some((a) => POSITIONAL_REF.test(a.raw)))
// Builtins that run none of their words: they print them, test them or take them as names to read into.
const INERT = new Set(['echo', 'printf', '[', 'test', 'read'])
const SAME_SHELL_TEXT = new Set(['.', 'source', 'eval'])
const STD_FD = /^[12]$/u
const HIGH_FD = /^(?:[3-9]|\d{2,})$/u
const INPUT_OPS = new Set(['<', '<<', '<<-', '<<<'])
// Arithmetic in an array subscript runs a substitution even where the word is quoted.
const SUBSCRIPT_RUNS = /\[.*(?:\$\(|`)/su
// True unless what the call prints can be read back as code: piped, captured or sent to a file.
const printsAway = (c: Call) =>
  c.pipes.length === 0 &&
  !c.subst &&
  c.redirects.every(
    (r) =>
      INPUT_OPS.has(r.op) ||
      (r.op === '>&' && STD_FD.test(r.target?.value ?? '')) ||
      r.target?.value === '/dev/null',
  )
// Which calls' words name no function they may run. A name the script or session redefines is not the builtin.
const inertIn = (w: W) => {
  const { calls } = w.out
  const { env } = w.script
  // `exec >file` sends what every later call prints there; a sourced or eval'd text does not carry its caller's redirect.
  const redirected = calls.some(
    (c) =>
      (SAME_SHELL_TEXT.has(c.name) && !printsAway(c)) ||
      // A descriptor past 2 takes nothing printed unless a later dup, which is no `printsAway`, points there.
      (c.name === 'exec' &&
        c.argv.length === 1 &&
        !printsAway({ ...c, redirects: c.redirects.filter((r) => !HIGH_FD.test(r.fd ?? '')) })),
  )
  // The words `alias` is given, read once.
  const aliases = calls.flatMap((c) => (c.name === 'alias' ? c.argv.slice(1) : []))
  const aliased = (name: string) =>
    aliases.some((a) => a.value === undefined || a.value.startsWith(`${name}=`))
  return (c: Call) => {
    const { name, argv } = c
    if (redirected || !INERT.has(name) || argv[0]?.value !== name || !printsAway(c)) {
      return false
    }
    if (
      w.declared?.has(name) ||
      env?.functions.has(name) ||
      env?.aliases.has(name) ||
      aliased(name)
    ) {
      return false
    }
    const args = argv.slice(1)
    if (name === 'echo') {
      return true
    }
    // `printf -v` binds a variable the script may then run.
    if (name === 'printf') {
      return args[0]?.value !== undefined && !args[0].value.startsWith('-v')
    }
    return !args.some((a) => SUBSCRIPT_RUNS.test(a.raw))
  }
}
// A variable's name in `$x`, `${x…}` or `$((x+1))` is no word the shell can run; its value may be. An
// operand stays, cut from its operator. `$$` is consumed first; `${!x}` is not matched.
const EXPANSION =
  /\$\$|\$\(\([\w\s+*/%<>=!&|^~?:,$-]*\)\)|\$\{#?[A-Za-z_]\w*[:=?+-]*|\$[A-Za-z_]\w*/gu
// Quoting or an escape can make the `$` literal text, so such a word is read whole.
const QUOTED = /['\\]/u
// Builtins that keep or run a word as code, which no unread value marks otherwise.
const TAKES_CODE = new Set(
  'alias bind builtin command compgen complete coproc enable eval fc mapfile readarray source . trap'.split(
    ' ',
  ),
)
const namesIn = (c: Call): string[] => {
  const whole = TAKES_CODE.has(c.name)
  return c.argv.flatMap(({ raw, value }) =>
    (whole || QUOTED.test(raw) ? raw : `${raw.replace(EXPANSION, ' ')} ${value ?? ''}`).split(
      NOT_NAME,
    ),
  )
}
// A function no call that runs names never runs, so the calls its definition walk guessed go. What
// only such a function's own calls name, or could run by an unread name, does not run either.
const uncalled = (w: W): Iterable<Call> => {
  const { calls } = w.out
  const exported = new Set(calls.flatMap((c) => exportedFunctions.get(c.argv) ?? []))
  const open = [
    ...(definedIn.get(w) ?? []).flatMap((d) => {
      const own = definitionCalls(w).get(d.body)
      return own ? [{ ...d, own }] : []
    }),
    ...(earlierIn.get(w) ?? []),
  ].filter(
    ({ name }) => !(HOOK_FUNCTION.test(name) || exported.has(name) || exported.has(undefined)),
  )
  // How many definitions not known to run hold each call: one held by none runs.
  const held = new Map<Call, number>()
  for (const { own } of open) {
    for (const c of own) {
      held.set(c, (held.get(c) ?? 0) + 1)
    }
  }
  // A call already released is not released again: a function's own unreadable call may run that function.
  const release = (own: Call[]) =>
    own.filter((c) => {
      const left = (held.get(c) ?? 0) - 1
      if (left > 0) {
        held.set(c, left)
      }
      return left === 0 && held.delete(c)
    })
  const named = new Map<string, Call[]>()
  for (const { name, own } of open) {
    named.set(name, [...(named.get(name) ?? []), ...own])
  }
  const run = calls.filter((c) => !held.has(c))
  const inert = inertIn(w)
  for (const c of run) {
    if (held.size === 0) {
      return []
    }
    if (mayRunAnyFunction(c)) {
      const runs = mayRun(c)
      run.push(...open.filter(runs).flatMap((d) => release(d.own)))
    }
    for (const token of new Set(inert(c) ? [] : namesIn(c))) {
      run.push(...release(named.get(token) ?? []))
      named.delete(token)
    }
  }
  return held.keys()
}
// Whether a definition is walked where it stands: the command holds it, the shell itself may call it, or an earlier walk found a run of it
// that no call the walk followed shows.
export const walksDefinition = (w: W, { name, exported, typed }: Defined) =>
  typed || exported || w.wanted.has(name) || HOOK_FUNCTION.test(name)
const reachedBy = (c: Call) => {
  const words = followed.has(c.argv) ? c.argv.slice(1) : c.argv
  const named = new Set<string | undefined>([
    ...words.flatMap((a) => a.raw.split(NOT_NAME)),
    ...(exportedFunctions.get(c.argv) ?? []),
  ])
  const runs = mayRunAnyFunction(c) ? mayRun(c) : undefined
  // An absent name is an export of one only the run knows.
  return (d: Defined) => named.has(d.name) || named.has(undefined) || runs?.(d) === true
}
// The skipped functions a finished walk's runs name or may run without a call the walk followed.
export const unwalked = (w: W): Set<string> => {
  const names = new Set<string>()
  let open = (definedIn.get(w) ?? []).filter((d) => d.skipped)
  // A walk cut at the cap is final.
  for (const c of w.out.calls.length >= MAX_CALLS ? [] : w.out.calls) {
    if (open.length === 0) {
      break
    }
    const reached = reachedBy(c)
    open = open.filter((d) => !(reached(d) && names.add(d.name)))
  }
  return names
}
export const dropUncalled = (w: W) => {
  // A walk cut at the cap never reached the calls that could name a function.
  if (w.out.calls.length >= MAX_CALLS) {
    return
  }
  const dead = new Set(uncalled(w))
  const met = [
    ...[...metOf(w)].flatMap((body) => guessesOf(w, body)),
    ...(earlierIn.get(w) ?? []).flatMap((d) => d.guesses),
  ]
  for (const c of met) {
    dead.add(c)
  }
  if (dead.size > 0) {
    w.out.calls.splice(0, w.out.calls.length, ...w.out.calls.filter((c) => !dead.has(c)))
  }
}
// A call that runs the function reads its positional parameters from the call site, which replaces the
// definition's guesses.
export const retireDefinition = (w: W, body: Node, defining: boolean) => {
  if (defining) {
    if (definitionCalls(w).has(body)) {
      metOf(w).add(body)
    }
    return
  }
  const dead = new Set(guessesOf(w, body))
  definitionCalls(w).delete(body)
  metOf(w).delete(body)
  if (dead.size === 0) {
    return
  }
  // Splice each dead call out in place, searching on from the last hit: the array can hold tens of thousands.
  const { calls } = w.out
  let from = 0
  for (const c of dead) {
    let at = calls.indexOf(c, from)
    if (at < 0) {
      at = calls.indexOf(c)
    }
    if (at >= 0) {
      calls.splice(at, 1)
      from = at
    }
  }
}
// A function runs in its caller's shell, and the names its locals shadow come back when it returns.
export function* runFunction(
  w: W,
  ctx: Ctx,
  body: Node,
  positional: string[] | undefined,
): Walking {
  const { scope } = ctx
  const outer = frames.get(scope)
  const saved: Saved = new Map()
  frames.set(scope, saved)
  const callerArgs = scope.positional
  // Absent is unknown.
  scope.positional = positional as string[]
  yield* w.walkStmt({ ...ctx, fdepth: ctx.fdepth + 1 }, body)
  scope.positional = callerArgs
  for (const [local, { value, exported }] of saved) {
    // A local array's elements are not the caller's.
    scope.arrays?.delete(local)
    if (value === undefined) {
      scope.env.delete(local)
    } else {
      scope.env.set(local, value)
    }
    if (exported) {
      scope.exported.add(local)
    } else {
      scope.exported.delete(local)
    }
  }
  if (outer) {
    frames.set(scope, outer)
  } else {
    frames.delete(scope)
  }
}
