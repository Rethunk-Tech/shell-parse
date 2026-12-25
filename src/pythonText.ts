// Inline python as the write-then-run reading sees it: its strings apart from its code, the files it opens to
// write by a name beside them, and whether an edit of its may take a comment mark away.
import { cutsAtLineStart, cutsMark, marksIn } from './commentMarks.ts'

const TOKEN =
  /#[^\n]*|(?:(?<!\w)([rRbBfFuU]{1,2}))?(?:"""((?:\\[\s\S]|(?!""")[^\\])*)"""|'''((?:\\[\s\S]|(?!''')[^\\])*)'''|(["'])((?:\\[\s\S]|(?!\4)[^\\\n])*)\4)/gu
const ESCAPE = /\\(?:(\n)|(x[\da-fA-F]{2}|u[\da-fA-F]{4})|([ntr\\'"]))/gu
const CONTROL: Record<string, string> = { n: '\n', t: '\t', r: '\r' }
// Python keeps the backslash of an escape it does not know.
const unescaped = (text: string) =>
  text.replace(ESCAPE, (all, line?: string, hex?: string, one?: string) => {
    if (line !== undefined) {
      return ''
    }
    return hex === undefined
      ? (CONTROL[one ?? ''] ?? one ?? all)
      : String.fromCharCode(Number.parseInt(hex.slice(1), 16))
  })

const RAW = /r/iu
const WRITES = /[wax+]/u
const INLINE_FLAGS = /^\(\?\w+\)/u
const ARG = String.raw`\s*(?:"(\d+)"|(\w+))`
const re = (text: string) =>
  new RegExp(
    text.replaceAll('ARG', () => ARG),
    'gu',
  )
const NAMED = re(
  String.raw`(?:^|[;\n])[ \t]*(\w+)[ \t]*=[ \t]*(?:(?:pathlib\.)?Path\()?ARG\)?[ \t]*(?=[;\n]|$)`,
)
const OPENED = re(String.raw`\bopen\(ARG\s*[,)]`)
const WRITTEN = re(String.raw`\bopen\(ARG\s*,\s*(?:mode\s*=\s*)?"(\d+)"`)
const WRITTEN_TEXT = re(String.raw`(?:\bPath\(ARG\s*\)|\b(\w+))\.write_text\(`)
const REPLACED = re(String.raw`\.replace\(ARG\s*,ARG`)
const SUBBED = re(String.raw`(?:\bre\.subn?\(ARG\s*,|\bcompile\(ARG[^()]*\)\.subn?\()ARG`)
const STRIPPED = re(String.raw`\.l?strip\(ARG`)
// `split('#')[0]` keeps what stands before the mark.
const SPLIT = re(String.raw`\.(?:removeprefix|r?split|r?partition)\(ARG[^()]*\)(?!\[0\])`)
const LINES = String.raw`\.(?:readlines|splitlines|split)\([^()]*\)`
const LINE_LIST = re(String.raw`(\w+)[ \t]*=[^=\n;]*${LINES}[ \t]*(?=[;\n]|$)`)
const SLICE = re(String.raw`(?:(${LINES})|(\w+))?\[\s*(-?\d\w*)\s*:`)
const STRIPS_MARK = /#|\/\//u

type Python = {
  literals: string[]
  /** The code with each string as its number among the literals, and no comment. */
  bare: string
  /** The text of a call's argument: a string, or a name last given one before `at`. */
  argText: (literal: string | undefined, name: string | undefined, at: number) => string | undefined
}
export const readPython = (code: string): Python => {
  const literals: string[] = []
  let bare = ''
  let at = 0
  for (const m of code.matchAll(TOKEN)) {
    bare += code.slice(at, m.index)
    at = m.index + m[0].length
    if (!m[0].startsWith('#')) {
      const text = m[2] ?? m[3] ?? m[5] ?? ''
      bare += `"${literals.length}"`
      literals.push(RAW.test(m[1] ?? '') ? text : unescaped(text))
    }
  }
  bare += code.slice(at)
  const names = [...bare.matchAll(NAMED)]
  const argText = (literal: string | undefined, name: string | undefined, before: number) => {
    const from = literal ?? names.findLast((m) => m[1] === name && m.index < before)?.[2]
    return from === undefined ? undefined : literals[Number(from)]
  }
  return { literals, bare, argText }
}

const defined = <T>(list: (T | undefined)[]) => list.filter((x) => x !== undefined)
export const openedNames = ({ bare, argText }: Python) =>
  defined([...bare.matchAll(OPENED)].map((m) => argText(m[1], m[2], m.index)))
export const writtenNames = ({ bare, argText, literals }: Python) =>
  defined([
    ...[...bare.matchAll(WRITTEN)]
      .filter((m) => WRITES.test(literals[Number(m[3])] ?? ''))
      .map((m) => argText(m[1], m[2], m.index)),
    ...[...bare.matchAll(WRITTEN_TEXT)].map((m) => argText(m[1], m[2] ?? m[3], m.index)),
  ])

/** Whether an edit may leave a line without the comment mark it had. A slice from a named place is not one. */
export const pythonCutsMark = ({ bare, argText }: Python) => {
  const lists = new Set([...bare.matchAll(LINE_LIST)].map((m) => m[1]))
  return (
    [...bare.matchAll(REPLACED)].some(
      (m) =>
        marksIn(argText(m[1], m[2], m.index) ?? '') > marksIn(argText(m[3], m[4], m.index) ?? ''),
    ) ||
    [...bare.matchAll(SUBBED)].some((m) => {
      const pattern = (argText(m[1] ?? m[3], m[2] ?? m[4], m.index) ?? '').replace(INLINE_FLAGS, '')
      return cutsMark(pattern, argText(m[5], m[6], m.index) ?? '') || cutsAtLineStart(pattern)
    }) ||
    [...bare.matchAll(STRIPPED)].some((m) =>
      STRIPS_MARK.test(argText(m[1], m[2], m.index) ?? ''),
    ) ||
    [...bare.matchAll(SPLIT)].some((m) => marksIn(argText(m[1], m[2], m.index) ?? '') > 0) ||
    // A slice from inside a line may drop its first characters; one of a list of lines drops whole lines.
    [...bare.matchAll(SLICE)].some(
      (m) => m[1] === undefined && m[2] !== 'argv' && !lists.has(m[2]) && Number(m[3]) !== 0,
    )
  )
}
