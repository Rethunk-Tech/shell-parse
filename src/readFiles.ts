// Finds the script files, sourced files and make/npm/just recipes a command runs, reads them through an
// injected FileReader and completes the parse with their text, so `bash x.sh` reads as the calls x.sh makes.

import { buildFiles, cutFiles } from './boundedFiles.ts'
import { throughWorktrees, worktreeMade } from './checkouts.ts'
import { editedRuns } from './editedRuns.ts'
import { walkCalls as commandsOf } from './envArray.ts'
import { pythonModuleFiles, scriptOperand } from './inlineCode.ts'
import { launcherScripts } from './launcherScripts.ts'
import { notePhysical, noteStale, type Run, throughLinks } from './linkedPaths.ts'
import { commandsResolved } from './realPaths.ts'
import { recipeBody } from './recipeBody.ts'
import {
  execFileOf,
  inDir,
  isShScript,
  noteRecipeDir,
  type Recipe,
  recipesOf,
  selectsWorkspace,
  workspacePatterns,
} from './scriptFile.ts'
import { readCapped, takenFromPath } from './scriptRead.ts'
import { type AsyncParse, completeAsync, completionCut, type Read, scriptOfAsync } from './shell.ts'
import { SHELLS, scriptFileOf, shellFlags } from './shellCall.ts'
import { isDefinitionCall } from './shellExport.ts'
import {
  CALLS_CUT,
  type Call,
  DYN,
  MAX_CALLS,
  nestedKey,
  type Script,
  type ShellEnv,
  type WalkOptions,
} from './shellNodes.ts'
import { dirName } from './shellPath.ts'
import { joinPath, UNKNOWN_MARK } from './shellWords.ts'
import { spellReadSources } from './sourcedPaths.ts'
import { isString, readJson } from './util.ts'
import { tick } from './walkSteps.ts'
import { namedWrittenBy, type WriteOptions, writtenBy, writtenDirs } from './writes.ts'

/** The reads the loop makes; a rejected promise means the path is unreadable. */
export type FileReader = {
  exists(path: string): Promise<boolean>
  stat(path: string): Promise<{ kind: 'file' | 'dir' | 'other'; size: number }>
  read(path: string): Promise<string>
  /** The first `length` bytes of a file. */
  readHead(path: string, length: number): Promise<Uint8Array>
  /** The path with every symlink followed; rejects when it is missing. Without it `$(realpath X)` stays unknown. */
  realpath?(path: string): Promise<string>
  /** Entry names, not paths. */
  list(dir: string): Promise<string[]>
  /**
   * The text of the file at `path`, relative to `repo`, in commit `rev` (`git -C repo cat-file blob rev:./path`);
   * undefined when there is no such file, null when it cannot be read (too long, timed out), which leaves it
   * unread. Without it a new worktree's files read as the current checkout's.
   */
  show?(repo: string, rev: string, path: string): Promise<string | null | undefined>
}
export interface ReadFilesOptions extends WalkOptions {
  /** Rounds of reading before the files left are reported by `unreadScripts`. Default 5. */
  passes?: number
  /** Bytes past which a file is read only to tell a compiled program (read as empty) from a script. Default 1,000,000. */
  fileCap?: number
  /** True for inline interpreter code that must not count as building a file (a caller's own spawn/delete check). */
  inlineRefuses?: (code: string) => boolean
  /** Passed to the write reader the loop uses to tell which files a command writes before it runs them. */
  writes?: WriteOptions
}

// Writers of a file's mode, owner or times, which leave its text, and ln, whose target the walk follows.
const KEEPS_TEXT = new Set(['chmod', 'chown', 'chgrp', 'touch', 'ln'])
const DEFAULT_PASSES = 5
const DEFAULT_FILE_CAP = 1_000_000
type RecipeIo = { reader: FileReader; cap: number }
// Whether the command is the recipe's alone, and the files map the recipe's text is kept in.
type Reading = { lone: boolean; files: Map<string, string> }
// A workspace pattern patternDirs cannot expand: any wildcard but a whole or last `*`.
const PARTIAL_PATTERN = /[?[\]{}]|\*(?!\/*$)|[^/]\*/u
const DOT_SLASH = /^\.\//u
const TRAILING_SLASHES = /\/+$/u

function* ancestors(dir: string): Generator<string> {
  for (let at = dir; ; at = dirName(at)) {
    yield at
    if (at === '/') {
      return
    }
  }
}
async function recipeFile(reader: FileReader, r: Recipe) {
  for (const dir of ancestors(r.dir)) {
    for (const name of r.names) {
      const path = joinPath(dir, name)
      if (path !== undefined && (await reader.exists(path))) {
        return path
      }
    }
    if (!r.up || dir === '/') {
      return r.file
    }
  }
  return r.file
}
// npm reads a package.json past a byte order mark, which JSON.parse refuses.
const unbom = (text: string) => (text.startsWith('\ufeff') ? text.slice(1) : text)
const packageName = (text: string) => {
  const name = (readJson(unbom(text)) as { name?: unknown } | null)?.name
  return isString(name) ? name : undefined
}
async function patternDirs(reader: FileReader, base: string, pattern: string) {
  const clean = pattern.replace(DOT_SLASH, '').replace(TRAILING_SLASHES, '')
  if (clean === '*') {
    return reader.list(base).catch(() => [])
  }
  if (!clean.endsWith('/*')) {
    return clean.includes('*') ? [] : [clean]
  }
  const parent = clean.slice(0, -2)
  if (parent.includes('*')) {
    return []
  }
  const names = await reader.list(joinPath(base, parent) ?? base).catch(() => [])
  return names.map((name) => `${parent}/${name}`)
}
async function workspaceFile(reader: FileReader, cap: number, r: Recipe, selector: string) {
  for (const dir of ancestors(r.dir)) {
    const patterns = workspacePatterns(
      unbom((await readCapped(reader, joinPath(dir, 'package.json') ?? '', cap)) ?? ''),
      (await readCapped(reader, joinPath(dir, 'pnpm-workspace.yaml') ?? '', cap)) ?? '',
    )
    for (const pattern of patterns) {
      for (const rel of await patternDirs(reader, dir, pattern)) {
        const file = joinPath(joinPath(dir, rel) ?? dir, 'package.json')
        const name =
          file === undefined ? undefined : packageName((await readCapped(reader, file, cap)) ?? '')
        if (file !== undefined && selectsWorkspace(selector, name, rel)) {
          return file
        }
      }
    }
  }
  return
}
// The package.json of every workspace the nearest root lists; undefined when a pattern cannot be expanded.
async function workspacePackages(reader: FileReader, cap: number, r: Recipe) {
  for (const dir of ancestors(r.dir)) {
    const patterns = workspacePatterns(
      unbom((await readCapped(reader, joinPath(dir, 'package.json') ?? '', cap)) ?? ''),
      (await readCapped(reader, joinPath(dir, 'pnpm-workspace.yaml') ?? '', cap)) ?? '',
    )
    if (patterns.length === 0) {
      continue
    }
    const files: string[] = []
    for (const pattern of patterns) {
      if (PARTIAL_PATTERN.test(pattern)) {
        return
      }
      for (const rel of await patternDirs(reader, dir, pattern)) {
        const file = joinPath(joinPath(dir, rel) ?? dir, 'package.json')
        if (file !== undefined && (await reader.exists(file))) {
          files.push(file)
        }
      }
    }
    return files
  }
  return
}
// The script of every selected package run together; null when one that must show it does not, or is unread,
// undefined when that may only be because a sibling call has yet to write the workspaces.
async function everyRecipe({ reader, cap }: RecipeIo, r: Recipe, { lone }: Reading) {
  const files = await workspacePackages(reader, cap, r)
  const bodies: string[] = []
  for (const file of files ?? []) {
    const text = await readCapped(reader, file, cap)
    const body = text === undefined ? false : recipeBody('npm', unbom(text), r.target)
    if (body === false || (body === null && r.every === 'all')) {
      return null
    }
    bodies.push(body ? inDir(dirName(file), body) : '')
  }
  if (files?.length) {
    return bodies.filter(Boolean).join('\n')
  }
  return lone || (await reader.exists(r.file)) ? null : undefined
}
const MAKE_INCLUDE = /^[ \t]*(?:-include|sinclude|include)[ \t]+(?<paths>.+)$/u
const WORDS = /\s+/u
const INCLUDE_DEPTH = 4
const LITERAL_PATH = /^[^$*?[\]%]+$/u
const INCLUDE_FILES = 100
const GLOB_NAME = /^(?<dir>[^$*?[\]%]*\/)?(?<name>[^$[\]%/]*[*?][^$[\]%/]*)$/u
const REGEX_CHARS = /[.+^{}()|\\]/gu
// The paths a word of an include line names: itself, or the files its last part matches as a glob.
async function includeWord(reader: FileReader, cwd: string, word: string) {
  if (LITERAL_PATH.test(word)) {
    const path = joinPath(cwd, word)
    return path === undefined ? undefined : [path]
  }
  const { dir = '', name } = GLOB_NAME.exec(word)?.groups ?? {}
  const base = name === undefined ? undefined : joinPath(cwd, dir || '.')
  if (base === undefined || name === undefined) {
    return
  }
  const spelled = name.replace(REGEX_CHARS, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')
  const match = new RegExp(`^${name.startsWith('.') ? '' : '(?!\\.)'}${spelled}$`, 'u')
  const entries = await reader.list(base).catch(() => undefined)
  return entries
    ?.filter((e) => match.test(e))
    .sort()
    .map((e) => joinPath(base, e) ?? e)
}
// The files an include line names that are not in `seen` yet, adding them; `skipped` when only the run knows one.
async function includedPaths(reader: FileReader, words: string[], cwd: string, seen: Set<string>) {
  const found: string[] = []
  let skipped = false
  for (const word of words) {
    if (word.startsWith('#')) {
      break
    }
    const paths = await includeWord(reader, cwd, word)
    skipped ||= paths === undefined
    for (const path of paths ?? []) {
      if (!seen.has(path)) {
        seen.add(path)
        found.push(path)
      }
    }
  }
  return { found, skipped }
}
// A Makefile with each `include` of a literal path replaced by that file's text, as deep as the includes go
// (to a cap), each path once. `skipped` when an include is left out: a path only the run knows (a variable, a
// wildcard), a file over the cap, or one past the depth or file caps.
async function withIncludes(reader: FileReader, cap: number, text: string, cwd: string) {
  let current = text
  let skipped = false
  const seen = new Set<string>()
  for (let depth = 0; ; depth++) {
    const out: string[] = []
    let changed = false
    for (const line of current.split('\n')) {
      const paths = MAKE_INCLUDE.exec(line)?.groups?.paths?.split(WORDS).filter(Boolean)
      if (paths === undefined) {
        out.push(line)
        continue
      }
      changed = true
      const files = await includedPaths(reader, paths, cwd, seen)
      const past = depth >= INCLUDE_DEPTH || seen.size > INCLUDE_FILES
      skipped ||= files.skipped || (past && files.found.length > 0)
      for (const path of past ? [] : files.found) {
        const included = await readCapped(reader, path, cap)
        skipped ||= included === undefined
        out.push(included ?? '')
      }
    }
    current = out.join('\n')
    if (!changed) {
      return { text: current, skipped }
    }
  }
}
const JUST_ELSEWHERE = /^(?:import|mod)\??[ \t]/mu
const JUST_WORD = /^[A-Za-z_][\w-]*$/u
// True when a recipe of this name takes parameters, so the words after it are its arguments.
const takesArguments = (text: string, name: string) =>
  JUST_WORD.test(name) && new RegExp(`^@?${name}[ \\t]+[^:\\s][^:\\n]*:(?!=)`, 'mu').test(text)
// A workspace selector only the runner can expand.
const COMPUTED_SELECTOR = new RegExp(`[*?[\\]{}!${DYN}]`, 'u')
// True when a name the file does not show may still be run: it is defined in a part that was not read.
const definedElsewhere = (r: Recipe, text: string, found: boolean) => {
  if (r.workspace !== undefined && !found) {
    return COMPUTED_SELECTOR.test(r.workspace)
  }
  return (
    r.runner === 'just' &&
    JUST_ELSEWHERE.test(text) &&
    !r.after?.some((name) => takesArguments(text, name))
  )
}
// The files' texts run together; undefined when one is unread.
async function readAll(reader: FileReader, cap: number, files: string[]) {
  const texts: string[] = []
  for (const file of files) {
    const text = await readCapped(reader, file, cap)
    if (text === undefined) {
      return
    }
    texts.push(text)
  }
  return texts.join('\n')
}
async function allExist(reader: FileReader, files: string[]) {
  const found = await Promise.all(files.map((f) => reader.exists(f)))
  return found.every(Boolean)
}
// True when every name is a file there, so no rule is needed to make it.
const areFiles = async (reader: FileReader, cwd: string, names: string[]) =>
  names.length === 0 ||
  (await allExist(
    reader,
    names.map((n) => (n === '' ? '' : (joinPath(cwd, n) ?? ''))),
  ))
// Whether the file is there. npm and just run beside the one they found, up the tree or in a workspace.
async function foundAt(
  reader: FileReader,
  files: Map<string, string>,
  r: Recipe,
  file: string | undefined,
) {
  if (file === undefined || !(await reader.exists(file))) {
    return false
  }
  if (r.workspace !== undefined || (r.up && dirName(file) !== r.dir)) {
    noteRecipeDir(files, r, dirName(file))
  }
  return true
}
// The recipe text, null when the file is over the cap (unread), or undefined when it is not on disk yet and the
// command has other calls that could write it (a one-call write-then-run).
async function readRecipe({ reader, cap }: RecipeIo, r: Recipe, { lone, files: kept }: Reading) {
  // The first makefile's recipe holds what all of them say.
  if (r.makefiles && r.file !== r.makefiles[0]) {
    return ''
  }
  const file =
    r.workspace === undefined
      ? await recipeFile(reader, r)
      : await workspaceFile(reader, cap, r, r.workspace)
  const files = r.makefiles ?? (file === undefined ? [] : [file])
  if (!lone && (file === undefined || !(await allExist(reader, files)))) {
    return
  }
  const raw = await readAll(reader, cap, files)
  if (raw === undefined) {
    return null
  }
  const text = r.runner === 'npm' ? unbom(raw) : raw
  // No file at all leaves make's builtin and file targets alone; a selected workspace not found has its root.
  const found = await foundAt(reader, kept, r, file)
  const onDisk = found || (r.workspace !== undefined && (await reader.exists(r.file)))
  const broken = r.runner === 'npm' && found && readJson(text) === undefined
  if (onDisk && (r.target === DYN || broken)) {
    return null
  }
  const source =
    r.runner === 'make'
      ? await withIncludes(reader, cap, [...r.evals, text].join('\n'), r.cwd)
      : { text, skipped: false }
  const ruleless: string[] = []
  const body = recipeBody(r.runner, source.text, r.target, { overrides: r.vars, ruleless })
  const hidden =
    (body === null && r.named && onDisk && definedElsewhere(r, text, found)) ||
    // What an include was left out of may make a name the rest does not.
    (source.skipped && (body === null || !(await areFiles(reader, r.cwd, ruleless))))
  return body === false || hidden ? null : (body ?? '')
}
// The files the calls interpret (operands, launcher scripts, python modules) and the recipes they run.
function interpretedFiles(
  runs: Call[],
  unread: (p: string | undefined) => p is string,
  source: (p: string) => string,
  runsAt: (p: string, call: number) => void,
) {
  const interpreted = new Set<string>()
  const inModules = new Set<string>()
  const recipes = new Map<string, Recipe>()
  const programs = new Set<string>()
  for (const [i, c] of runs.entries()) {
    const program = scriptOperand(c)?.value
    if (program !== undefined) {
      programs.add(source(joinPath(c.cwd, program) ?? program))
    }
    const operands = [program, ...launcherScripts(c, runs)]
    for (const o of operands) {
      const p = o === undefined ? undefined : (joinPath(c.cwd, o) ?? o)
      if (unread(p)) {
        interpreted.add(source(p))
        runsAt(source(p), i)
      }
    }
    for (const m of pythonModuleFiles(c)) {
      const p = joinPath(c.cwd, m) ?? m
      if (unread(p)) {
        inModules.add(source(p))
        runsAt(source(p), i)
      }
    }
    for (const r of recipesOf(c, undefined)) {
      if (unread(r.key)) {
        recipes.set(r.key, r)
      }
    }
  }
  return { interpreted, inModules, recipes, programs }
}
// A shell looks for a script named without a slash on PATH too. A missing `source` operand is the usual guard
// for an optional file, so only a shell's counts.
const lookedUp = (c: Call, path: string) =>
  SHELLS.has(c.name) &&
  c.argv.slice(1).some(({ value = '' }) => !value.includes('/') && joinPath(c.cwd, value) === path)
// A write in a directory only the run knows is kept under the starting one: so is a run there.
const maybeWritten = (script: Script, c: Call, start: string | undefined) =>
  [scriptFileOf(c, start), execFileOf(c, start)].filter(
    (p) => p !== undefined && script.unknown?.has(p) === true,
  )
// A container's files are not this host's.
const hostCalls = (calls: Call[]) => calls.filter((c) => !c.remote)
async function unreadFiles(
  script: Script,
  opts: WalkOptions,
  { writes, realpath }: { writes: WriteOptions | undefined; realpath: FileReader['realpath'] },
) {
  const runs = hostCalls(commandsOf(script, opts))
  const source = (p: string) => {
    let at = p
    for (let hops = 0; hops < 8 && script.copies?.has(at); hops++) {
      at = script.copies?.get(at) ?? at
    }
    return at
  }
  const unread = (p: string | undefined): p is string =>
    p?.startsWith('/') === true && !script.files?.has(source(p))
  // A call's own cwd is the directory the walk tracked (literal `cd`s followed); after a cd to a computed dir it
  // is unknown, and its relative paths must not be read against the starting directory.
  const ran = new Set<string>()
  const wanted = new Set<string>()
  const named = new Set<string>()
  const firstWrite = new Map<string, number>()
  const edits = editedRuns()
  for (const [i, c] of runs.entries()) {
    edits.note(c, i)
    for (const p of KEEPS_TEXT.has(c.name) ? [] : namedWrittenBy([c], writes)) {
      if (!firstWrite.has(p)) {
        firstWrite.set(p, i)
      }
    }
  }
  // The files a call runs after an earlier one writes them: what is on disk is not what runs.
  const stale = new Set<string>()
  const runsOf: Run[] = []
  // `shell`: the call runs the file as a script. An edit naming no file is not held against an interpreter's
  // program, which the same rewrite of source files would nearly always refuse for nothing.
  const runsAt = (p: string, call: number, shell = false) => {
    runsOf.push([p, call, shell])
  }
  const searched = new Set<string>()
  // A definition lists a function's runs without its writes: where a call of it read the text, that run decides.
  const readByRuns = new Set(runs.map((c) => c.readFile))
  const read = (c: Call, p: string | undefined) =>
    p !== undefined && (p === c.readFile || (isDefinitionCall(c) && readByRuns.has(p)))
  for (const [i, c] of runs.entries()) {
    const scriptFile = scriptFileOf(c, undefined)
    if (scriptFile !== undefined && lookedUp(c, scriptFile)) {
      searched.add(source(scriptFile))
    }
    const exec = execFileOf(c, undefined)
    for (const p of [scriptFile, exec, ...maybeWritten(script, c, opts.cwd)]) {
      if (p !== undefined && !read(c, p)) {
        ran.add(p)
      }
    }
    if (!read(c, scriptFile) && unread(scriptFile)) {
      wanted.add(source(scriptFile))
      runsAt(source(scriptFile), i, true)
    }
    if (!read(c, exec) && unread(exec)) {
      named.add(source(exec))
      runsAt(source(exec), i, true)
    }
  }
  // Each pass over every call runs for a long time on a long script; the loop gets the event loop back between.
  await tick(script.wait)
  const { interpreted, inModules, recipes, programs } = interpretedFiles(
    runs,
    unread,
    source,
    runsAt,
  )
  await noteStale(stale, runsOf, firstWrite, { edits, realpath })
  const modules = new Set([...inModules].filter((p) => !interpreted.has(p)))
  const hidden = [
    ...edits.lost,
    ...[...ran].filter((p) => script.unknown?.has(p) === true || source(p).startsWith('/dev/')),
  ]
  return {
    source,
    wanted,
    named,
    recipes,
    interpreted: new Set([...interpreted, ...modules]),
    modules,
    hidden,
    stale,
    searched,
    programs,
  }
}
// Each recipe's body into files; a file not on disk yet goes to missing, one over the cap to unread.
async function readRecipes(
  io: RecipeIo,
  recipes: Iterable<Recipe>,
  files: Map<string, string>,
  out: { lone: boolean; unread: string[]; missing: string[] },
) {
  for (const r of recipes) {
    const read = r.every ? everyRecipe : readRecipe
    const body = await read(io, r, { lone: out.lone, files })
    if (body === undefined) {
      out.missing.push(r.key)
    } else if (body === null) {
      if (!out.unread.includes(r.file)) {
        out.unread.push(r.file)
      }
    } else {
      files.set(r.key, body)
    }
  }
}
const without = (paths: Set<string>, drop: string[]) =>
  new Set([...paths].filter((p) => !drop.includes(p)))
const tooDeep = new WeakMap<Script, string[]>()
/** The files left unread: cut at the pass limit, or unreadable. */
export const unreadScripts = (script: Script) => tooDeep.get(script) ?? []
const unwritten = new WeakMap<Script, string[]>()
/** The files another call may write that are not there yet. One nothing writes only fails to run. */
export const unwrittenScripts = (script: Script) => unwritten.get(script) ?? []

const isDir = async (reader: FileReader, path: string) =>
  (await reader.stat(path).catch(() => undefined))?.kind === 'dir'
// The endings node tries on a path that names no file.
const NODE_ENDINGS = ['.js', '.cjs', '.mjs', '.json', '.node']
async function hasExtended(reader: FileReader, path: string) {
  const found = await Promise.all(NODE_ENDINGS.map((e) => reader.exists(`${path}${e}`)))
  return found.some(Boolean)
}
// True when the runner runs some other file than the one the operand spells: a directory's entry point or
// node's completed name.
async function runsAnother(
  reader: FileReader,
  path: string,
  at: { present: boolean; program: boolean; written: boolean },
) {
  if (at.present) {
    return at.program && (await isDir(reader, path))
  }
  return !at.written && at.program && (await hasExtended(reader, path))
}
// True when another call may write the file. A python module alone needs a write that names it.
function writtenSoon(
  path: string,
  sets: { wanted: Set<string>; named: Set<string>; modules: Set<string> },
  where: { writes: Set<string> | undefined; named: Set<string> },
) {
  const moduleOnly = sets.modules.has(path) && !sets.wanted.has(path) && !sets.named.has(path)
  return moduleOnly ? where.named.has(path) : (where.writes?.has(path) ?? true)
}
async function fillScriptFiles(
  io: { reader: FileReader; cap: number },
  files: Map<string, string>,
  sets: { wanted: Set<string>; named: Set<string>; interpreted: Set<string>; modules: Set<string> },
  where: {
    lone: boolean
    writes: Set<string> | undefined
    named: Set<string>
    built: Set<string>
    dirs: string[]
    stale: Set<string>
    searched: Set<string>
    programs: Set<string>
    vars: WalkOptions['vars']
  },
) {
  const unread: string[] = []
  const missing: string[] = []
  for (const path of new Set([...sets.wanted, ...sets.named, ...sets.interpreted])) {
    if (where.built.has(path)) {
      continue
    }
    const present = await io.reader.exists(path)
    const found = {
      present,
      program: where.programs.has(path),
      written: where.writes?.has(path) === true,
    }
    if (await runsAnother(io.reader, path, found)) {
      unread.push(path)
      continue
    }
    const inWritten = where.dirs.some((dir) => path.startsWith(dir === '/' ? dir : `${dir}/`))
    const copy =
      present || found.written ? undefined : await takenFromPath(io, path, where, inWritten)
    if (!(copy || where.lone || present)) {
      if (inWritten || writtenSoon(path, sets, where)) {
        missing.push(path)
      } else {
        files.set(path, '')
      }
      continue
    }
    // A stale file's text is not the one on disk.
    const text = copy
      ? copy.text
      : await readCapped(io.reader, where.stale.has(path) ? undefined : path, io.cap)
    if (text === undefined) {
      unread.push(path)
      continue
    }
    const read = sets.wanted.has(path) || sets.interpreted.has(path) || isShScript(text)
    files.set(path, read ? text : '')
  }
  return { unread, missing }
}

// A file run from inside a substitution has its tree before the walk meets it, or the command is walked again.
async function parseAhead(script: Script, parse: AsyncParse, files: Map<string, string>) {
  script.ready ??= new Map()
  for (const file of files.values()) {
    const text = file.replaceAll(DYN, UNKNOWN_MARK)
    const key = nestedKey(text)
    if (isShScript(file) && !script.ready.has(key)) {
      script.ready.set(key, await parse(text, 'bash'))
    }
  }
}
async function readRounds(
  script: Script,
  parse: AsyncParse,
  disk: FileReader,
  opts: ReadFilesOptions = {},
) {
  const {
    passes = DEFAULT_PASSES,
    fileCap = DEFAULT_FILE_CAP,
    inlineRefuses,
    writes,
    ...walk
  } = opts
  tooDeep.delete(script)
  unwritten.delete(script)
  let completed = 0
  // Paths whose `..` crosses a directory link, to the file the kernel opens there.
  const moved = new Map<string, string>()
  for (let pass = 0; pass <= passes; pass++) {
    if (completionCut(script)) {
      return
    }
    // The walk runs here, yielding; the sync readers below then find it memoized.
    await commandsResolved(script, walk, { reader: disk, writes, rounds: passes })
    const found = await unreadFiles(script, walk, { writes, realpath: disk.realpath })
    const { recipes, modules, hidden } = found
    const walked = commandsOf(script, walk)
    const calls = hostCalls(walked)
    if (disk.realpath) {
      await notePhysical(disk.realpath, calls, moved)
    }
    const reader = throughLinks(throughWorktrees(disk, calls.flatMap(worktreeMade)), moved)
    const onDisk = async (p: string) =>
      (await reader.exists(p)) ? readCapped(reader, p, fileCap) : undefined
    if (walked.length >= MAX_CALLS && script.nested.has(CALLS_CUT)) {
      // Already cut: its texts are parsed, but nothing more is read or walked.
      script.cwd = walk.cwd
      await completeAsync(script, parse, walk)
      return
    }
    const asked = new Set([...hidden, ...found.wanted, ...found.named, ...found.interpreted])
    const built = await buildFiles(calls, asked, script, {
      read: onDisk,
      inlineRefuses,
      writes,
      cap: fileCap,
    })
    const stillHidden = [...new Set([...hidden, ...cutFiles(calls, asked, writes)])].filter(
      (p) => !built.has(p),
    )
    // A hidden path's text is not the one on disk (nor is the device it was copied from): it is reported, never read.
    const drop = [...stillHidden, ...stillHidden.map(found.source)]
    const wanted = without(found.wanted, drop)
    const named = without(found.named, drop)
    const interpreted = without(found.interpreted, drop)
    if (wanted.size === 0 && named.size === 0 && recipes.size === 0 && interpreted.size === 0) {
      // Files the command wrote itself were recorded during the walk: complete the parse so their bodies are read too.
      const written = script.files?.size ?? 0
      if (written === completed) {
        if (stillHidden.length > 0) {
          tooDeep.set(script, stillHidden)
        }
        return
      }
      completed = written
      script.cwd = walk.cwd
      await completeAsync(script, parse, walk)
      continue
    }
    if (pass === passes) {
      tooDeep.set(script, [
        ...wanted,
        ...named,
        ...interpreted,
        ...[...recipes.values()].map((r) => r.file),
        ...stillHidden,
      ])
      return
    }
    const files = script.files ?? new Map<string, string>()
    script.files = files
    script.cwd = walk.cwd
    const lone = calls.length <= 1
    const { unread, missing } = await fillScriptFiles(
      { reader, cap: fileCap },
      files,
      { wanted, named, interpreted, modules },
      {
        lone,
        writes: writtenBy(calls, writes),
        named: namedWrittenBy(calls, writes),
        built,
        dirs: calls.flatMap(writtenDirs),
        stale: found.stale,
        searched: found.searched,
        programs: found.programs,
        vars: walk.vars,
      },
    )
    await readRecipes({ reader, cap: fileCap }, recipes.values(), files, { lone, unread, missing })
    if (unread.length > 0 || missing.length > 0) {
      tooDeep.set(script, [...unread, ...stillHidden])
      unwritten.set(script, missing)
      return
    }
    await spellReadSources((p) => reader.exists(p), files, walk.cwd)
    await parseAhead(script, parse, files)
    await completeAsync(script, parse, walk)
    completed = files.size
  }
}

const SOURCES = new Set(['source', '.'])
// The words a call runs as a script: its program, the file a shell is given (not under -c or -n), or sourced.
const scriptWords = ({ name, argv }: Call) => {
  const args = argv.slice(1)
  if (SOURCES.has(name)) {
    return args.slice(0, 1)
  }
  if (!SHELLS.has(name)) {
    return argv.slice(0, 1)
  }
  const { i, dashC } = shellFlags(args)
  const checksOnly = args.slice(0, i).some((a) => SYNTAX_ONLY.test(a.value ?? ''))
  return dashC || checksOnly ? [] : args.slice(i, i + 1)
}
const SYNTAX_ONLY = /^-[a-zA-Z]*n/u
// A script whose path only the run knows, spelled as a file the command also writes: it runs what the command
// wrote there, which no read by path finds.
const runByUnknownPath = (calls: Call[], writes: WriteOptions | undefined) => {
  const written = new Set([...namedWrittenBy(calls, writes)].filter((p) => p.includes(DYN)))
  if (written.size === 0) {
    return []
  }
  return calls.flatMap((c) =>
    scriptWords(c)
      .map((w) => w.text)
      // A word that is wholly unknown names no file; the call itself already says so.
      .filter((t) => t.includes(DYN) && t.replaceAll(DYN, '') !== '')
      .filter((t) => written.has(t) || written.has(joinPath(c.cwd, t) ?? t)),
  )
}
/**
 * Reads every script file and recipe the script runs into `script.files`, a round at a time, and completes
 * the parse with their text. `opts.cwd` is where the command starts; `passes` and `fileCap` bound the work.
 */
export async function readScriptFiles(...args: Parameters<typeof readRounds>): Promise<void> {
  await readRounds(...args)
  const [script, , , opts = {}] = args
  const { passes, fileCap, inlineRefuses, writes, ...walk } = opts
  const hidden = runByUnknownPath(commandsOf(script, walk), writes)
  if (hidden.length > 0) {
    tooDeep.set(script, [...new Set([...unreadScripts(script), ...hidden])])
  }
}

/** `scriptOfAsync`, then `readScriptFiles` with `read.walk` (its cwd falling back to `read.cwd`). */
// biome-ignore lint/complexity/useMaxParams: the argument order is the public contract.
export async function scriptOfFiles(
  command: string,
  parse: AsyncParse,
  reader: FileReader,
  env?: ShellEnv,
  read?: Read,
) {
  const script = await scriptOfAsync(command, parse, env, read)
  if (!script) {
    return
  }
  await readScriptFiles(script, parse, reader, {
    ...read?.walk,
    cwd: read?.walk?.cwd ?? read?.cwd,
  })
  return script
}
