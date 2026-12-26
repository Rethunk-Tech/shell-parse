import { argsOf, splitAt } from './positionals.ts'
import {
  closeFrame,
  type Frame,
  MAX_DEPTH,
  MAX_FUNCTION_DEPTH,
  mergeReads,
  openFrame,
  peek,
  type Reads as ScopeReads,
  was,
  wasExported,
} from './scopeReads.ts'
import { declaredCount, isOpen, retireDefinition, runFunction } from './shellExport.ts'
import type { Node, Script, Word } from './shellNodes.ts'
import { type Ctx, type Scope, shadowedPrinters, type W } from './shellWords.ts'
import {
  addedTo,
  alsoRead,
  bytesOf,
  type FileWalk,
  idOf,
  MAX_EXPANSIONS,
  reading,
  readsFrom,
  readsHold,
  replayed,
  spansIn,
  tailOf,
  within,
  worldOf,
} from './walkMemo.ts'
import type { Walking } from './walkSteps.ts'

// A function call's walk, kept: a body called again from the same state replays what the first call produced.
// The state is the key (the body and the name it was called by, its arguments, the exported environment each
// call carries, the directory, the call site's flags and pipes) plus what the walk read of the rest of the
// scope (a variable, a function, an alias, the running functions' names), compared on each lookup; a variable
// the body never read is no part of it. A replay also puts back what the call wrote to the scope, and takes the
// call site's pipe numbers and via.
const PER_KEY = 8
const KEPT_ENTRIES = 50_000

type Ops = {
  env: [string, string | undefined][]
  exported: [string, boolean][]
  aliases: [string, string | undefined][]
  arrays: [string, string[] | undefined][]
}
type Entry = FileWalk & {
  scoped: ScopeReads
  // Whether each function the call read still had its definition calls.
  open: Map<string, boolean>
  // The deepest function and text nesting it tested, from where the call began.
  relF: number
  relD: number
  // The variable count it began with: a call lists its env by the exported set while that is the smaller.
  size: number
  // Names the call wrote that must be as present as they were: a set of a present name keeps its place.
  guards: [keyof Ops, string, boolean][]
  ops: Ops
  cwd: string | undefined
  allexport: boolean | undefined
  noclobber: boolean | undefined
}
type Store = { byKey: Map<string, Entry[]>; count: number; texts: Map<string, number> }
// Per script, not per walk: reading a command's files walks it again each round, and most bodies walk the same.
const kept = new WeakMap<Script, Store>()
const storeOf = ({ script }: W) => {
  const store: Store = kept.get(script) ?? { byKey: new Map(), count: 0, texts: new Map() }
  kept.set(script, store)
  return store
}

// The texts a walk is inside are whole scripts: a key holds a number for each.
export const textId = (w: W, text: string) => {
  const ids = storeOf(w).texts
  const id = ids.get(text) ?? ids.size
  ids.set(text, id)
  return id
}
// What a whole walk is given that no read of the scope reports.
const givenOf = ({ opts, script }: W) => [
  opts.cwd,
  opts.home,
  idOf(opts.known),
  idOf(script.env),
  (script.tools ?? []).map(idOf),
]
const keyOf = (w: W, ctx: Ctx, { body, name, positional }: Called) => {
  const { scope } = ctx
  return JSON.stringify([
    idOf(body),
    name,
    scope.shell,
    [positional, splitAt(positional)],
    [
      ctx.file,
      ctx.dialect,
      ctx.subst,
      ctx.loop,
      ctx.bounded,
      ctx.background,
      ctx.nested,
      ctx.dry,
      ctx.defining,
      ctx.remote,
    ],
    [ctx.outer, ctx.pipes.map((p) => p.stage), w.chain.map((t) => textId(w, t))],
    [...scope.exported].map((k) => [k, peek(scope.env, k)]),
    [scope.cwd, scope.allexport, scope.noclobber],
    givenOf(w),
    shadowedPrinters(w),
  ])
}

const same = (a: string[] | undefined, b: unknown) =>
  a?.join('\0') === (b as string[] | undefined)?.join('\0')
const holds = (e: Entry, w: W, ctx: Ctx) => {
  const { scope } = ctx
  const { maps, expanding } = e.scoped
  return (
    ctx.fdepth + e.relF < MAX_FUNCTION_DEPTH &&
    ctx.depth + e.relD < MAX_DEPTH &&
    scope.env.size >= e.size &&
    w.out.expanded + e.expanded <= MAX_EXPANSIONS &&
    [...expanding].every(([n, hadIt]) => ctx.expanding.has(n) === hadIt) &&
    [...maps.env].every(([n, v]) => peek(scope.env, n) === v) &&
    [...maps.aliases].every(([n, v]) => peek(scope.aliases, n) === v) &&
    [...maps.arrays].every(([n, v]) => same(peek(scope.arrays ?? new Map(), n), v)) &&
    [...maps.funcs].every(([n, v]) => {
      const cur = peek(scope.funcs, n)
      const read = v as { body: Node } | undefined
      return (
        cur?.body === read?.body && (cur === undefined || isOpen(w, cur.body) === e.open.get(n))
      )
    }) &&
    e.guards.every(([kind, n, had]) => present(scope, kind, n) === had) &&
    readsHold(w.script, e.reads) &&
    e.missing.every((k) => !w.script.nested.get(k))
  )
}
const present = (scope: Scope, kind: keyof Ops, n: string) =>
  kind === 'exported'
    ? Set.prototype.has.call(scope.exported, n)
    : Map.prototype.has.call(scope[kind] ?? new Map(), n)

const apply = (w: W, ctx: Ctx, e: Entry) => {
  const { scope } = ctx
  replayed(w, ctx, e)
  for (const [n, v] of e.ops.env) {
    if (v === undefined) {
      scope.env.delete(n)
    } else {
      scope.env.set(n, v)
    }
  }
  for (const [n, on] of e.ops.exported) {
    if (on) {
      scope.exported.add(n)
    } else {
      scope.exported.delete(n)
    }
  }
  for (const [n, v] of e.ops.aliases) {
    if (v === undefined) {
      scope.aliases.delete(n)
    } else {
      scope.aliases.set(n, v)
    }
  }
  for (const [n, v] of e.ops.arrays) {
    if (v === undefined) {
      scope.arrays?.delete(n)
    } else {
      scope.arrays?.set(n, v)
    }
  }
  scope.cwd = e.cwd
  scope.allexport = e.allexport
  scope.noclobber = e.noclobber
  mergeReads(e.scoped, ctx.fdepth + e.relF, ctx.depth + e.relD)
}

// What a replay cannot reproduce: a name removed and added again moves to the end of its map, and a name
// exported that already sat in the map takes its place in the exported order from the map's.
const replayable = (f: Frame, scope: Scope) =>
  !f.opaque &&
  f.wrote.funcs.size === 0 &&
  [...f.deleted].every((d) => {
    const [kind, ...rest] = d.split(' ')
    return !present(scope, kind as keyof Ops, rest.join(' '))
  }) &&
  [...f.wrote.exported].every(
    (n) => !(present(scope, 'exported', n) && !wasExported(f, n) && was(f, 'env').has(n)),
  )

const modesOf = ({ cwd, allexport, noclobber }: Scope) => ({ cwd, allexport, noclobber })
type Called = { body: Node; name: string; positional: string[] | undefined }
function* walkedCall(
  w: W,
  ctx: Ctx,
  { body, name, positional }: Called,
  run: () => Walking,
): Walking {
  const { script, out } = w
  const key = keyOf(w, ctx, { body, name, positional })
  const store = storeOf(w)
  const hit = store.byKey.get(key)?.find((e) => holds(e, w, ctx))
  if (hit) {
    apply(w, ctx, hit)
    return
  }
  const { scope } = ctx
  const frame = openFrame(scope, ctx.expanding, ctx.fdepth, ctx.depth)
  if (!frame) {
    yield* run()
    return
  }
  const world = worldOf(script)
  const before = { at: out.calls.length, last: out.calls.at(-1), pipes: out.pipes }
  const { expanded, missing } = out
  const inherited = [...scope.funcs.values()].map((f) => f.body)
  const open = inherited.map((b) => isOpen(w, b))
  const declaredBefore = declaredCount(w)
  out.missing = new Set()
  const files = readsFrom(before.at)
  reading.push(files)
  try {
    yield* run()
  } finally {
    reading.pop()
    closeFrame(frame)
  }
  alsoRead(files)
  const own = [...out.missing]
  out.missing = missing
  for (const k of own) {
    missing.add(k)
  }
  const calls = tailOf(out.calls, before.at)
  const spans = spansIn(w, calls)
  const bytes = bytesOf(calls)
  const relF = frame.maxF - ctx.fdepth
  const relD = frame.maxD - ctx.depth
  if (
    store.count >= KEPT_ENTRIES ||
    out.calls[before.at - 1] !== before.last ||
    !inherited.every((b, i) => isOpen(w, b) === open[i]) ||
    !within(script, world) ||
    out.expanded > MAX_EXPANSIONS ||
    declaredCount(w) !== declaredBefore ||
    ctx.fdepth + relF >= MAX_FUNCTION_DEPTH ||
    ctx.depth + relD >= MAX_DEPTH ||
    !replayable(frame, scope) ||
    frame.reads.listed.b
  ) {
    return
  }
  const final = <V>(m: Map<string, V> | undefined, n: string) => peek(m ?? new Map<string, V>(), n)
  const wrote = frame.wrote
  const entry: Entry = {
    world,
    reads: files,
    added: addedTo(script, world),
    calls,
    spans,
    bytes,
    pipeBase: before.pipes,
    pipes: out.pipes - before.pipes,
    expanded: out.expanded - expanded,
    missing: own,
    declared: [],
    pipesIn: ctx.pipes,
    scoped: frame.reads,
    open: new Map(
      [...frame.reads.maps.funcs].flatMap(([n, v]) => {
        const f = v as { body: Node } | undefined
        return f ? [[n, isOpen(w, f.body)] as [string, boolean]] : []
      }),
    ),
    relF,
    relD,
    size: was(frame, 'env').size,
    guards: [
      ...[...wrote.env].map(
        (n) => ['env', n, was(frame, 'env').has(n)] as [keyof Ops, string, boolean],
      ),
      ...[...wrote.aliases].map(
        (n) => ['aliases', n, was(frame, 'aliases').has(n)] as [keyof Ops, string, boolean],
      ),
      ...[...wrote.arrays].map(
        (n) => ['arrays', n, was(frame, 'arrays').has(n)] as [keyof Ops, string, boolean],
      ),
      ...[...wrote.exported].flatMap((n) => [
        ['exported', n, wasExported(frame, n)] as [keyof Ops, string, boolean],
        ['env', n, was(frame, 'env').has(n)] as [keyof Ops, string, boolean],
      ]),
    ],
    ops: {
      env: [...wrote.env].map((n) => [n, final(scope.env, n)]),
      exported: [...wrote.exported].map((n) => [n, present(scope, 'exported', n)]),
      aliases: [...wrote.aliases].map((n) => [n, final(scope.aliases, n)]),
      arrays: [...wrote.arrays].map((n) => [n, final(scope.arrays, n)]),
    },
    ...modesOf(scope),
  }
  const list = store.byKey.get(key) ?? []
  list.unshift(entry)
  list.length = Math.min(list.length, PER_KEY)
  store.byKey.set(key, list)
  store.count += 1
}

// A function runs in its caller's shell: what the call walks is kept (but not when the call takes redirects or
// stdin, which the body's calls would carry), then its definition calls retire.
export function* callFunction(
  w: W,
  ctx: Ctx,
  call: { body: Node; name: string; argv: Word[]; unknownArgs?: boolean },
): Walking {
  const { body, name } = call
  const positional = call.unknownArgs ? undefined : argsOf(call.argv.slice(1), ctx.scope.positional)
  const run = () => runFunction(w, ctx, body, positional)
  if (ctx.stdin !== undefined || ctx.input !== undefined || ctx.redirects.length > 0) {
    yield* run()
  } else {
    yield* walkedCall(w, ctx, { body, name, positional }, run)
  }
  retireDefinition(w, body, ctx.defining === true)
}
