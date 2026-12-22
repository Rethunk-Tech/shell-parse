// Which shell variables reach a child's environment: export, an -x flag on declare, typeset or
// local, and set -a mark them; and which names a function's local keeps to its call.

import { type Call, many, type Node, one, str, type Word } from './shellNodes.ts'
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
const fromDefinition = new WeakSet<Call>()
export const isDefinitionCall = (c: Call) => fromDefinition.has(c)
const noteDefinition = (w: W, body: Node, calls: Call[]) => {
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
    const before = w.out.calls.length
    const expanding = new Set([...ctx.expanding, name])
    // The definition runs with no call site, so `$1` is unknown there, never the enclosing script's own argument.
    yield* w.walkStmt(
      { ...ctx, scope: cloneScope(ctx.scope, false), expanding, defining: true },
      body,
    )
    noteDefinition(w, body, w.out.calls.slice(before))
    definedIn.set(w, [...(definedIn.get(w) ?? []), { name, body }])
    declareNames(w, [{ name }])
  }
}
const definedIn = new WeakMap<W, { name: string; body: Node }[]>()
// What a stretch of a walk declared, for a kept walk of a script file (walkMemo): each function, and where in
// the stretch's calls its definition calls sit (none once a call has retired them).
export type Declared = {
  name: string
  body: Node
  calls: number[] | undefined
}
export const isOpen = (w: W, body: Node) => definitionCalls(w).has(body)
export const declaredCount = (w: W) => definedIn.get(w)?.length ?? 0
export const declaredSince = (w: W, from: number, calls: Call[]): Declared[] => {
  const at = new Map(calls.map((c, i) => [c, i]))
  return (definedIn.get(w) ?? []).slice(from).map(({ name, body }) => ({
    name,
    body,
    calls: definitionCalls(w)
      .get(body)
      ?.flatMap((c) => at.get(c) ?? []),
  }))
}
export const redeclare = (w: W, declared: Declared[], calls: Call[]) => {
  for (const { body, calls: own } of declared) {
    if (own === undefined) {
      definitionCalls(w).delete(body)
    } else {
      noteDefinition(
        w,
        body,
        own.flatMap((i) => calls[i] ?? []),
      )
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
// A function no word of the run names never runs, so the calls its definition walk guessed are dropped.
export const dropUncalled = (w: W) => {
  const exported = new Set(w.out.calls.flatMap((c) => exportedFunctions.get(c.argv) ?? []))
  const open = (definedIn.get(w) ?? []).filter(
    (d) =>
      definitionCalls(w).has(d.body) &&
      !HOOK_FUNCTION.test(d.name) &&
      !exported.has(d.name) &&
      !exported.has(undefined),
  )
  if (open.length === 0 || w.out.calls.some(mayRunAnyFunction)) {
    return
  }
  const words = new Map<Call, Set<string>>()
  const naming = new Map<string, number>()
  for (const c of w.out.calls) {
    const said = new Set(c.argv.flatMap((a) => a.raw.split(NOT_NAME)))
    words.set(c, said)
    for (const token of said) {
      naming.set(token, (naming.get(token) ?? 0) + 1)
    }
  }
  const dead = new Set<Call>()
  for (const { name, body } of open) {
    const own = definitionCalls(w).get(body) ?? []
    if ((naming.get(name) ?? 0) === own.filter((c) => words.get(c)?.has(name)).length) {
      for (const c of own) {
        dead.add(c)
      }
    }
  }
  if (dead.size > 0) {
    w.out.calls.splice(0, w.out.calls.length, ...w.out.calls.filter((c) => !dead.has(c)))
  }
}
// A call that runs the function reads its positional parameters from the call site, which replaces the
// definition's guesses.
export const retireDefinition = (w: W, body: Node) => {
  const defined = definitionCalls(w).get(body) ?? []
  definitionCalls(w).delete(body)
  const dead = new Set(defined.filter((c) => c.argv.some((a) => POSITIONAL_REF.test(a.raw))))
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
