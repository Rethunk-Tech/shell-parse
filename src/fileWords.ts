// Which of a call's words can name a file, for the programs whose other words never do: curl's option values and
// fetched URLs, and the mode or owner chmod, chown and chgrp take first.

import { CURL_REMOTE_NAME, curlTakesNext } from './outputWords.ts'
import type { Word } from './shellNodes.ts'

// curl's options whose value is, or may name, a file it writes: a config file (`-K`) and a `-w` format can name one
// too. `--url` stays: `-O` names its file after the URL.
const CURL_WRITES = new Set(
  '-o --output --output-dir -D --dump-header -c --cookie-jar --trace --trace-ascii --stderr --libcurl --etag-save --alt-svc --hsts --ssl-sessions -K --config -w --write-out --url'.split(
    ' ',
  ),
)
const CURL_CONFIG = /^(?:-[a-zA-Z0-9#]*K.*|--config)$/u
// An operand that is a URL: an http(s) one, a local host (`localhost`, IPv4, `[::1]`), or any host with a port
// and a path. Other schemeless words stay files, since a file may be named so.
const WEB_URL =
  /^(?:https?:\/\/|(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[::1\])(?::\d+)?(?:[/?]|$)|[a-z\d-]+(?:\.[a-z\d-]+)*:\d+\/)/iu
// Whether a word the run computes may be several words: an unquoted expansion splits, and so does a quoted array.
const SUBSTITUTION = /\$\([^()]*\)/gu
const QUOTED_WORD = /^"(?:\\.|[^"\\])*"$/su
const EACH_WORD = /\$\{?@|\[@\]/u
const mayBeWords = (a: Word) => {
  if (a.splits || a.value !== undefined || !a.expands) {
    return a.splits === true
  }
  let raw = a.raw
  while (raw.search(SUBSTITUTION) >= 0) {
    raw = raw.replace(SUBSTITUTION, '')
  }
  return !QUOTED_WORD.test(raw) || EACH_WORD.test(raw)
}
// curl's words that may name a file it writes. Its other values (a time, a header, a body) name none, and neither
// does a web URL it only fetches, unless curl names the file after it (`-O`), a config file (`-K`) may ask that,
// or an unquoted variable, which can split into options of its own, may.
export const curlWords = (args: Word[]) => {
  const named = args.some(
    (a) => mayBeWords(a) || CURL_REMOTE_NAME.test(a.value ?? '') || CURL_CONFIG.test(a.value ?? ''),
  )
  const kept: Word[] = []
  // The flag whose value the next word is.
  let taking: string | undefined
  let ended = false
  for (const a of args) {
    const v = a.value ?? ''
    const flag = taking
    taking = undefined
    if (flag !== undefined) {
      const written = flag !== '--url' && CURL_WRITES.has(flag)
      if (mayBeWords(a) || written || (flag === '--url' && (named || !WEB_URL.test(v)))) {
        kept.push(a)
      }
      continue
    }
    ended ||= v === '--'
    if (!ended && v.startsWith('-') && curlTakesNext(v)) {
      // In a cluster of short options only the last letter takes the next word.
      taking = v.startsWith('--') ? v : `-${v.slice(-1)}`
    }
    if (named || !WEB_URL.test(v)) {
      kept.push(a)
    }
  }
  return kept
}
// Options whose next word is their value: chown's `--from`, and the `--reference` file, which is only read.
const OWNING_VALUE = /^--(?:from|ref(?:e(?:r(?:e(?:n(?:c(?:e)?)?)?)?)?)?)$/u
const REFERENCE = /^--ref(?:e(?:r(?:e(?:n(?:c(?:e)?)?)?)?)?)?(?:=|$)/u
// chmod reads a dash word of mode letters (`-x`, `-rw,g+s`) as its mode.
const DASH_MODE = /^-[rwxXstugoa,+=0-7]+$/u
// chmod's mode and chown's or chgrp's owner: the first operand, which names no file. With `--reference` there
// is none.
export const withoutMode = (name: string, args: Word[]) => {
  const reference = args.some((a) => REFERENCE.test(a.value ?? ''))
  const dashMode = name === 'chmod' && args.some((a) => DASH_MODE.test(a.value ?? ''))
  let skip = reference || dashMode
  let value = false
  let ended = false
  return args.filter((a) => {
    const v = a.value
    if (value) {
      value = false
      return mayBeWords(a)
    }
    if (!ended && (v === '--' || v?.startsWith('-'))) {
      ended = v === '--'
      value = OWNING_VALUE.test(v)
      return true
    }
    const mode = !skip
    skip = true
    // An unquoted variable may hold files beside the mode.
    return !mode || mayBeWords(a)
  })
}
export const OWNING = new Set(['chgrp', 'chmod', 'chown'])
