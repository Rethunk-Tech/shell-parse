// Inline python as the write-then-run reading sees it: its strings apart from its code, the files it opens to
// write by a name beside them, and whether an edit of its may take a comment mark away.
import { cutsAtLineStart, cutsMark, marksIn } from './commentMarks.ts'
import { pythonStrings } from './inlineCode.ts'

const ESCAPE =
  /\\(\n|x[\da-fA-F]{2}|u[\da-fA-F]{4}|U[\da-fA-F]{8}|[0-7]{1,3}|N\{[^}\n]*\}|[ntr\\'"])/gu
const CONTROL: Record<string, string> = {
  '\n': '',
  n: '\n',
  t: '\t',
  r: '\r',
  'N{NUMBER SIGN}': '#',
  'N{SOLIDUS}': '/',
}
const HEX = /^[xuU](?=.)/u
const OCTAL = /^[0-7]/u
const LAST_POINT = 0x10_ff_ff
const point = (n: number) => (n <= LAST_POINT ? String.fromCodePoint(n) : '')
// Python keeps the backslash of an escape it does not know.
const unescaped = (text: string) =>
  text.replace(ESCAPE, (_, e: string) => {
    if (HEX.test(e)) {
      return point(Number.parseInt(e.slice(1), 16))
    }
    return OCTAL.test(e) ? point(Number.parseInt(e, 8)) : (CONTROL[e] ?? e)
  })

const RAW = /r/iu
const WRITES = /[wax+]/u
const WRITES_ONLY = /^[bt]*[wax][bt]*$/u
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
const OPENED = re(String.raw`\bopen\(\s*(?:file\s*=\s*)?(?:"(\d+)"|(\w+)\s*[,)])`)
const WRITTEN = re(String.raw`\bopen\(\s*(?:file\s*=)?ARG\s*,\s*(?:mode\s*=\s*)?"(\d+)"`)
const WRITTEN_TEXT = re(String.raw`(?:\bPath\(ARG\s*\)|\b(\w+))\.write_text\(`)
const REPLACED = re(String.raw`\.replace\(ARG\s*,ARG`)
const SUBBED = re(String.raw`(?:\bre\.subn?\(ARG\s*,|\bcompile\(ARG[^()]*\)\.subn?\()ARG`)
const STRIPPED = re(String.raw`\.l?strip\(ARG`)
// `split('#')[0]` keeps what stands before the mark.
const SPLIT = re(String.raw`\.(?:removeprefix|r?split|r?partition)\(ARG[^()]*\)(?!\[0\])`)
const LINES = String.raw`\.(?:readlines|splitlines|split)\([^()]*\)`
const LINE_LIST = re(String.raw`\b(\w+)[ \t]*=[^=\n;]*${LINES}[ \t]*(?=[;\n]|$)`)
// What is sliced: a list of lines, a string, or a name, first in a `print` (a tail shown to the reader).
const SLICE = re(
  String.raw`(?:(${LINES})|"(\d+)"|(\bprint\(\s*)?\b(\w+))?\[\s*((?:[-+]\s*)?\d\w*)\s*:`,
)
const STRIPS_MARK = /#|\/\//u

const ADJACENT = /"\d+"(?:[ \t]+"\d+")+/gu
const NUMBER = /\d+/gu

type Python = {
  literals: string[]
  /** The code with each string as its number among the literals, and no comment. */
  bare: string
  /** The text of a call's argument: a string, or a name last given one before `at`. */
  argText: (literal: string | undefined, name: string | undefined, at: number) => string | undefined
}
export const readPython = (code: string): Python => {
  const read = pythonStrings(code)
  const literals = (read?.strings ?? []).map((x) =>
    RAW.test(x.prefix) ? x.body : unescaped(x.body),
  )
  // Strings side by side are one.
  const bare = (read?.code ?? '').replace(ADJACENT, (run) => {
    const [first = 0, ...rest] = [...run.matchAll(NUMBER)].map((m) => Number(m[0]))
    literals[first] += rest.map((n) => literals[n]).join('')
    return `"${first}"`
  })
  const names = [...bare.matchAll(NAMED)]
  const argText = (literal: string | undefined, name: string | undefined, before: number) => {
    const from = literal ?? names.findLast((m) => m[1] === name && m.index < before)?.[2]
    return from === undefined ? undefined : literals[Number(from)]
  }
  return { literals, bare, argText }
}

const defined = <T>(list: (T | undefined)[]) => list.filter((x) => x !== undefined)
/** The files the code opens to read: one opened only to write or append gives it no text. */
export const openedNames = ({ bare, argText, literals }: Python) => {
  const writeOnly = new Set(
    [...bare.matchAll(WRITTEN)]
      .filter((m) => WRITES_ONLY.test(literals[Number(m[3])] ?? ''))
      .map((m) => m.index),
  )
  return defined(
    [...bare.matchAll(OPENED)]
      .filter((m) => !writeOnly.has(m.index))
      .map((m) => argText(m[1], m[2], m.index)),
  )
}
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
      return (
        cutsMark(pattern, argText(m[5], m[6], m.index) ?? '') ||
        cutsAtLineStart(pattern, argText(m[5], m[6], m.index))
      )
    }) ||
    [...bare.matchAll(STRIPPED)].some((m) =>
      STRIPS_MARK.test(argText(m[1], m[2], m.index) ?? ''),
    ) ||
    [...bare.matchAll(SPLIT)].some((m) => marksIn(argText(m[1], m[2], m.index) ?? '') > 0) ||
    // A slice from inside a line may drop its first characters; one of a list of lines drops whole lines.
    [...bare.matchAll(SLICE)].some(
      ([, lines, literal, printed, name, start]) =>
        lines === undefined &&
        !(printed !== undefined && start?.startsWith('-')) &&
        name !== 'argv' &&
        !lists.has(name) &&
        (literal === undefined || marksIn(argText(literal, undefined, 0) ?? '') > 0) &&
        Number(start?.replaceAll(' ', '')) !== 0,
    )
  )
}
