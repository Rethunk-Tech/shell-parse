// The words of a call that name the files a flag, a download or a git output verb writes.

import { gitVerb } from './shellCall.ts'
import type { Call, Word } from './shellNodes.ts'
import { baseName } from './shellWords.ts'

export type Words = Call['argv']
const ARCHIVE_OUTPUT = new Set(['-o', '--output'])
const PATCH_DIR = new Set(['-o', '--output-directory'])
// The flags whose next word is a value, not an operand; `--` ends the flags.
export const operandWords = (args: Words, valueFlags?: ReadonlySet<string>) => {
  const out: Words = []
  let flagsEnded = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as Word
    const v = a.value ?? ''
    if (flagsEnded) {
      out.push(a)
    } else if (v === '--') {
      flagsEnded = true
    } else if (v.startsWith('-') && v !== '-') {
      i += !v.includes('=') && (valueFlags?.has(v.split('=')[0] ?? v) ?? false) ? 1 : 0
    } else {
      out.push(a)
    }
  }
  return out
}
export const withText = (w: Word, text: string): Word => ({ ...w, text, raw: text, value: text })
// The words a command names with a flag: the next word, or the value riding the flag's `=`.
export const flagValues = (args: Words, flags: ReadonlySet<string>) =>
  args.flatMap((a, i) => {
    const v = a.value ?? ''
    const eq = v.indexOf('=')
    if (flags.has(v)) {
      return args[i + 1] === undefined ? [] : [args[i + 1] as Word]
    }
    return eq > 0 && flags.has(v.slice(0, eq)) ? [withText(a, v.slice(eq + 1))] : []
  })
const TRAILING_SLASHES = /(?<=.)\/+$/u
// A word naming a file under directory word `dir`.
export const under = (dir: Word, name: string) =>
  withText(dir, `${dir.text.replace(TRAILING_SLASHES, '')}/${name}`)
export const inside = (dir: Word) => under(dir, 'x')
// archive's -o file, bundle create's file operand, and the directory format-patch -o fills (a word under it).
export const gitOutputs = (c: Call, args: Words) => {
  const found = gitVerb(c)
  switch (found?.verb) {
    case 'archive':
      return flagValues(args, ARCHIVE_OUTPUT)
    case 'bundle': {
      const rest = operandWords(c.argv.slice(found.at + 1))
      return rest[0]?.value === 'create' && rest[1] !== undefined ? [rest[1]] : []
    }
    case 'format-patch':
      return flagValues(args, PATCH_DIR).map(inside)
    default:
      return []
  }
}
export const GH_DIR = new Set(['-D', '--dir'])
// gh release/run download writes its assets into -D, or the call's directory.
export const ghDefaultDir = (c: Call, args: Words) =>
  c.cwd === undefined ||
  args.some((a) => GH_DIR.has(a.value ?? '') || (a.value ?? '').startsWith('--dir='))
    ? []
    : [withText(args[0] as Word, `${c.cwd}/x`)]
export const CURL_OUT = new Set(['-o', '--output'])
const URL_TAIL = /[?#].*$/u
const ATTACHED_P = /^-P.+/u
// What a downloader names its file after: the URL's last path segment, query and fragment dropped.
const urlName = (url: string) => baseName(url.replace(URL_TAIL, ''))
const DOWNLOAD_DIR: Record<string, ReadonlySet<string>> = {
  aria2c: new Set(['-d', '--dir']),
  curl: new Set(['--output-dir']),
  wget: new Set(['-P', '--directory-prefix']),
}
const DOWNLOAD_OUT: Record<string, ReadonlySet<string>> = {
  aria2c: new Set(['-o', '--out']),
  curl: CURL_OUT,
  wget: new Set(),
}
export const CURL_REMOTE_NAME = /^(?:-[a-zA-Z]*O[a-zA-Z]*|--remote-name(?:-all)?)$/u
// The file a downloader leaves in its directory: -o's name or, for curl -O and wget, one named by each URL.
export const downloaded = (c: Call, args: Words) => {
  const attached = c.name === 'wget' ? args.filter((a) => ATTACHED_P.test(a.value ?? '')) : []
  const dirs = [
    ...flagValues(args, DOWNLOAD_DIR[c.name] ?? new Set<string>()),
    ...attached.map((a) => withText(a, a.text.slice(2))),
  ]
  const named = flagValues(args, DOWNLOAD_OUT[c.name] ?? new Set<string>()).map((a) => a.text)
  const remote =
    c.name === 'wget' ||
    (c.name === 'aria2c' && named.length === 0) ||
    args.some((a) => CURL_REMOTE_NAME.test(a.value ?? ''))
  const urls = remote
    ? args.filter((a) => !(a.value ?? '').startsWith('-') && urlName(a.text) !== '')
    : []
  const names = [...named, ...urls.map((u) => urlName(u.text))]
  const base = args[0]
  if (base === undefined) {
    return []
  }
  return names.flatMap((name) =>
    dirs.length === 0 ? [withText(base, name)] : dirs.map((d) => under(d, name)),
  )
}
