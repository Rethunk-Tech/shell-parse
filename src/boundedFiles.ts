// The text a script file written in the same command can hold, when every writer of it is a route whose output
// is bounded by text the walk can read: a literal echo/printf, sed with only s/d/p/a/i/c, cat/head/tail of
// readable files, and a python program that only reads, slices, replaces and writes. The text is the union of
// the files read and every literal inserted, so judging it covers what the run can leave in the file.
import { PYTHON_NAME, pythonCode, pythonModuleOf } from './inlineCode.ts'
import { execFileOf } from './scriptFile.ts'
import { type Call, DYN, type Script } from './shellNodes.ts'
import { output } from './shellPieces.ts'
import { joinPath } from './shellWords.ts'
import { opaqueWriter, unknownWrite, type WriteOptions, writeTexts } from './writes.ts'

export type Reader = (path: string) => Promise<string | undefined>
type Ctx = {
  calls: Call[]
  read: Reader
  inlineRefuses?: ((code: string) => boolean) | undefined
  writes?: WriteOptions | undefined
  // The length past which a built text is not one the walk reads.
  cap?: number | undefined
}

// Python that runs nothing: no import, dynamic lookup, interpreter hook or os/sys/subprocess/pathlib name.
const PY_RUNS =
  /\b(?:import|from|exec|eval|compile|getattr|setattr|globals|locals|vars|breakpoint|input|os|sys|subprocess|Path|pathlib|shutil|__\w+__)\b/u
const PY_LITERAL_TEXT =
  /(?:"""((?:\\[\s\S]|(?!""")[^\\])*)"""|'''((?:\\[\s\S]|(?!''')[^\\])*)'''|(["'])((?:\\.|(?!\3)[^\\\n])*)\3)/gu
const PY_OPENED = /\bopen\(\s*(?:(["'])([^"'\n]*)\1|(\w+)\s*[,)])/gu
const PY_WRITTEN =
  /\bopen\(\s*(?:(["'])([^"'\n]*)\1|(\w+))\s*,\s*(?:mode\s*=\s*)?["'][rbt]*[wax+]/gu
const PY_NAME = /(?:^|[;\n])[ \t]*(\w+)[ \t]*=[ \t]*(["'])([^"'\n]*)\2/gu
const plainNames = (code: string) =>
  new Map([...code.matchAll(PY_NAME)].map((m) => [m[1] ?? '', m[3]]))
// The files inline python opens to write by a name beside it: `writeTexts` keeps the line for one with no directory.
const namedWrites = (c: Call) => {
  if (!PYTHON_NAME.test(c.name)) {
    return []
  }
  const code = inlineText(c)
  const named = plainNames(code)
  return [...code.matchAll(PY_WRITTEN)].flatMap(
    (m) => absOf(c, m[2] ?? named.get(m[3] ?? '')) ?? [],
  )
}
// A sed script of s, d, p and one-line a/i/c commands: none of them runs or writes anything, so the text
// they insert (a replacement, an appended line) is all the script adds to its input.
const SED_ADDR = String.raw`(?:\d+|\$|/(?:\\.|[^/\\])*/)`
const SED_CMD = new RegExp(
  String.raw`^\s*(?:${SED_ADDR}(?:\s*,\s*${SED_ADDR})?)?\s*!?\s*(?:([dp])|s(.)((?:\\.|(?!\2)[^\\])*)\2((?:\\.|(?!\2)[^\\])*)\2([gpiI\d]*)|([aic])\\?\s?([^\n]*))\s*(?:;|\n|$)`,
  'u',
)
// A mark that keeps text from running. An edit that takes one away can run a line the joined text still shows as a
// comment, so what it builds is not read.
const MARK = /#|\/\/|\/\*|\*\//gu
const marksIn = (text: string) => text.match(MARK)?.length ?? 0
const BARE_MARK = /^(?:\\n|\s)*(?:#+!?|\/\/+|\/\*+|\*+\/)(?:\\n|\s)*$/u
const PY_REPLACE =
  /\.replace\(\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1\s*,\s*(["'])((?:\\.|(?!\3)[^\\\n])*)\3/gu
// A slice from inside a line, which may drop its first characters.
const PY_CUT = /\[\s*-?\d+\s*:/u
const pythonCutsMark = (code: string, literals: string[]) =>
  PY_CUT.test(code) ||
  literals.some((l) => BARE_MARK.test(l)) ||
  [...code.matchAll(PY_REPLACE)].some((m) => marksIn(m[2] ?? '') > marksIn(m[4] ?? ''))
// `s/#.*//` takes the comment along with its mark, and `^.` may match one.
const TO_LINE_END = /#\.\*\$?$/u
const LINE_START = /^\^(?:[.([]|\\\()/u
const sedCutsMark = (pattern: string, insert: string) =>
  marksIn(pattern.replace(TO_LINE_END, '')) > marksIn(insert) || LINE_START.test(pattern)
const sedInserts = (script: string) => {
  const out: string[] = []
  for (let rest = script; rest.trim() !== ''; ) {
    const m = SED_CMD.exec(rest)
    if (!m || (m[3] !== undefined && sedCutsMark(m[3], m[4] ?? ''))) {
      return
    }
    out.push(m[4] ?? m[7] ?? '')
    rest = rest.slice(m[0].length)
  }
  return out
}

const absOf = (c: Call, p: string | undefined) => (p === undefined ? undefined : joinPath(c.cwd, p))
const filesText = async (ctx: Ctx, c: Call, operands: (string | undefined)[]) => {
  const texts = await Promise.all(
    operands.map((p) => (p === undefined ? undefined : ctx.read(absOf(c, p) ?? p))),
  )
  return texts.every((t) => t !== undefined) ? (texts as string[]) : undefined
}
// What a call reads on stdin: its heredoc or fed text, or the stdout of the call before it in its pipe.
const stdinText = (ctx: Ctx, c: Call): Promise<string[] | undefined> | string[] | undefined => {
  const body = c.fed ?? c.redirects.find((r) => r.body)?.body
  if (body) {
    return [body.text]
  }
  const pipe = c.pipes[0]
  const from =
    pipe &&
    ctx.calls.find(
      (p) => p !== c && p.pipes.some((x) => x.id === pipe.id && x.stage === pipe.stage - 1),
    )
  return from ? stdoutText(ctx, from) : undefined
}
const readerText = (ctx: Ctx, c: Call) => {
  const operands: (string | undefined)[] = []
  const args = c.argv.slice(1)
  for (let i = 0; i < args.length; i++) {
    const v = args[i]?.value
    if (v === '-n') {
      i += 1
    } else if (v?.startsWith('-') === true) {
      return
    } else {
      operands.push(v)
    }
  }
  return operands.length === 0 ? stdinText(ctx, c) : filesText(ctx, c, operands)
}
const sedText = async (ctx: Ctx, c: Call) => {
  const scripts: string[] = []
  const operands: (string | undefined)[] = []
  const args = c.argv.slice(1)
  for (const [i, a] of args.entries()) {
    const v = a.value
    if (v === '-e' || v === '-n' || v === '-E' || v === '-r') {
      continue
    }
    if (v?.startsWith('-') === true) {
      return
    }
    const explicit = args.some((x) => x.value === '-e')
    if (args[i - 1]?.value === '-e' || (!explicit && scripts.length === 0)) {
      scripts.push(v ?? DYN)
    } else {
      operands.push(v)
    }
  }
  const inserts = scripts.map((s) => (s.includes(DYN) ? undefined : sedInserts(s)))
  if (scripts.length === 0 || inserts.some((i) => i === undefined)) {
    return
  }
  const input = operands.length === 0 ? await stdinText(ctx, c) : await filesText(ctx, c, operands)
  return input && [...input, ...(inserts.flat() as string[])]
}
const stdoutText = (ctx: Ctx, c: Call): Promise<string[] | undefined> | string[] | undefined => {
  if (c.name === 'echo' || c.name === 'printf') {
    const text = output(c)?.text
    return text === undefined || text.includes(DYN) ? undefined : [text]
  }
  if (c.name === 'cat' || c.name === 'head' || c.name === 'tail') {
    return readerText(ctx, c)
  }
  return c.name === 'sed' ? sedText(ctx, c) : undefined
}
// A python program that only reads files, slices and replaces strings and writes: its source files and every
// literal it holds, also run together as the concatenation can join them.
const inlineText = (c: Call) =>
  [
    ...c.argv
      .slice(1)
      .filter((a) => !(a.value ?? '-').startsWith('-'))
      .map((a) => a.text),
    ...c.redirects.flatMap((r) => r.body?.text ?? []),
  ].join('\n')
const PY_ESCAPE = /\\(?:\n|x([\da-fA-F]{2})|u([\da-fA-F]{4})|([\s\S]))/gu
const PY_CONTROL: Record<string, string> = { n: '\n', t: '\t', r: '\r' }
const unescaped = (text: string) =>
  text.replace(PY_ESCAPE, (_, x?: string, u?: string, one?: string) =>
    one === undefined
      ? String.fromCharCode(Number.parseInt(x ?? u ?? '20', 16))
      : (PY_CONTROL[one] ?? one),
  )
const PY_RAW = /[rR][bB]?$/u
const literalsOf = (code: string) =>
  [...code.matchAll(PY_LITERAL_TEXT)].map((m) => {
    const text = m[1] ?? m[2] ?? m[4] ?? ''
    return PY_RAW.test(code.slice(Math.max(0, m.index - 2), m.index)) ? text : unescaped(text)
  })
const pythonText = async (ctx: Ctx, c: Call, path: string) => {
  const code = inlineText(c)
  if (
    c.argv.some((a) => a.value === undefined) ||
    PY_RUNS.test(pythonCode(code)) ||
    ctx.inlineRefuses?.(code) === true
  ) {
    return
  }
  const literals = literalsOf(code)
  if (pythonCutsMark(code, literals)) {
    return
  }
  const named = plainNames(code)
  const sources = [...code.matchAll(PY_OPENED)].map((m) => absOf(c, m[2] ?? named.get(m[3] ?? '')))
  const read = await filesText(
    ctx,
    c,
    sources.filter((s) => s !== path),
  )
  return read && [...read, ...literals, literals.join('')]
}
const writerText = (ctx: Ctx, c: Call, path: string) =>
  PYTHON_NAME.test(c.name) ? pythonText(ctx, c, path) : stdoutText(ctx, c)

// What each path asks of the calls, read off them once: a chain's calls run to tens of thousands and the
// paths to dozens, so a scan per path is their product.
type Index = {
  writers: Map<string, Call[]>
  // Writers only `namedWrites` finds: a text they leave unknown is read from the disk as before.
  named: Map<string, Call[]>
  opaque: Call[]
  ran: Map<string, number>
  venvs: number[]
}
const indexes = new WeakMap<Call[], Map<WriteOptions | undefined, Index>>()
const indexOf = (calls: Call[], writes?: WriteOptions) => {
  let byWrites = indexes.get(calls)
  if (!byWrites) {
    byWrites = new Map()
    indexes.set(calls, byWrites)
  }
  const kept = byWrites.get(writes)
  if (kept) {
    return kept
  }
  const index: Index = {
    writers: new Map(),
    named: new Map(),
    opaque: [],
    ran: new Map(),
    venvs: [],
  }
  calls.forEach((c, i) => {
    for (const path of new Set(writeTexts(c, writes).map((t) => absOf(c, t)))) {
      if (path !== undefined) {
        const list = index.writers.get(path)
        if (list) {
          list.push(c)
        } else {
          index.writers.set(path, [c])
        }
      }
    }
    for (const path of new Set(namedWrites(c))) {
      index.named.set(path, [...(index.named.get(path) ?? []), c])
    }
    if (opaqueWriter(c) || unknownWrite(c)) {
      index.opaque.push(c)
    }
    const run = execFileOf(c, undefined)
    if (run !== undefined && !index.ran.has(run)) {
      index.ran.set(run, i)
    }
    if (pythonModuleOf(c)?.name === 'venv') {
      index.venvs.push(i)
    }
  })
  byWrites.set(writes, index)
  return index
}

async function boundedText(ctx: Ctx, path: string) {
  const index = indexOf(ctx.calls, ctx.writes)
  const known = index.writers.get(path) ?? []
  const writers = [...known, ...(index.named.get(path) ?? []).filter((c) => !known.includes(c))]
  const other = index.opaque.some((c) => !writers.includes(c))
  if (writers.length === 0 || other) {
    return
  }
  const parts = await Promise.all(writers.map((c) => writerText(ctx, c, path)))
  // What the file holds already stays in it when a writer appends, so it counts whether or not one does.
  const held = (await ctx.read(path)) ?? ''
  const text = parts.every((p) => p !== undefined) ? [held, ...parts.flat()].join('\n') : undefined
  return text !== undefined && text.length > (ctx.cap ?? Number.POSITIVE_INFINITY)
    ? undefined
    : text
}

// The walk re-records every write it reaches (a redirect of a call whose output it cannot know deletes the file
// body), so a body the command is judged to build is pinned: the walk's writes to its path change nothing.
class PinnedFiles extends Map<string, string> {
  readonly pinned = new Set<string>()
  override set(k: string, v: string) {
    return this.pinned.has(k) ? this : super.set(k, v)
  }
  override delete(k: string) {
    return this.pinned.has(k) ? false : super.delete(k)
  }
  pin(k: string, v: string) {
    this.pinned.add(k)
    super.set(k, v)
  }
}
// defineProperty, not `set.add = …`: the mod's host freezes Set.prototype, and assigning over a frozen
// inherited method throws.
const pinnedSet = (pinned: Set<string>) => {
  const set = new Set<string>()
  const add = set.add.bind(set)
  Object.defineProperty(set, 'add', { value: (k: string) => (pinned.has(k) ? set : add(k)) })
  return set
}

const VENV_FLAGS = new Set([
  '--clear',
  '--copies',
  '--symlinks',
  '--system-site-packages',
  '--without-pip',
  '--upgrade',
  '--upgrade-deps',
])
const VENV_PYTHON = /^python(?:3|\d+\.\d+)?$/u
// A literal venv creates these interpreter links, provided nothing else writes them before their run.
const venvCreates = (c: Call, path: string) => {
  if (pythonModuleOf(c)?.name !== 'venv') {
    return false
  }
  const at = c.argv.findIndex((a) => a.value === '-m')
  if (at < 0) {
    return false
  }
  const args = c.argv.slice(at + 2)
  if (
    args.some((a) => a.value === undefined || (a.value.startsWith('-') && !VENV_FLAGS.has(a.value)))
  ) {
    return false
  }
  return args.some((a) => {
    const dir = a.value && !a.value.startsWith('-') ? joinPath(c.cwd, a.value) : undefined
    const prefix = `${dir}/bin/`
    return (
      dir !== undefined && path.startsWith(prefix) && VENV_PYTHON.test(path.slice(prefix.length))
    )
  })
}
const venvLink = async (calls: Call[], path: string, read: Reader, writes?: WriteOptions) => {
  const index = indexOf(calls, writes)
  const run = index.ran.get(path) ?? -1
  const creator = index.venvs.find((i) => venvCreates(calls[i] as Call, path)) ?? -1
  const call = calls[creator]
  if (call && !pythonModuleOf(call)?.isolated) {
    const candidates = ['venv.py', 'venv/__main__.py'].map((p) => absOf(call, p))
    if (
      candidates.some((p) => p === undefined) ||
      (await Promise.all(candidates.map((p) => read(p ?? '')))).some(
        (text) => text !== undefined,
      ) ||
      calls
        .slice(0, creator)
        .some(
          (c) =>
            opaqueWriter(c) ||
            unknownWrite(c) ||
            writeTexts(c, writes).some((t) => candidates.includes(absOf(c, t))),
        )
    ) {
      return false
    }
  }
  return (
    creator >= 0 &&
    run > creator &&
    !calls.slice(creator + 1, run).some((c) => opaqueWriter(c) || unknownWrite(c)) &&
    !index.writers.has(path)
  )
}

// Pins the text of each path the command builds from readable sources as the file's body (so it is read as a
// written-out script is), and returns those paths.
// A file whose run cannot be judged: python leaves it without a comment mark it had.
const cutByName = (ctx: Ctx, path: string) =>
  (indexOf(ctx.calls, ctx.writes).named.get(path) ?? []).some((c) => {
    const code = inlineText(c)
    return pythonCutsMark(code, literalsOf(code))
  })
export async function buildFiles(
  calls: Call[],
  paths: Iterable<string>,
  script: Script,
  io: {
    read: Reader
    inlineRefuses?: ((code: string) => boolean) | undefined
    writes?: WriteOptions | undefined
    cap?: number | undefined
  },
) {
  const { read } = io
  if (!(script.files instanceof PinnedFiles)) {
    const files = new PinnedFiles()
    for (const [k, v] of script.files ?? []) {
      files.set(k, v)
    }
    script.files = files
    const unknown = pinnedSet(files.pinned)
    for (const k of script.unknown ?? []) {
      unknown.add(k)
    }
    script.unknown = unknown
  }
  const files = script.files as PinnedFiles
  const built = new Set<string>()
  const cut: string[] = []
  const ctx = {
    calls,
    read: async (p: string) => files.get(p) ?? read(p),
    inlineRefuses: io.inlineRefuses,
    writes: io.writes,
    cap: io.cap,
  }
  for (const path of new Set(paths)) {
    const text =
      (await boundedText(ctx, path)) ??
      ((await venvLink(calls, path, read, io.writes)) && (await read(path)) === undefined
        ? ''
        : undefined)
    if (text !== undefined) {
      files.pin(path, text)
      script.unknown?.delete(path)
      built.add(path)
    } else if (cutByName(ctx, path)) {
      cut.push(path)
    }
  }
  return { built, cut }
}
