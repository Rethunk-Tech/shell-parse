import { splitAt } from './positionals.ts'
import { markOpaque } from './scopeReads.ts'
import {
  type Declared,
  declaredCount,
  declaredSince,
  isOpen,
  redeclare,
  walksDefinition,
} from './shellExport.ts'
import {
  CALLS_CUT,
  type Call,
  type CallList,
  MAX_CALLS,
  type Node,
  type Pipe,
  type Repeat,
  type RepeatSpan,
  type Script,
  type ShellEnv,
  type WalkOptions,
} from './shellNodes.ts'
import { type Ctx, shadowedPrinters, type W } from './shellWords.ts'
import type { Walking } from './walkSteps.ts'

// A walk depends only on its script and options, and a consumer walks one command many times (each check,
// each completion pass); a long script costs a tenth of a second a walk, so a repeat is served from here.
// What a walk read is kept as a snapshot and compared on each call, with no key built: the nested map (which
// texts parsed, not how many), the script files, and the tools. The nested and file maps only grow, and the
// walk itself records the files the command writes, so the snapshot is taken after it. A file edited in place
// differs: its contents, not just its count, are compared.
type Seen = {
  vars: string
  nested: Map<string, boolean>
  files: Map<string, string>
  unknown: Set<string>
  copies: Map<string, string>
  real: Map<string, string>
  tools: readonly object[]
}
// vars as text with sorted keys: the same variables in another key order are the same walk.
const varsKey = (vars: WalkOptions['vars']) =>
  JSON.stringify(
    vars === undefined ? undefined : Object.entries(vars).sort(([a], [b]) => a.localeCompare(b)),
  )
// '' records a path asked and not resolved, which a walk reads as it does a path never asked.
const answered = (real: Script['real']) => new Map([...(real ?? [])].filter(([, v]) => v !== ''))
const snapshot = (script: Script, opts: WalkOptions): Seen => ({
  vars: varsKey(opts.vars),
  nested: new Map([...script.nested].map(([k, v]) => [k, v !== undefined])),
  files: new Map(script.files),
  unknown: new Set(script.unknown),
  copies: new Map(script.copies),
  real: answered(script.real),
  tools: [...(script.tools ?? [])],
})
const sameMap = <V>(a: Map<string, V>, b: Map<string, V> | undefined) =>
  a.size === (b?.size ?? 0) && [...a].every(([k, v]) => b?.get(k) === v)
const unchanged = (seen: Seen, script: Script, opts: WalkOptions) => {
  const tools = script.tools ?? []
  return (
    seen.vars === varsKey(opts.vars) &&
    seen.tools.length === tools.length &&
    seen.tools.every((t, i) => t === tools[i]) &&
    seen.nested.size === script.nested.size &&
    [...script.nested].every(([k, v]) => seen.nested.get(k) === (v !== undefined)) &&
    sameMap(seen.files, script.files) &&
    seen.unknown.size === (script.unknown?.size ?? 0) &&
    [...seen.unknown].every((k) => script.unknown?.has(k)) &&
    sameMap(seen.copies, script.copies) &&
    sameMap(seen.real, answered(script.real))
  )
}
const walkKey = (script: Script, opts: WalkOptions) =>
  JSON.stringify([
    varsKey(opts.vars),
    [...script.nested].map(([k, v]) => [k, v !== undefined]),
    [...(script.files ?? [])],
    [...(script.unknown ?? [])],
    [...(script.copies ?? [])],
    [...answered(script.real)],
  ])

// Walks of other scripts, kept across commands: the same command text over the same script files, alias and
// function snapshot and options gives the same calls, so a repeat walk of an unchanged script is a lookup. A walk
// that recorded files into the script is kept with them, and a hit records them again.
const KEPT = 48
const ids = new WeakMap<object, number>()
let nextId = 0
export const idOf = (o: object | undefined) => {
  if (o === undefined) {
    return 0
  }
  if (!ids.has(o)) {
    nextId += 1
    ids.set(o, nextId)
  }
  return ids.get(o)
}
const envKey = (env: ShellEnv | undefined) =>
  env === undefined
    ? ''
    : JSON.stringify([
        [...env.aliases],
        [...env.functions].map(([k, f]) => [k, f.text]),
        [...(env.gitAliases ?? [])],
      ])
const keptKey = (script: Script, opts: WalkOptions, key: string) =>
  JSON.stringify([
    script.text,
    opts.cwd,
    opts.home,
    idOf(opts.known),
    (script.tools ?? []).map(idOf),
    envKey(script.env),
    key,
  ])
type Recorded = {
  files: [string, string][]
  unknown: string[]
  copies: [string, string][]
  // Texts the walk had parsed as it met them.
  nested?: [string, Node | undefined][]
}
const recorded = (s: Script, was: number[]): Recorded => ({
  files: [...(s.files ?? [])].slice(was[0]),
  unknown: [...(s.unknown ?? [])].slice(was[1]),
  copies: [...(s.copies ?? [])].slice(was[2]),
})
const sizes = (s: Script) => [s.files?.size ?? 0, s.unknown?.size ?? 0, s.copies?.size ?? 0]
const replay = (s: Script, r: Recorded) => {
  s.files ??= new Map()
  s.unknown ??= new Set()
  s.copies ??= new Map()
  for (const [k, v] of r.files) {
    s.files.set(k, v)
  }
  for (const k of r.unknown) {
    s.unknown.add(k)
  }
  for (const [k, v] of r.copies) {
    s.copies.set(k, v)
  }
  for (const [k, v] of r.nested ?? []) {
    s.nested.set(k, v)
  }
}

export const memoWalk = <T extends { calls: Call[] }>(
  walk: (script: Script, opts: WalkOptions) => Walking<T>,
) => {
  type Walked = {
    seen: Seen
    env: ShellEnv | undefined
    out: T
  }
  const recent = new Map<string, { out: T; added: Recorded }>()
  const walked = new WeakMap<Script, Map<WalkOptions['known'], Map<string, Walked>>>()
  return function* (script: Script, opts: WalkOptions): Walking<T> {
    const byKnown = walked.get(script) ?? new Map<WalkOptions['known'], Map<string, Walked>>()
    walked.set(script, byKnown)
    const byPlace = byKnown.get(opts.known) ?? new Map<string, Walked>()
    byKnown.set(opts.known, byPlace)
    const place = JSON.stringify([opts.cwd, opts.home])
    const hit = byPlace.get(place)
    // A kept walk stopped at the call cap is final: the texts parsed after it change nothing it would walk.
    const final =
      hit !== undefined && hit.out.calls.length >= MAX_CALLS && script.nested.has(CALLS_CUT)
    if (hit && hit.env === script.env && (final || unchanged(hit.seen, script, opts))) {
      return hit.out
    }
    const kept = script.files?.size ? keptKey(script, opts, walkKey(script, opts)) : undefined
    const seen = kept === undefined ? undefined : recent.get(kept)
    if (seen !== undefined) {
      recent.delete(kept as string)
      recent.set(kept as string, seen)
      replay(script, seen.added)
      byPlace.set(place, { seen: snapshot(script, opts), env: script.env, out: seen.out })
      return seen.out
    }
    const before = sizes(script)
    const parsed = script.nested.size
    const out = yield* walk(script, opts)
    const size = kept === undefined ? 0 : bytesOf(out.calls)
    // A replay elsewhere would not carry the cut mark, so a cut walk is not kept.
    if (kept !== undefined && size <= FILE_BYTES && !script.nested.has(CALLS_CUT)) {
      if (size > FIRST_BYTES) {
        recent.delete(heavy.recent as string)
        heavy.recent = kept
      }
      const nested = [...script.nested].slice(parsed)
      recent.set(kept, { out, added: { ...recorded(script, before), nested } })
      if (recent.size > KEPT) {
        recent.delete(recent.keys().next().value as string)
      }
    }
    byPlace.set(place, { seen: snapshot(script, opts), env: script.env, out })
    return out
  }
}

// Calls of helpers that call helpers re-walk each body: past this many, set well above what a long real script
// needs, a body is walked only where declared.
export const MAX_EXPANSIONS = 10_000

// A script file's walk, kept: a loop, a second mention or a later walk of the command runs the file from the
// same state (text, arguments, exported names, directory, place in the command) and gets the same calls, so it
// is walked once. The file's text is part of the key, so an edited file is walked again. A kept walk is used
// only while the files the command reads and writes are as they were when it was walked, and while the script
// texts it found unparsed still are.
const FILE_WALKS = 256
// Kept calls are bounded by an estimate of their bytes (a call's argv text plus its object and env share),
// since a long script's calls are retained for the process life.
const FILE_BYTES = 64_000_000
// Only the latest walk over this many bytes is kept: a run nothing repeats would hold such a walk for nothing,
// and a run just repeated still collapses onto the one before it.
const FIRST_BYTES = 16_000_000
const heavy: { recent?: string; file?: string } = {}
// Loops, not reduce: reduce leaves its fast path under frozen prototypes.
const callBytes = (c: Call) => {
  let text = 0
  for (const a of c.argv) {
    text += a.text.length
  }
  return 600 + 16 * c.env.size + 2 * text
}
export const bytesOf = (calls: Call[]) => {
  let n = 0
  for (const c of calls) {
    n += callBytes(c)
  }
  return n
}
/** A walk's calls with its repeat spans resolved to indices; a span whose calls were dropped is skipped. */
export const listOf = (calls: Call[], spans: RepeatSpan[]): CallList => {
  const list = tailOf(calls, 0) as CallList
  list.repeats = []
  if (spans.length > 0) {
    const index = new Map<Call, number>()
    for (let i = 0; i < calls.length; i++) {
      index.set(calls[i] as Call, i)
    }
    for (const s of spans) {
      const found = resolved(s, index)
      if (found !== undefined) {
        list.repeats.push(found)
      }
    }
  }
  return list
}
const resolved = (s: RepeatSpan, index: Map<Call, number>): Repeat | undefined => {
  const a = index.get(s.first)
  const b = index.get(s.last)
  if (a === undefined || b === undefined || b < a) {
    return undefined
  }
  const after: number[] = []
  for (const cut of s.cuts) {
    const c = index.get(cut)
    if (c === undefined || c < b) {
      return undefined
    }
    after.push(c - b)
  }
  return { at: a, calls: b - a + 1, times: after.length, after }
}
// The spans of `out` lying inside `calls` (a stretch of out.calls), as indices into it.
export const spansIn = (w: W, calls: Call[]): Repeat[] => {
  if (w.out.repeats.length === 0) {
    return []
  }
  const index = new Map<Call, number>()
  for (let i = 0; i < calls.length; i++) {
    index.set(calls[i] as Call, i)
  }
  const found: Repeat[] = []
  for (const s of w.out.repeats) {
    const r = resolved(s, index)
    if (r !== undefined) {
      found.push(r)
    }
  }
  return found
}
// The kept run each call begins or ends, so a replay finds that the calls just before it hold the same run.
const firstOf = new WeakMap<Call, Call[]>()
const lastOf = new WeakMap<Call, Call[]>()
const spansOf = new WeakMap<Call, RepeatSpan[]>()
export const noteRun = (own: Call[], run: Call[]) => {
  if (own.length > 0) {
    firstOf.set(own[0] as Call, run)
    lastOf.set(own.at(-1) as Call, run)
  }
}
// A call as a run's identity: where it sits in the command text and its pipeline numbering are not part of it.
const IGNORED = new Set(['start', 'end', 'id'])
const identity = (c: Call) =>
  JSON.stringify(c, (k, v) => {
    if (IGNORED.has(k)) {
      return
    }
    return v instanceof Map || v instanceof Set ? [...v] : v
  })
const sameRun = (a: Call[], b: Call[], from: number) => {
  if (b.length - from !== a.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (identity(a[i] as Call) !== identity(b[from + i] as Call)) {
      return false
    }
  }
  return true
}
// Calls between two runs (the invoking `bash script`) may stay listed; a longer gap is a different place.
const GAP = 16
const addRepeat = (w: W, first: Call, last: Call, cut: Call) => {
  const span = spansOf.get(first)?.find((o) => o.last === last)
  if (span) {
    span.cuts.push(cut)
    return
  }
  const made = { first, last, cuts: [cut] }
  w.out.repeats.push(made)
  spansOf.set(first, [...(spansOf.get(first) ?? []), made])
}
// Where the previous run of this same kept walk ends in the calls so far, under the same pipes; -1 if none.
const previousRun = (w: W, ctx: Ctx, hit: FileWalk, upto = w.out.calls.length) => {
  const all = w.out.calls
  const n = hit.calls.length
  const top = reading.at(-1)
  const floor = (top && startAt.get(top)) ?? 0
  for (let end = upto - 1; n > 0 && end >= floor + n - 1 && end >= upto - GAP; end--) {
    if (lastOf.get(all[end] as Call) !== hit.calls) {
      continue
    }
    const first = all[end - n + 1] as Call
    return firstOf.get(first) === hit.calls &&
      ctx.pipes.every((p, i) => first.pipes[i]?.id === p.id)
      ? end
      : -1
  }
  return -1
}
// The calls from index `from` on, copied by loop: slice is ~10x slower under frozen prototypes.
export const tailOf = <T>(a: T[], from: number): T[] => {
  const n = Math.max(0, a.length - from)
  const out = new Array<T>(n)
  for (let i = 0; i < n; i++) {
    out[i] = a[from + i] as T
  }
  return out
}
export type FileWalk = {
  world: Recorded
  reads: Reads
  added: Recorded
  calls: Call[]
  // Repeats inside `calls`, as indices into it.
  spans?: Repeat[]
  bytes: number
  pipeBase: number
  pipes: number
  expanded: number
  missing: string[]
  declared: Declared[]
  // The pipes the walk began inside, when its calls may hold their own instead (a function call).
  pipesIn?: Pipe[]
}
const fileWalks = new Map<string, FileWalk>()
let keptBytes = 0
export const keptSize = () => keptBytes
const texts = new Map<string, number>()
const envKeys = new WeakMap<ShellEnv, string>()
const keptEnv = (env: ShellEnv | undefined) => {
  if (env === undefined) {
    return ''
  }
  const key = envKeys.get(env) ?? envKey(env)
  envKeys.set(env, key)
  return key
}
// Never reset: a walk kept after the table empties must not share an id with a later text.
let lastText = 0
const textId = (text: string) => {
  let id = texts.get(text)
  if (id === undefined) {
    lastText += 1
    id = lastText
    texts.set(text, id)
  }
  return id
}
const fileKey = (w: W, ctx: Ctx, text: string) => {
  if (!texts.has(text) && texts.size >= FILE_WALKS) {
    texts.clear()
    fileWalks.clear()
    keptBytes = 0
  }
  const { scope } = ctx
  return JSON.stringify([
    textId(text),
    // A text already being walked is not walked again, so what a walk lists depends on them.
    w.chain.map(textId),
    [
      ctx.file,
      ctx.dialect,
      ctx.depth,
      ctx.fdepth,
      ctx.subst,
      ctx.loop,
      ctx.bounded,
      ctx.background,
      ctx.via,
      ctx.dry,
      ctx.defining,
      ctx.remote,
    ],
    [ctx.outer, [...ctx.expanding], ctx.pipes.map((p) => p.stage)],
    [
      [...scope.env],
      [...scope.exported],
      scope.allexport,
      scope.noclobber,
      ctx.input?.body?.text,
      scope.cwd,
      scope.positional,
      splitAt(scope.positional),
      [...(scope.arrays ?? [])],
    ],
    [[...scope.funcs].map(([k, f]) => [k, idOf(f.body), isOpen(w, f.body)]), [...scope.aliases]],
    [
      w.opts.cwd,
      w.opts.home,
      idOf(w.opts.known),
      (w.script.tools ?? []).map(idOf),
      keptEnv(w.script.env),
      shadowedPrinters(w),
    ],
  ])
}
// What a kept walk read of the script's files, as each path stood the first time the walk looked: a kept walk
// holds while those paths still stand so, whatever else the script has recorded since.
export type Reads = Map<string, string>
export const reading: Reads[] = []
// Where in the calls each recorded walk began: its calls are kept from there, so no repeat may reach before it.
const startAt = new WeakMap<Reads, number>()
export const readsFrom = (at: number): Reads => {
  const reads: Reads = new Map()
  startAt.set(reads, at)
  return reads
}
const standing = (s: Script, path: string) =>
  JSON.stringify([
    s.files?.get(path),
    s.copies?.get(path),
    s.unknown?.has(path),
    s.real?.get(path) || undefined,
  ])
export const noteRead = (s: Script, path: string) => {
  const top = reading.at(-1)
  if (top && !top.has(path)) {
    top.set(path, standing(s, path))
  }
}
export const readsHold = (s: Script, reads: Reads) =>
  [...reads].every(([p, v]) => standing(s, p) === v)
export const alsoRead = (reads: Reads) => {
  const top = reading.at(-1)
  for (const [p, v] of reads) {
    if (top && !top.has(p)) {
      top.set(p, v)
    }
  }
}
export const worldOf = (s: Script): Recorded => recorded(s, [0, 0, 0])
export const within = (s: Script, world: Recorded) =>
  world.files.every(([k, v]) => s.files?.get(k) === v) &&
  world.unknown.every((k) => s.unknown?.has(k) === true) &&
  world.copies.every(([k, v]) => s.copies?.get(k) === v)
// What the script holds now that `world` did not.
export const addedTo = (s: Script, world: Recorded): Recorded => {
  const files = new Set(world.files.map(([k]) => k))
  const unknown = new Set(world.unknown)
  const copies = new Set(world.copies.map(([k]) => k))
  const now = worldOf(s)
  return {
    files: now.files.filter(([k]) => !files.has(k)),
    unknown: now.unknown.filter((k) => !unknown.has(k)),
    copies: now.copies.filter(([k]) => !copies.has(k)),
  }
}
const drop = (key: string | undefined) => {
  const old = key === undefined ? undefined : fileWalks.get(key)
  if (old !== undefined) {
    keptBytes -= old.bytes
    fileWalks.delete(key as string)
  }
}
const keep = (key: string, walk: FileWalk) => {
  keptBytes += walk.bytes - (fileWalks.get(key)?.bytes ?? 0)
  fileWalks.delete(key)
  fileWalks.set(key, walk)
  for (const [oldest, old] of fileWalks) {
    if (fileWalks.size <= FILE_WALKS && keptBytes <= FILE_BYTES) {
      break
    }
    fileWalks.delete(oldest)
    keptBytes -= old.bytes
  }
}
// A kept walk's calls as this walk's own: new objects, since a walk drops calls by identity, under the pipes
// this run sits in and with the pipelines inside it numbered from this walk's count.
export const replayed = (w: W, ctx: Ctx, hit: FileWalk, collapse = false) => {
  const shift = w.out.pipes - hit.pipeBase
  // A call inside a substitution or subshell of the run has its own pipes, not the run's.
  const inside = hit.pipesIn
  const under = (c: Call) =>
    inside === undefined ||
    (c.pipes.length >= inside.length && inside.every((p, i) => c.pipes[i]?.id === p.id))
  const calls = hit.calls.map((c) => ({
    ...c,
    pipes: [
      ...(under(c) ? ctx.pipes : []),
      ...c.pipes.slice(under(c) ? ctx.pipes.length : 0).map((p) => ({ ...p, id: p.id + shift })),
    ],
  }))
  // An identical run just after the same run adds no calls, only a repeat on the first run's span.
  const prev = collapse ? previousRun(w, ctx, hit) : -1
  if (prev >= 0) {
    const first = w.out.calls[prev - calls.length + 1] as Call
    const last = w.out.calls[prev] as Call
    addRepeat(w, first, last, w.out.calls.at(-1) as Call)
  } else {
    for (const c of calls) {
      w.out.calls.push(c)
    }
    for (const s of hit.spans ?? []) {
      const made = {
        first: calls[s.at] as Call,
        last: calls[s.at + s.calls - 1] as Call,
        cuts: s.after.map((g) => calls[s.at + s.calls - 1 + g] as Call),
      }
      w.out.repeats.push(made)
      spansOf.set(made.first, [...(spansOf.get(made.first) ?? []), made])
    }
    noteRun(calls, hit.calls)
  }
  for (const k of hit.missing) {
    w.out.missing.add(k)
  }
  w.out.pipes += hit.pipes
  w.out.expanded += hit.expanded
  alsoRead(hit.reads)
  replay(w.script, hit.added)
  redeclare(
    w,
    hit.declared,
    prev >= 0 ? tailOf(w.out.calls, prev - calls.length + 1).slice(0, calls.length) : calls,
  )
}
// Walks a script file's text under `ctx` (`walk` does it), or replays the kept walk of the same run.
export function* walkedFile(w: W, ctx: Ctx, text: string, walk: () => Walking): Walking {
  const { script, out } = w
  // A child shell reads the whole scope, which a function frame does not key on.
  markOpaque()
  const key = fileKey(w, ctx, text)
  const hit = fileWalks.get(key)
  if (
    hit &&
    readsHold(script, hit.reads) &&
    hit.declared.every((d) => d.skipped !== walksDefinition(w, d)) &&
    hit.missing.every((k) => !script.nested.get(k)) &&
    out.expanded + hit.expanded <= MAX_EXPANSIONS
  ) {
    keep(key, hit)
    replayed(w, ctx, hit, true)
    return
  }
  const world = worldOf(script)
  const before = { at: out.calls.length, last: out.calls.at(-1), pipes: out.pipes }
  const { expanded, missing } = out
  const inherited = [...ctx.scope.funcs.values()].map((f) => f.body)
  const open = inherited.map((b) => isOpen(w, b))
  const declaredBefore = declaredCount(w)
  out.missing = new Set()
  const reads = readsFrom(before.at)
  reading.push(reads)
  try {
    yield* walk()
  } finally {
    reading.pop()
  }
  alsoRead(reads)
  const own = [...out.missing]
  out.missing = missing
  for (const k of own) {
    missing.add(k)
  }
  const calls = tailOf(out.calls, before.at)
  const bytes = bytesOf(calls)
  // Not kept: a walk that changed anything before its own calls or files (a function of the caller it ran
  // retires that function's definition calls), or one cut short by the expansion cap.
  // A kept walk whose reads no longer hold (the run before it wrote files this one reads) can still give
  // the same calls as the run just before: that run is listed once.
  const prev = hit === undefined ? -1 : previousRun(w, ctx, hit, before.at)
  if (hit !== undefined && prev >= 0 && sameRun(hit.calls, calls, 0)) {
    const first = out.calls[prev - hit.calls.length + 1] as Call
    const last = out.calls[prev] as Call
    const cut = out.calls[before.at - 1] as Call
    out.calls.length = before.at
    addRepeat(w, first, last, cut)
    return
  }
  const spans = spansIn(w, calls)
  if (
    out.calls[before.at - 1] === before.last &&
    inherited.every((body, i) => isOpen(w, body) === open[i]) &&
    within(script, world) &&
    out.expanded <= MAX_EXPANSIONS &&
    // At the call cap the walk may be cut, and a replay would not carry the mark.
    out.calls.length < MAX_CALLS &&
    bytes <= FILE_BYTES
  ) {
    if (bytes > FIRST_BYTES) {
      drop(heavy.file)
      heavy.file = key
    }
    noteRun(calls, calls)
    keep(key, {
      world,
      reads,
      added: addedTo(script, world),
      calls,
      spans,
      bytes,
      pipeBase: before.pipes,
      pipes: out.pipes - before.pipes,
      expanded: out.expanded - expanded,
      missing: own,
      declared: declaredSince(w, declaredBefore, calls),
      pipesIn: ctx.pipes,
    })
  }
}
