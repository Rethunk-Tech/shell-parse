// A `source`/`.` whose path is a variable the script itself sets from its own location: `$(dirname "$0")`,
// `${BASH_SOURCE%/*}`, `git rev-parse --show-toplevel`, or a literal path. The walk cannot follow a variable,
// so it reports the source as a program only the run knows; resolving it here lets readFiles read the
// sourced file as it reads a literal one. A path that stays unknown keeps the refusal.

import { dirName } from './shellPath.ts'

const squote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`

// What a script knows of its own place: its path, the directory holding it, and the root of the repository it
// sits in. Each undefined when only the run would know.
export type OwnPath = {
  file: string | undefined
  dir: string | undefined
  repo: string | undefined
}

// One variable in a word: `$NAME`, `${NAME}`, or `${BASH_SOURCE%/*}`, which is the script's own directory.
const VAR = /\$(?:\{(?<braced>[^}]*)\}|(?<bare>[A-Za-z_]\w*))/gu
const SELF = '(?:\\$0|\\$\\{?BASH_SOURCE(?:\\[0\\])?\\}?|\\$BASH_SOURCE)'
// The script's own directory: `dirname "$0"`, `dirname "${BASH_SOURCE[0]}"`, `${BASH_SOURCE%/*}`.
const OWN_DIR = new RegExp(
  `^(?:dirname\\s+"?${SELF}"?|\\$\\{BASH_SOURCE(?:\\[0\\])?%{1,2}/\\*\\}|\\$BASH_SOURCE%{1,2}/\\*)$`,
  'u',
)
const SPACE = /\s/u
const OWN_FILE = new RegExp(`^${SELF}$`, 'u')
const REPO_ROOT = /^git\s+rev-parse\s+--show-toplevel$/u
// `cd <dir> && pwd`, the dir kept as written since it may hold a substitution of its own.
const CD = /^cd\s+(?<dir>.+?)\s*&&\s*pwd$/u
const ASSIGN =
  /^[ \t]*(?:export[ \t]+|readonly[ \t]+|declare[ \t]+(?:-\w+[ \t]+)*)?(?<name>[A-Za-z_]\w*)=(?<value>.*)$/u
// A value still inside its quotes.
const UNQUOTE = /^["']([\s\S]*)["']$/u
const unquote = (text: string) => UNQUOTE.exec(text.trim())?.[1]?.trim() ?? text.trim()

// A path with `.` and `..` resolved and no trailing slash, as `cd` and `pwd` leave it.
export const normalise = (path: string) => {
  const parts: string[] = []
  for (const p of path.split('/')) {
    if (p === '' || p === '.') {
      continue
    }
    if (p === '..') {
      parts.pop()
      continue
    }
    parts.push(p)
  }
  return `/${parts.join('/')}`
}
// A `$(...)` at the start of `text`, its inner text and what follows it: `$(dirname "$0")/..` is
// (`dirname "$0"`, `/..`). Undefined when the text does not start with one.
const leadingSubst = (text: string) => {
  if (!text.startsWith('$(')) {
    return
  }
  let depth = 0
  for (let i = 1; i < text.length; i += 1) {
    if (text[i] === '(') {
      depth += 1
    } else if (text[i] === ')') {
      depth -= 1
      if (depth === 0) {
        return { inner: text.slice(2, i), rest: text.slice(i + 1) }
      }
    }
  }
  return
}
// The directory a substitution's command prints, when the script itself can say: its own directory, its
// repository root, or `cd <somewhere> && pwd` over either.
const commandDir = (inner: string, own: OwnPath): string | undefined => {
  if (OWN_DIR.test(inner)) {
    return own.dir
  }
  if (REPO_ROOT.test(inner)) {
    return own.repo
  }
  const cd = CD.exec(inner)?.groups?.dir
  const parts = cd === undefined ? undefined : leadingSubst(unquote(cd))
  if (parts === undefined) {
    return undefined
  }
  return substDir(parts, own)
}
// A word after the substitution is a path below what it prints (`"$(dirname "$0")/sub"`).
const substDir = (parts: { inner: string; rest: string }, own: OwnPath) => {
  const start = commandDir(parts.inner.trim(), own)
  // A space after the substitution ends this assignment: what follows is the next one on the line.
  const rest = parts.rest.split(SPACE)[0] ?? ''
  return start === undefined ? undefined : normalise(start + rest)
}
// What an assignment's right-hand side holds: the script's own directory, file or repository root, a path below
// one of them, or a literal absolute path. Undefined for a command or a name only the run knows.
const locate = (value: string, own: OwnPath): string | undefined => {
  const text = unquote(value)
  if (OWN_DIR.test(text)) {
    return own.dir
  }
  if (OWN_FILE.test(text)) {
    return own.file
  }
  if (text.startsWith('/') && !text.includes('$')) {
    return normalise(text)
  }
  const parts = leadingSubst(text)
  if (parts === undefined) {
    return undefined
  }
  return substDir(parts, own)
}
const COMMENT = /^\s*(?:#.*)?$/u
const WORD_END = /[\s;&|<>]/u
// An assignment's value when it is all its line says: one word, then nothing but a comment.
const wholeValue = (rest: string) => {
  const open: string[] = []
  let i = 0
  for (; i < rest.length; i += 1) {
    const ch = rest[i] as string
    const top = open.at(-1)
    if (ch === '\\' && top !== "'") {
      i += 1
    } else if (ch === top || (ch === ')' && top === '(')) {
      open.pop()
    } else if (top !== "'" && ch === '$' && rest[i + 1] === '(') {
      open.push('(')
      i += 1
    } else if (top !== "'" && (ch === '"' || (ch === "'" && top !== '"') || ch === '(')) {
      open.push(ch)
    } else if (open.length === 0 && WORD_END.test(ch)) {
      break
    }
  }
  return COMMENT.test(rest.slice(i)) ? rest.slice(0, i) : undefined
}
// Every name a script assigns or reads into, anywhere in it: how often, and the value of a line that assigns it.
const WRITTEN = /(?<![\w$-])([A-Za-z_]\w*)\+?=/gu
const READ = /(?<![\w-])read[ \t]+([^\n;&|<>#]*)/gu
const NAME = /[A-Za-z_]\w*/gu
const LOCAL = /^[ \t]+local[ \t]+(?<names>.*)$/u
const FUNCTION_END = /^[)}]/u
// The text with each name a function declares `local` renamed until the line that closes the function: such a
// name is not the script's own, whatever the function assigns to it. Every offset stays as it was.
const hideLocals = (text: string) => {
  let names = new Set<string>()
  const lines = text.split('\n').map((line) => {
    if (FUNCTION_END.test(line)) {
      names = new Set()
    }
    for (const word of LOCAL.exec(line)?.groups?.names?.split(SPACE) ?? []) {
      const name = word.match(NAME)?.[0]
      if (name !== undefined && word.startsWith(name)) {
        names.add(name)
      }
    }
    return names.size === 0
      ? line
      : line.replace(NAME, (name) => (names.has(name) ? '_'.repeat(name.length) : name))
  })
  return lines.join('\n')
}
const assignmentsIn = (text: string) => {
  const times = new Map<string, number>()
  const note = (name: string) => times.set(name, (times.get(name) ?? 0) + 1)
  for (const m of text.matchAll(WRITTEN)) {
    note(m[1] ?? '')
  }
  for (const m of text.matchAll(READ)) {
    for (const name of m[1]?.match(NAME) ?? []) {
      // Read into: never a value the script holds.
      note(name)
      note(name)
    }
  }
  const values = new Map<string, { at: number; value: string }>()
  let at = 0
  for (const line of text.split('\n')) {
    const { name, value: rest } = ASSIGN.exec(line)?.groups ?? {}
    const value = rest === undefined ? undefined : wholeValue(rest)
    if (name !== undefined && value !== undefined && times.get(name) === 1) {
      values.set(name, { at, value })
    }
    at += line.length + 1
  }
  return values
}
type Assignments = ReturnType<typeof assignmentsIn>
// The value `name` holds at the byte `before`, when the script assigns it that once.
const assignedIn = (all: Assignments, name: string, before: number | undefined) => {
  const found = all.get(name)
  return found && (before === undefined || found.at <= before) ? found.value : undefined
}
// The script's own directory or file, for a variable that is one of them spelled whole; undefined otherwise.
const ownWord = (whole: string, own: OwnPath) => {
  if (OWN_DIR.test(whole)) {
    return own.dir
  }
  return OWN_FILE.test(whole) ? own.file : undefined
}
// The absolute path a source's word names, when every variable in it was set by the script itself; undefined
// when the path stays unknown (a command's output, an inherited name, a name set after the source).
export const sourcedPath = (
  text: string,
  word: string,
  at: { offset: number | undefined; own: OwnPath; assignments?: Assignments },
): string | undefined => {
  let { assignments } = at
  const raw = unquote(word)
  // A whole-word substitution (`cd "$(git rev-parse --show-toplevel)"`) names the place itself.
  if (raw.startsWith('$(')) {
    return locate(raw, at.own)
  }
  let unknown = false
  const path = raw.replace(VAR, (whole, braced: string | undefined, bare: string | undefined) => {
    const own = ownWord(whole, at.own)
    if (own !== undefined) {
      return own
    }
    const name = (braced ?? bare ?? '').trim()
    assignments ??= assignmentsIn(text)
    const value = name === '' ? undefined : assignedIn(assignments, name, at.offset)
    const found = value === undefined ? undefined : locate(value, at.own)
    if (found === undefined) {
      unknown = true
      return whole
    }
    return found
  })
  return unknown || !path.startsWith('/') ? undefined : normalise(path)
}

// A source line in a script's text: `source WORD` or `. WORD` at a command position. A `cd WORD` (`cd "$ROOT"`)
// is spelled the same way, so the calls after it run in a known directory, not one only the run knows.
const SOURCE_LINE =
  /(?:^|[;&|({])[ \t]*(?:source|\.|cd|pushd)[ \t]+(?<word>"[^"\n]*"|'[^'\n]*'|\S+)/gmu
// The script text with each source whose path the script itself sets (`"$REPO_ROOT/scripts/x.sh"`) spelling
// that path out, so the walk reads the file as it reads a literal one. A path that stays unknown is left as it
// is: it stays unread.
export const spellSources = (text: string, own: OwnPath) => {
  const known: { at: number; word: string }[] = []
  const shown = hideLocals(text)
  for (const m of shown.matchAll(SOURCE_LINE)) {
    const word = m.groups?.word
    if (m.index !== undefined && word !== undefined) {
      known.push({ at: m.index, word })
    }
  }
  let out = text
  const assignments = assignmentsIn(shown)
  // Back to front, so each replacement leaves the offsets before it untouched.
  for (const { at, word } of known.reverse()) {
    const path = word.includes('$')
      ? sourcedPath(shown, word, { offset: at, own, assignments })
      : undefined
    if (path === undefined) {
      continue
    }
    const start = at + out.slice(at).indexOf(word)
    out = `${out.slice(0, start)}${squote(path)}${out.slice(start + word.length)}`
  }
  return out
}

// The nearest of `from` and its parents holding a .git, read from disk: where git calls the top level.
async function repoOf(exists: (p: string) => Promise<boolean>, from: string | undefined) {
  if (from === undefined) {
    return
  }
  for (let at = from; ; at = dirName(at)) {
    if (await exists(`${at}/.git`)) {
      return at
    }
    if (at === '/') {
      return
    }
  }
}
// A script file's own `source "$REPO_ROOT/scripts/x.sh"` spells that path out in the text the walk reads, so
// the sourced file is read as a literal one is. One still naming an inherited or computed variable is left as
// written, and it stays unread.
export async function spellReadSources(
  exists: (p: string) => Promise<boolean>,
  files: Map<string, string>,
  cwd?: string | undefined,
) {
  const repo = await repoOf(exists, cwd)
  for (const [path, text] of files) {
    if (!text.includes('$')) {
      continue
    }
    const spelled = spellSources(text, { file: path, dir: dirName(path), repo })
    if (spelled !== text) {
      files.set(path, spelled)
    }
  }
}
