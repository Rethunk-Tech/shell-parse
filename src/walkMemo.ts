import { markOpaque } from './scopeReads.ts'
import { type Declared, declaredCount, declaredSince, isOpen, redeclare } from './shellExport.ts'
import {
  CALLS_CUT,
  type Call,
  MAX_CALLS,
  type Pipe,
  type Script,
  type ShellEnv,
  type WalkOptions,
} from './shellNodes.ts'
import type { Ctx, W } from './shellWords.ts'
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
  tools: readonly object[]
}
// vars as text with sorted keys: the same variables in another key order are the same walk.
const varsKey = (vars: WalkOptions['vars']) =>
  JSON.stringify(
    vars === undefined ? undefined : Object.entries(vars).sort(([a], [b]) => a.localeCompare(b)),
  )
const snapshot = (script: Script, opts: WalkOptions): Seen => ({
  vars: varsKey(opts.vars),
  nested: new Map([...script.nested].map(([k, v]) => [k, v !== undefined])),
  files: new Map(script.files),
  unknown: new Set(script.unknown),
  copies: new Map(script.copies),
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
    sameMap(seen.copies, script.copies)
  )
}
const walkKey = (script: Script, opts: WalkOptions) =>
  JSON.stringify([
    varsKey(opts.vars),
    [...script.nested].map(([k, v]) => [k, v !== undefined]),
    [...(script.files ?? [])],
    [...(script.unknown ?? [])],
    [...(script.copies ?? [])],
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
    const out = yield* walk(script, opts)
    if (kept !== undefined && bytesOf(out.calls) <= FILE_BYTES) {
      recent.set(kept, { out, added: recorded(script, before) })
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
const FILE_BYTES = 16_000_000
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
const fileKey = (w: W, ctx: Ctx, text: string) => {
  if (!texts.has(text) && texts.size >= FILE_WALKS) {
    texts.clear()
    fileWalks.clear()
    keptBytes = 0
  }
  texts.set(text, texts.get(text) ?? texts.size + 1)
  const { scope } = ctx
  return JSON.stringify([
    texts.get(text),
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
    ],
    [ctx.outer, [...ctx.expanding], ctx.pipes.map((p) => p.stage)],
    [
      [...scope.env],
      [...scope.exported],
      scope.allexport,
      scope.cwd,
      scope.positional,
      [...(scope.arrays ?? [])],
    ],
    [[...scope.funcs].map(([k, f]) => [k, idOf(f.body), isOpen(f.body)]), [...scope.aliases]],
    [
      w.opts.cwd,
      w.opts.home,
      idOf(w.opts.known),
      (w.script.tools ?? []).map(idOf),
      keptEnv(w.script.env),
    ],
  ])
}
// What a kept walk read of the script's files, as each path stood the first time the walk looked: a kept walk
// holds while those paths still stand so, whatever else the script has recorded since.
export type Reads = Map<string, string>
export const reading: Reads[] = []
const standing = (s: Script, path: string) =>
  JSON.stringify([s.files?.get(path), s.copies?.get(path), s.unknown?.has(path)])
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
export const replayed = (w: W, ctx: Ctx, hit: FileWalk) => {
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
  for (const c of calls) {
    w.out.calls.push(c)
  }
  for (const k of hit.missing) {
    w.out.missing.add(k)
  }
  w.out.pipes += hit.pipes
  w.out.expanded += hit.expanded
  alsoRead(hit.reads)
  replay(w.script, hit.added)
  redeclare(w, hit.declared, calls)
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
    hit.missing.every((k) => !script.nested.get(k)) &&
    out.expanded + hit.expanded <= MAX_EXPANSIONS
  ) {
    keep(key, hit)
    replayed(w, ctx, hit)
    return
  }
  const world = worldOf(script)
  const before = { at: out.calls.length, last: out.calls.at(-1), pipes: out.pipes }
  const { expanded, missing } = out
  const inherited = [...ctx.scope.funcs.values()].map((f) => f.body)
  const open = inherited.map(isOpen)
  const declaredBefore = declaredCount(w)
  out.missing = new Set()
  const reads: Reads = new Map()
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
  if (
    out.calls[before.at - 1] === before.last &&
    inherited.every((body, i) => isOpen(body) === open[i]) &&
    within(script, world) &&
    out.expanded <= MAX_EXPANSIONS &&
    bytes <= FILE_BYTES
  ) {
    keep(key, {
      world,
      reads,
      added: addedTo(script, world),
      calls,
      bytes,
      pipeBase: before.pipes,
      pipes: out.pipes - before.pipes,
      expanded: out.expanded - expanded,
      missing: own,
      declared: declaredSince(w, declaredBefore, calls),
    })
  }
}
