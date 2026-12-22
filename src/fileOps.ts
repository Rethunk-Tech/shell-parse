// Script files a command writes before it runs them: what a redirect, tee, cp, mv, ln or base64 -d leaves in
// a file, so the run is read as the body that will be there.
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
} from './shellNodes.ts'
import { output } from './shellPieces.ts'
import { type Ctx, joinPath, nameOf, type W } from './shellWords.ts'
import { noteRead } from './walkMemo.ts'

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
// A redirect that writes a file: `>`, `>|`, `<>`, `&>` and the stdout+stderr form `>& file`. A descriptor copy or
// close (`2>&1`, `>&2`, `>&-`) names no file.
const DESCRIPTOR = /^(?:\d+-?|-)$/u
export const writesRedirect = (r: Redirect) =>
  r.op.includes('>') && !(r.op === '>&' && DESCRIPTOR.test(r.target?.value ?? ''))
const stdoutRedirect = (r: Redirect) => writesRedirect(r) && (r.fd === undefined || r.fd === '1')
// `>>` and `&>>` add to what the file holds.
const appending = (r: Redirect) => r.op === '>>' || r.op === '&>>'
// `tee -a` adds to each file rather than replacing it.
const TEE_APPEND = new Set(['-a', '--append'])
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
// Whether a redirected compound or a function body holds a branch, so which calls write through it is not certain.
const BRANCHES = new WeakMap<Script, { nested: number; found: boolean }>()
const BRANCHING = new Set(['IfClause', 'WhileClause', 'CaseClause'])
const branches = (script: Script) => {
  let known = BRANCHES.get(script)
  if (known?.nested !== script.nested.size) {
    let found = false
    const inside = (n: Node) => {
      found ||= BRANCHING.has(String(n.Type)) || (n.Type === 'BinaryCmd' && opName(n) !== '|')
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
// What a call's `> file` leaves in the file, when the call is one whose output is written out.
const redirected = (call: Call, args: Word[], fed: Piece | undefined) => {
  // A redirect with no command (`> file`) writes nothing, so the file is empty.
  if (call.argv.length === 0) {
    return ''
  }
  const decoding = call.name === 'base64' && call.argv.some((a) => DECODE.has(a.value ?? ''))
  if (!decoding) {
    return output(call)?.text
  }
  return args.length === 0 ? decode64(fed?.text ?? '') : undefined
}
export const recordFileOps = (w: W, call: Call, own: Redirect[], ctx: Ctx) => {
  // Defining a function runs nothing: a call to it records what it writes.
  if (ctx.defining) {
    return
  }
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
  const set = (path: string | undefined, text: string | undefined, append = false, nth = 0) => {
    if (path === undefined) {
      return
    }
    noteRead(script, path)
    copies.delete(path)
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
    if (from !== undefined && files.has(from)) {
      set(to, files.get(from))
    } else if (from === undefined || unknown.has(from)) {
      set(to, undefined)
    } else {
      files.delete(to)
      unknown.delete(to)
      copies.set(to, from)
    }
  }
  // The call's write through its stdout redirect, after the compounds around it have opened theirs.
  const writeOut = (into: Redirect | undefined, text: () => string | undefined) => {
    for (const r of call.redirects) {
      if (r !== into &&!own.includes(r) && stdoutRedirect(r) && !OPENINGS.has(r)) {
        OPENINGS.set(r, 1)
        if (!appending(r)) {
          set(abs(r.target), '')
        }
      }
    }
    if (into === undefined) {
      return
    }
    const nth = OPENINGS.get(into) ?? 0
    OPENINGS.set(into, nth + 1)
    const unsure = !own.includes(into) && ((call.loop && call.bounded !== true) || branches(script))
    set(abs(into.target), unsure ? undefined : text(), appending(into) || nth > 0, nth)
  }
  const fed = own.find((r) => r.body && (r.fd === undefined || r.fd === '0'))?.body ?? ctx.stdin
  const args = call.argv.slice(1).filter((a) => !(a.value ?? '').startsWith('-'))
  // A call with no words has no output for an enclosing compound's redirect: only its own empties a file.
  const target = (call.argv.length === 0 ? own : call.redirects).find(stdoutRedirect)
  if (call.name === 'tee') {
    const append = call.argv.some((a) => TEE_APPEND.has(a.value ?? ''))
    for (const a of args) {
      set(abs(a), fed?.text, append)
    }
  } else if (COPIERS.has(call.name) && args.length >= 2) {
    // With more than two operands the last is a directory, and each source lands in it under its own name.
    const dir = abs(args.at(-1))
    for (const a of args.slice(0, -1)) {
      const to = args.length === 2 || dir === undefined ? dir : joinPath(dir, nameOf(a))
      if (to !== undefined) {
        copy(abs(a), to)
      }
    }
  } else {
    writeOut(target, () => redirected(call, args, fed))
  }
}
