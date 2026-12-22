// Script files a command writes before it runs them: what a redirect, tee, cp, mv, ln or base64 -d leaves in
// a file, so the run is read as the body that will be there.
import { onStdin } from './shellCall.ts'
import {
  type Call,
  DYN,
  type Node,
  one,
  opName,
  type Piece,
  type Redirect,
  type Script,
  type Word,
  walkNodes,
  writesRedirect,
} from './shellNodes.ts'
import { output, stdinOf } from './shellPieces.ts'
import { type Ctx, joinPath, nameOf, type W } from './shellWords.ts'
import { noteRead } from './walkMemo.ts'
import { opaqueWriter, writeTexts } from './writes.ts'

export { writesRedirect }
export const COPIERS = new Set(['cp', 'mv', 'ln'])
const DECODE = new Set(['-d', '-D', '--decode'])
const WHITESPACE = /\s+/gu
const decode64 = (text: string) => {
  try {
    const bytes = Uint8Array.from(atob(text.replace(WHITESPACE, '')), (c) => c.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return
  }
}
const onStdout = (r: Redirect) =>
  r.op.includes('>') && (r.fd ?? (r.op === '<>' ? '0' : '1')) === '1'
const stdoutRedirect = (r: Redirect) => onStdout(r) && writesRedirect(r)
// `>>` and `&>>` add to what the file holds.
const appending = (r: Redirect) => r.op === '>>' || r.op === '&>>'
// `tee -a` adds to each file rather than replacing it.
const TEE_APPEND_CLUSTER = /^-[a-zA-Z]*a[a-zA-Z]*$/u
const teeAppends = (flag: string) =>
  TEE_APPEND_CLUSTER.test(flag) || (flag.length > 2 && '--append'.startsWith(flag))
// A script is walked more than once (as the texts it runs are parsed, then by the caller), so an append is
// recorded once per call site: the same body a re-walk reaches again is already in the file.
const APPENDED = new WeakMap<Script, Set<string>>()
const firstAppend = (script: Script, key: string) => {
  const seen = APPENDED.get(script) ?? new Set<string>()
  APPENDED.set(script, seen)
  if (seen.has(key)) {
    return false
  }
  seen.add(key)
  return true
}
// A redirect object is one opening of its file for one walk: the calls under a compound's redirect share it,
// so this counts the writes through it, and only the first truncates.
const OPENINGS = new WeakMap<Redirect, number>()
// The paths the command itself wrote: `rm` empties only these, since a body read from disk was read for a run
// that may come before it.
const WROTE = new WeakMap<Script, Set<string>>()
const isBranch = (n: Node) =>
  BRANCHING.has(String(n.Type)) || (n.Type === 'BinaryCmd' && opName(n) !== '|')
const anyBranch = (script: Script) => {
  let found = false
  for (const root of [script.file, ...script.nested.values()]) {
    walkNodes(root, (n) => {
      found ||= isBranch(n)
      return found
    })
  }
  return found
}
// `>>` after `rm` starts a new file, unless the `rm` may not run.
const remove = ({ script, abs, set }: Table, call: Call) => {
  const unsure = (call.loop && call.bounded !== true) || anyBranch(script)
  for (const word of call.argv.slice(1)) {
    const path = abs(word)
    if (path !== undefined && WROTE.get(script)?.has(path) === true) {
      set(path, unsure ? undefined : '')
    }
  }
}
// Whether a redirected compound or a function body holds a branch, so which calls write through it is not certain.
const BRANCHES = new WeakMap<Script, { nested: number; found: boolean }>()
const BRANCHING = new Set(['IfClause', 'WhileClause', 'CaseClause'])
const branches = (script: Script) => {
  let known = BRANCHES.get(script)
  if (known?.nested !== script.nested.size) {
    let found = false
    const inside = (n: Node) => {
      found ||= isBranch(n)
      return found
    }
    for (const root of [script.file, ...script.nested.values()]) {
      walkNodes(root, (n) => {
        const compound = n.Redirs !== undefined && one(n, 'Cmd')?.Type !== 'CallExpr'
        if (compound || n.Type === 'FuncDecl') {
          walkNodes(n, inside)
        }
        return found
      })
    }
    known = { nested: script.nested.size, found }
    BRANCHES.set(script, known)
  }
  return known.found
}
// The files this call's view of the redirects opens without writing: each is left empty.
const emptied = (reach: Redirect[], own: Redirect[], into: Redirect | undefined) => {
  const opened = reach.filter(
    (r) => stdoutRedirect(r) && r !== into && (own.includes(r) || !OPENINGS.has(r)),
  )
  for (const r of opened) {
    OPENINGS.set(r, 1)
  }
  return opened.filter((r) => !appending(r))
}
// Whether what the call writes through `into` cannot be told from its words.
const unsure = (script: Script, call: Call, own: Redirect[], into: Redirect) =>
  into.op === '<>' ||
  call.stdinArgs ||
  (!own.includes(into) && ((call.loop && call.bounded !== true) || branches(script)))
const otherWrite = (r: Redirect) => writesRedirect(r) && !onStdout(r) && r.op !== '<>'
const TARGET_DIR = /^(?:-[a-zA-Z]*?t|--target-directory=?)(?<dir>.*)$/u
// A destination spelled as a directory holds only what lands in it.
const AS_DIR = /(?:\/|^\.|\/\.)$/u
// The letters after one of these in a cluster are its value.
const VALUED_LETTER = /[St]/u
// The operands and the flags that change where a copy lands, or whether it does.
const copierArgs = (words: Word[]) => {
  const out = { operands: [] as Word[], into: undefined as Word | undefined, flags: '' }
  let ended = false
  for (let i = 0; i < words.length; i += 1) {
    const word = words[i] as Word
    const v = word.value ?? ''
    if (ended || !v.startsWith('-') || v === '-') {
      out.operands.push(word)
      continue
    }
    const dir = TARGET_DIR.exec(v)?.groups?.dir
    if (v === '--') {
      ended = true
    } else if (v === '-S' || v === '--suffix') {
      i += 1
    } else if (v.startsWith('--')) {
      out.flags += LONG_FLAGS.find(([long]) => v.startsWith(long))?.[1] ?? ''
    } else {
      out.flags += v.slice(1).split(VALUED_LETTER)[0]
    }
    if (dir === '') {
      i += 1
      out.into = words[i]
    } else if (dir !== undefined) {
      out.into = { ...word, value: dir }
    }
  }
  return out
}
const LONG_FLAGS = [
  ['--no-clobber', 'n'],
  ['--update', 'u'],
  ['--force', 'f'],
  ['--symbolic', 's'],
  ['--no-target-directory', 'T'],
] as const
// Paths a link joins: a write through either is seen under the other.
const LINKS = new WeakMap<Script, Map<string, Set<string>>>()
// `destination\0source` of copies of an unread source that was rewritten afterwards.
const STALE = new WeakMap<Script, Set<string>>()
// Whether each cp, mv or ln call site found its destination already on record, as it did the first time.
const OVER = new WeakMap<Script, Map<string, boolean>>()
const kept = <K, V>(map: WeakMap<Script, Map<K, V>>, script: Script) => {
  const found = map.get(script) ?? new Map<K, V>()
  map.set(script, found)
  return found
}
// A replaced path is joined to nothing, so writes through it stay in it.
const unlink = (script: Script, path: string) => {
  const links = LINKS.get(script)
  for (const other of links?.get(path) ?? []) {
    links?.get(other)?.delete(path)
  }
  links?.delete(path)
}
const link = (script: Script, a: string, b: string) => {
  const links = kept(LINKS, script)
  links.set(a, (links.get(a) ?? new Set()).add(b))
  links.set(b, (links.get(b) ?? new Set()).add(a))
}
// The other paths a write to this one reaches: copies still to be read from it, and links.
const alsoHolding = (script: Script, copies: Map<string, string>, path: string) => {
  const unread = [...copies].flatMap(([to, from]) => (from === path ? [to] : []))
  for (const to of unread) {
    STALE.set(script, (STALE.get(script) ?? new Set()).add(`${to}\u0000${path}`))
  }
  return [...unread, ...(LINKS.get(script)?.get(path) ?? [])]
}
// cp and mv with -n or -u may leave the destination as it was, and so does ln without -f.
const KEEPS = /[nu]/u
// What a call's `> file` leaves in the file, when the call is one whose output is written out.
const redirected = (call: Call, args: Word[], fed: Piece | undefined, ownInput: boolean) => {
  // A redirect with no command (`> file`) writes nothing, so the file is empty.
  if (call.argv.length === 0) {
    return ''
  }
  if (call.name === 'cat' && call.argv.length === 1 && ownInput) {
    return fed?.text
  }
  const decoding = call.name === 'base64' && call.argv.some((a) => DECODE.has(a.value ?? ''))
  if (!decoding) {
    return output(call)?.text
  }
  return args.length === 0 ? decode64(fed?.text ?? '') : undefined
}
// The script's record of its files, as one call changes it.
const tableOf = (w: W, call: Pick<Call, 'cwd' | 'start'>) => {
  const { script } = w
  script.files = script.files ?? new Map<string, string>()
  script.unknown = script.unknown ?? new Set<string>()
  script.copies = script.copies ?? new Map<string, string>()
  const { files, unknown, copies } = script as Required<
    Pick<Script, 'files' | 'unknown' | 'copies'>
  >
  const abs = (word: Word | undefined) => {
    const dir = call.cwd ?? w.opts.cwd
    const path = word?.value === undefined ? undefined : joinPath(dir, word.value)
    return path?.startsWith('/') === true ? path : undefined
  }
  const forget = (path: string) => {
    noteRead(script, path)
    copies.delete(path)
    files.delete(path)
    unknown.add(path)
  }
  const set = (path: string | undefined, text: string | undefined, append = false, nth = 0) => {
    if (path === undefined) {
      return
    }
    noteRead(script, path)
    WROTE.set(script, (WROTE.get(script) ?? new Set()).add(path))
    copies.delete(path)
    for (const other of alsoHolding(script, copies, path)) {
      forget(other)
    }
    const before = files.get(path)
    // A body only the run knows leaves the file unknown.
    if (text === undefined || text.includes(DYN)) {
      files.delete(path)
      unknown.add(path)
      return
    }
    // An append to a body no one recorded (a file on disk) leaves the file for the caller to read, which
    // adds the appended text to what it finds; it is not a body only the run knows.
    if (append && before === undefined) {
      return
    }
    if (!append) {
      // A truncation starts the file over, so the appends after it apply again.
      for (const key of APPENDED.get(script) ?? []) {
        if (key.startsWith(`${path}\u0000`)) {
          APPENDED.get(script)?.delete(key)
        }
      }
      files.set(path, text)
      unknown.delete(path)
      return
    }
    // A re-walk of the same call site must not add the same body a second time.
    if (firstAppend(script, `${path}\u0000${call.start ?? -1}\u0000${nth}\u0000${text}`)) {
      files.set(path, before + text)
    }
    unknown.delete(path)
  }
  const copy = (from: string | undefined, to: string) => {
    if (from !== undefined) {
      noteRead(script, from)
    }
    if (from !== undefined && STALE.get(script)?.has(`${to}\u0000${from}`)) {
      set(to, undefined)
    } else if (from !== undefined && files.has(from)) {
      set(to, files.get(from))
    } else if (from === undefined || unknown.has(from)) {
      set(to, undefined)
    } else {
      files.delete(to)
      unknown.delete(to)
      WROTE.set(script, (WROTE.get(script) ?? new Set()).add(to))
      copies.set(to, from)
    }
  }
  return { script, files, unknown, copies, abs, set, copy }
}
type Table = ReturnType<typeof tableOf>
// What the call's redirects leave behind. Its stdout goes to its own last stdout redirect, else to the one a
// compound around it opened; every other file a redirect opened is emptied or holds what only the run knows.
const writeOut = (
  { script, abs, set }: Table,
  call: Call,
  own: Redirect[],
  text: () => string | undefined,
) => {
  // A call with no words has no output for an enclosing compound's redirect: only its own empties a file.
  const reach = call.argv.length === 0 ? own : call.redirects
  const last = own.findLast(onStdout)
  const outer = reach.filter((r) => !own.includes(r) && stdoutRedirect(r))
  // Two around it cannot be told apart from here: which is nearer is not on record.
  const into = last ?? (outer.length === 1 ? outer[0] : undefined)
  for (const r of emptied(reach, own, into)) {
    set(abs(r.target), '')
  }
  if (into !== undefined && stdoutRedirect(into)) {
    const nth = OPENINGS.get(into) ?? 0
    OPENINGS.set(into, nth + 1)
    const body = unsure(script, call, own, into) ? undefined : text()
    set(abs(into.target), body, appending(into) || nth > 0, nth)
  } else {
    // A copy of another descriptor, or two compounds around the call: where it goes is not known.
    for (const r of outer) {
      set(abs(r.target), undefined)
    }
  }
  for (const r of reach.filter(otherWrite)) {
    const path = abs(r.target)
    set(path?.startsWith('/dev/') === true ? undefined : path, undefined)
  }
}
// One source landing on one destination of a cp, mv or ln.
const land = (t: Table, call: Call, flags: string, [from, to]: [Word, string]) => {
  const seen = kept(OVER, t.script)
  const site = `${to}\u0000${call.start ?? -1}`
  const over = seen.get(site) ?? (t.files.has(to) || t.unknown.has(to) || t.copies.has(to))
  seen.set(site, over)
  const ln = call.name === 'ln'
  // A symbolic link's relative target starts at the link's own directory.
  const source =
    ln && flags.includes('s') && from.value !== undefined
      ? joinPath(to.slice(0, to.lastIndexOf('/') + 1), from.value)
      : t.abs(from)
  if (call.name !== 'cp') {
    unlink(t.script, to)
  }
  if (over && (KEEPS.test(flags) || (ln && !flags.includes('f')))) {
    t.set(to, undefined)
    return
  }
  t.copy(source, to)
  if (ln && source !== undefined) {
    link(t.script, source, to)
  }
}
const copyFiles = (t: Table, call: Call) => {
  const { operands, into, flags } = copierArgs(call.argv.slice(1))
  const alone = call.name === 'ln' && operands.length === 1 && into === undefined
  const dest = into ?? (alone ? undefined : operands.at(-1))
  const sources = into === undefined && !alone ? operands.slice(0, -1) : operands
  const dir = alone ? t.abs({ ...(operands[0] as Word), value: '.' }) : t.abs(dest)
  if (dir === undefined) {
    return
  }
  const inside = into !== undefined || alone || sources.length > 1 || AS_DIR.test(dest?.value ?? '')
  for (const from of sources) {
    const under = joinPath(dir, nameOf(from))
    // With two operands the destination is a file or a directory: record both readings.
    for (const to of [inside ? undefined : dir, flags.includes('T') ? undefined : under]) {
      if (to !== undefined) {
        land(t, call, flags, [from, to])
      }
    }
  }
  if (call.name === 'mv') {
    forgetMoved(t, sources)
  }
}
// A move leaves nothing under the source's name.
const forgetMoved = (t: Table, sources: Word[]) => {
  for (const from of sources) {
    const path = t.abs(from)
    if (path !== undefined && t.files.has(path)) {
      t.set(path, undefined)
    }
  }
}
// These change what a file is, not what it holds.
const KEEPS_BODY = new Set(['chmod', 'chown', 'mkdir', 'touch'])
// The writes a call makes by its words, not its redirects.
const argWrites = ({ script, abs, set }: Table, call: Call) => {
  if (KEEPS_BODY.has(call.name)) {
    return
  }
  const paths = opaqueWriter(call)
    ? [...(WROTE.get(script) ?? [])]
    : writeTexts({ ...call, redirects: call.redirects.filter((r) => !writesRedirect(r)) }).map(
        (text) => abs({ ...(call.argv[0] as Word), value: text }),
      )
  for (const path of paths) {
    if (path !== undefined && WROTE.get(script)?.has(path) === true) {
      set(path, undefined)
    }
  }
}
export type Recorded = {
  files: Map<string, string>
  copies: Map<string, string>
  unknown: Set<string>
}
export const recorded = ({ files, copies, unknown }: Script): Recorded => ({
  files: new Map(files),
  copies: new Map(copies),
  unknown: new Set(unknown),
})
const onRecord = ({ files, copies, unknown }: Recorded, path: string) =>
  files.has(path) || copies.has(path) || unknown.has(path)
// What was written since `was` may not have been: either outcome leaves those files unknown. With `earlierOnly`,
// a path nothing was on record for keeps what was written.
export const forgetSince = (script: Script, was: Recorded, earlierOnly = false) => {
  for (const [now, before] of [
    [script.files, was.files],
    [script.copies, was.copies],
  ] as const) {
    for (const [path, value] of now ?? []) {
      if (before.get(path) !== value && !(earlierOnly && !onRecord(was, path))) {
        noteRead(script, path)
        script.files?.delete(path)
        script.copies?.delete(path)
        script.unknown?.add(path)
      }
    }
  }
}
// A compound's redirect that no recorded call wrote through may still hold what a builtin printed.
export const closeUnwritten = (w: W, own: Redirect[], cwd: string | undefined) => {
  const { abs, set } = tableOf(w, { cwd, start: undefined })
  for (const r of own) {
    if (stdoutRedirect(r) && !OPENINGS.has(r)) {
      set(abs(r.target), undefined)
    }
  }
}
export const recordFileOps = (w: W, call: Call, own: Redirect[], ctx: Ctx) => {
  // Defining a function runs nothing: a call to it records what it writes.
  if (ctx.defining) {
    return
  }
  const t = tableOf(w, call)
  const input = own.findLast(onStdin)
  const from = stdinOf(own, ctx)
  const fed = from ? from.body : ctx.stdin
  const args = call.argv.slice(1).filter((a) => !(a.value ?? '').startsWith('-'))
  if (COPIERS.has(call.name)) {
    copyFiles(t, call)
  } else if (call.name === 'tee') {
    const append = call.argv.some((a) => teeAppends(a.value ?? ''))
    for (const a of args) {
      t.set(t.abs(a), fed?.text, append)
    }
    writeOut(t, call, own, () => fed?.text)
  } else {
    writeOut(t, call, own, () => redirected(call, args, fed, input !== undefined))
    argWrites(t, call)
    if (call.name === 'rm') {
      remove(t, call)
    }
  }
  // Under `set -C` a truncating redirect fails on a file that exists.
  if (ctx.scope.noclobber) {
    for (const r of call.redirects.filter((x) => x.op === '>' || x.op === '&>')) {
      t.set(t.abs(r.target), undefined)
    }
  }
}
