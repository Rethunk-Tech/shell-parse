// Runs of files an in-place edit may have rewritten without naming each: a glob, a word only the run knows, or
// the names xargs passes on.
import { SHELLS } from './shellCall.ts'
import { type Call, DYN } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'
import { editTargets } from './writes.ts'

const PATTERN_PART = /(\0|\*|\?|\[[^\]/]*\]|\{[^{}/]*,[^{}/]*\})/u
const REGEX_SPECIAL = /[.*+?^${}()|[\]\\]/gu
// What a class no RegExp takes may name.
const ANY_PATH = /^/u
const escaped = (text: string) => text.replace(REGEX_SPECIAL, '\\$&')
// xargs and `find -exec` put a name where `{}` stands, which only the run knows.
const unnamed = (word: string) => word.replaceAll('{}', DYN)
const isPattern = (path: string) => PATTERN_PART.test(unnamed(path))
const partSource = (part: string) => {
  if (part === DYN) {
    return '.*'
  }
  if (part === '*' || part === '?') {
    return part === '*' ? '[^/]*' : '[^/]'
  }
  if (part.startsWith('{')) {
    return `(?:${part.slice(1, -1).split(',').map(escaped).join('|')})`
  }
  return part.replace('[!', '[^')
}
// The paths a glob, or a word only the run knows, may name.
const pathPattern = (path: string) => {
  const parts = unnamed(path).split(PATTERN_PART)
  try {
    return new RegExp(
      `^${parts.map((p, i) => (i % 2 ? partSource(p) : escaped(p))).join('')}$`,
      'su',
    )
  } catch {
    return ANY_PATH
  }
}
type Edit = { at: number; path: string; match: RegExp }
// The files a call's in-place edit may rewrite without naming each.
const patternEdits = (c: Call, at: number): Edit[] =>
  editTargets(c).map((t) => {
    // A word that starts unknown may be absolute, so nothing is put before it.
    const path = unnamed(t).startsWith(DYN) ? t : (joinPath(c.cwd, t) ?? `${DYN}/${t}`)
    return { at, path, match: pathPattern(path) }
  })
const editedBefore = (edits: Edit[], run: string, at: number) =>
  edits.some(
    (e) =>
      e.at < at &&
      (e.match.test(run) ||
        (isPattern(run) && (isPattern(e.path) || pathPattern(run).test(e.path)))),
  )
// A shell that takes its script from the names xargs hands it: flags only, none of them a syntax check.
const XARGS_FLAG = /^-(?!-?$)[^cn]*$/u
const runsNamed = (c: Call) =>
  c.stdinArgs && SHELLS.has(c.name) && c.argv.slice(1).every((a) => XARGS_FLAG.test(a.value ?? ''))
const NAMED_SCRIPTS = 'the scripts xargs passes a shell'
/** The edits of the calls seen so far, and the runs of a text no one can name after one (`lost`). */
export const editedRuns = () => {
  const edits: Edit[] = []
  const lost = new Set<string>()
  const before = (at: number) => edits.some((e) => e.at < at)
  return {
    lost,
    /** Takes in the call at index `at`. */
    note(c: Call, at: number) {
      edits.push(...patternEdits(c, at))
      if (runsNamed(c) && before(at)) {
        lost.add(NAMED_SCRIPTS)
      }
    },
    /** Whether an edit before the call at `at` may have rewritten `run`. */
    rewrote(run: string, at: number) {
      const edited = editedBefore(edits, run, at)
      if (edited && isPattern(run)) {
        lost.add(run)
      }
      return edited
    },
  }
}
