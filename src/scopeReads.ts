// What a stretch of a walk read of the scope it ran in, and wrote to it: the read-set a kept function walk
// (callWalk) is keyed on, and the writes a replay puts back. The scope's maps are tracked classes that report
// each read and write to the innermost open frame, so no reader has to remember to.
//
// A read counts only while the value read is still the one the stretch began with: a name the stretch wrote
// before reading holds what the stretch made, not what it was given. A child frame's reads are merged into its
// parent the same way.

export const MAX_FUNCTION_DEPTH = 64
export const MAX_DEPTH = 8

export type Kind = 'env' | 'funcs' | 'aliases' | 'arrays'
const KINDS: Kind[] = ['env', 'funcs', 'aliases', 'arrays']
type Wrote = Kind | 'exported'

export type Reads = {
  maps: Record<Kind, Map<string, unknown>>
  // Each name asked of the running functions' set, as the stretch's own set held it at the start.
  expanding: Map<string, boolean>
  // Which order the calls' env was listed in: the exported set's (a) or the variables' (b).
  listed: { a: boolean; b: boolean }
}
export type Frame = {
  reads: Reads
  // The maps as the frame found them, copied just before the first write to each (until then the live map is it).
  base: Partial<Record<Kind, Map<string, unknown>>>
  baseExported: Set<string> | undefined
  live: Record<Wrote, object>
  wrote: Record<Wrote, Set<string>>
  // Names written to any map of that kind, live or a copy: a compare of two copies reads them.
  touched: Record<'env' | 'arrays', Set<string>>
  // Names removed from a live env or exported set: one removed and added again moves to the end, which a replay
  // cannot redo. (An array's place is never listed.)
  deleted: Set<string>
  expanding: ReadonlySet<string>
  // The deepest function nesting and text nesting the stretch tested against its limit.
  maxF: number
  maxD: number
  opaque: boolean
}

// A value with no read recorded.
export const peek = <V>(m: Map<string, V>, name: string): V | undefined =>
  Map.prototype.get.call(m, name) as V | undefined

const active: Frame[] = []
// Sets the open frames aside while a walk waits (another walk may run), and returns what puts them back.
export const parkFrames = () => {
  const kept = active.splice(0)
  return () => {
    active.splice(0)
    active.push(...kept)
  }
}
const top = () => active.at(-1)

export const was = (f: Frame, kind: Kind) => (f.base[kind] ?? f.live[kind]) as Map<string, unknown>
export const wasExported = (f: Frame, name: string) =>
  (f.baseExported ?? (f.live.exported as Set<string>)).has(name)
const sees = (kind: Kind, name: string, value: unknown) => {
  const f = top()
  if (f && !f.reads.maps[kind].has(name)) {
    const b = peek(was(f, kind), name)
    if (b === value) {
      f.reads.maps[kind].set(name, b)
    }
  }
}
const seesHas = (kind: Kind, name: string, has: boolean) => {
  const f = top()
  if (f && !f.reads.maps[kind].has(name)) {
    const b = peek(was(f, kind), name)
    if ((b !== undefined) === has) {
      f.reads.maps[kind].set(name, b)
    }
  }
}
const writes = (map: object, kind: Wrote, name: string, removed: boolean) => {
  for (const f of active) {
    if (f.live[kind] === map) {
      if (kind === 'exported') {
        f.baseExported ??= new Set(map as Set<string>)
      } else {
        f.base[kind] ??= new Map(map as Map<string, unknown>)
      }
      f.wrote[kind].add(name)
      if (removed && (kind === 'env' || kind === 'exported')) {
        f.deleted.add(`${kind} ${name}`)
      }
    }
  }
  const f = top()
  if (f && (kind === 'env' || kind === 'arrays')) {
    f.touched[kind].add(name)
  }
}
export const markOpaque = () => {
  for (const f of active) {
    f.opaque = true
  }
}

// A tracked map is a plain Map with its own methods that report to the open frame: a plain Map is copied natively
// (`new Map(m)`), which a Map with another prototype is not, and a scope is copied at every subshell and stage.
export type TrackedMap<V> = Map<string, V> & { kind: Kind }
export type TrackedSet = Set<string> & { tracked: true }
const mapGet = Map.prototype.get
const mapHas = Map.prototype.has
const mapSet = Map.prototype.set
const mapDelete = Map.prototype.delete
const setAdd = Set.prototype.add
const setDelete = Set.prototype.delete
function trackedGet(this: TrackedMap<unknown>, name: string) {
  const v = mapGet.call(this, name)
  if (active.length > 0) {
    sees(this.kind, name, v)
  }
  return v
}
function trackedHas(this: TrackedMap<unknown>, name: string) {
  const h = mapHas.call(this, name)
  if (active.length > 0) {
    seesHas(this.kind, name, h)
  }
  return h
}
function trackedSetter(this: TrackedMap<unknown>, name: string, v: unknown) {
  if (active.length > 0) {
    writes(this, this.kind, name, false)
  }
  return mapSet.call(this, name, v)
}
function trackedDelete(this: TrackedMap<unknown>, name: string) {
  if (active.length > 0) {
    writes(this, this.kind, name, true)
  }
  return mapDelete.call(this, name)
}
function trackedClear(this: Map<string, unknown>) {
  markOpaque()
  return Map.prototype.clear.call(this)
}
function trackedClearSet(this: Set<string>) {
  markOpaque()
  return Set.prototype.clear.call(this)
}
function trackedAdd(this: TrackedSet, name: string) {
  if (active.length > 0) {
    writes(this, 'exported', name, false)
  }
  return setAdd.call(this, name)
}
function trackedRemove(this: TrackedSet, name: string) {
  if (active.length > 0) {
    writes(this, 'exported', name, true)
  }
  return setDelete.call(this, name)
}
// Defined, not assigned: the mod host freezes the built-in prototypes, and assigning a name the
// frozen prototype holds (get, set, add...) throws in strict code.
const descriptors = (props: Record<string, unknown>): PropertyDescriptorMap =>
  Object.fromEntries(
    Object.entries(props).map(([k, value]) => [k, { value, writable: true, configurable: true }]),
  )
// Copying a Map or Set from another is ~10x slower under frozen prototypes than a forEach copy.
const FROZEN = Object.isFrozen(Map.prototype)
const mapForEach = Map.prototype.forEach
const setForEach = Set.prototype.forEach
const mapDescriptors = new Map<Kind, PropertyDescriptorMap>()
export const trackedMap = <V>(kind: Kind, from?: Iterable<readonly [string, V]>) => {
  let m: TrackedMap<V>
  if (FROZEN && from instanceof Map) {
    m = new Map() as TrackedMap<V>
    mapForEach.call(from, (v: V, k: string) => mapSet.call(m, k, v))
  } else {
    m = new Map(from) as TrackedMap<V>
  }
  let d = mapDescriptors.get(kind)
  if (d === undefined) {
    d = descriptors({
      kind,
      get: trackedGet,
      has: trackedHas,
      set: trackedSetter,
      delete: trackedDelete,
      clear: trackedClear,
    })
    mapDescriptors.set(kind, d)
  }
  return Object.defineProperties(m, d)
}
const setDescriptors = descriptors({
  tracked: true,
  add: trackedAdd,
  delete: trackedRemove,
  clear: trackedClearSet,
})
export const trackedSet = (from?: Iterable<string>) => {
  let s: TrackedSet
  if (FROZEN && from instanceof Set) {
    s = new Set() as TrackedSet
    setForEach.call(from, (v: string) => setAdd.call(s, v))
  } else {
    s = new Set(from) as TrackedSet
  }
  return Object.defineProperties(s, setDescriptors)
}
type ScopeMaps = {
  env: Map<string, string>
  exported: Set<string>
  funcs: Map<string, unknown>
  aliases: Map<string, string>
  arrays?: Map<string, string[]>
}
const tracked = (s: ScopeMaps) =>
  'kind' in s.env &&
  'tracked' in s.exported &&
  'kind' in s.funcs &&
  'kind' in s.aliases &&
  s.arrays !== undefined &&
  'kind' in s.arrays

export const openFrame = (
  scope: ScopeMaps,
  expanding: ReadonlySet<string>,
  fdepth: number,
  depth: number,
): Frame | undefined => {
  scope.arrays ??= trackedMap('arrays')
  if (!tracked(scope)) {
    return undefined
  }
  const maps = { env: scope.env, funcs: scope.funcs, aliases: scope.aliases, arrays: scope.arrays }
  const f: Frame = {
    reads: {
      maps: { env: new Map(), funcs: new Map(), aliases: new Map(), arrays: new Map() },
      expanding: new Map(),
      listed: { a: false, b: false },
    },
    base: {},
    baseExported: undefined,
    live: { ...maps, exported: scope.exported },
    wrote: {
      env: new Set(),
      funcs: new Set(),
      aliases: new Set(),
      arrays: new Set(),
      exported: new Set(),
    },
    touched: { env: new Set(), arrays: new Set() },
    deleted: new Set(),
    expanding,
    maxF: fdepth - 1,
    maxD: depth - 1,
    opaque: false,
  }
  active.push(f)
  return f
}
// Merges reads (a child's, or a kept walk's replayed) into the frame now innermost.
export const mergeReads = (reads: Reads, maxF: number, maxD: number) => {
  const parent = top()
  if (!parent) {
    return
  }
  for (const kind of KINDS) {
    for (const [name, value] of reads.maps[kind]) {
      if (!parent.reads.maps[kind].has(name) && peek(was(parent, kind), name) === value) {
        parent.reads.maps[kind].set(name, value)
      }
    }
  }
  for (const [name, hadIt] of reads.expanding) {
    const entry = parent.expanding.has(name)
    if (!parent.reads.expanding.has(name) && (!hadIt || entry)) {
      parent.reads.expanding.set(name, entry)
    }
  }
  parent.reads.listed.a ||= reads.listed.a
  parent.reads.listed.b ||= reads.listed.b
  parent.maxF = Math.max(parent.maxF, maxF)
  parent.maxD = Math.max(parent.maxD, maxD)
}
export const closeFrame = (f: Frame) => {
  active.pop()
  mergeReads(f.reads, f.maxF, f.maxD)
  const parent = top()
  if (parent && f.opaque) {
    parent.opaque = true
  }
}

// `set.has(name)` for the running functions' set, noted as a read.
export const expandingHas = (set: ReadonlySet<string>, name: string) => {
  const f = top()
  if (f && !f.reads.expanding.has(name)) {
    f.reads.expanding.set(name, f.expanding.has(name))
  }
  return set.has(name)
}
export const noteListed = (byVariables: boolean) => {
  const f = top()
  if (f) {
    f.reads.listed[byVariables ? 'b' : 'a'] = true
  }
}
export const noteFunctionDepth = (fdepth: number) => {
  const f = top()
  if (f && fdepth > f.maxF) {
    f.maxF = fdepth
  }
}
export const noteTextDepth = (depth: number) => {
  const f = top()
  if (f && depth > f.maxD) {
    f.maxD = depth
  }
}
// Whether a compare of two scope copies must read this name: one written in the stretch can differ with what it began with.
export const touchedName = (kind: 'env' | 'arrays', name: string) =>
  top()?.touched[kind].has(name) === true
