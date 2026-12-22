// The words of a call that name the files a flag, a download or a git output verb writes.

import { longOptName } from './longOpt.ts'
import { gitVerb } from './shellCall.ts'
import type { Call, Word } from './shellNodes.ts'
import { baseName } from './shellWords.ts'

export type Words = Call['argv']
const ARCHIVE_OUTPUT = new Set(['-o', '--output'])
const PATCH_DIR = new Set(['-o', '--output-directory'])
// The first letter of a short cluster that is one of `letters`, and what rides it: getopt stops there.
export const valueAt = (v: string, letters: string) => {
  if (v.startsWith('--') || !v.startsWith('-')) {
    return
  }
  for (let i = 1; i < v.length; i++) {
    const letter = v[i] as string
    if (letters.includes(letter)) {
      return { letter, rest: v.slice(i + 1) }
    }
  }
  return
}
// The flags whose next word is a value, not an operand; `--` ends the flags.
export const operandWords = (args: Words, valueFlags?: ReadonlySet<string>) => {
  const letters = [...(valueFlags ?? [])].flatMap((f) => (SHORT.test(f) ? [f.slice(1)] : []))
  const takesNext = (v: string) =>
    valueFlags?.has(v) === true || valueAt(v, letters.join(''))?.rest === ''
  const out: Words = []
  let flagsEnded = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as Word
    const v = a.value ?? a.text
    if (flagsEnded) {
      out.push(a)
    } else if (v === '--') {
      flagsEnded = true
    } else if (v.startsWith('-') && v !== '-') {
      i += takesNext(v) ? 1 : 0
    } else {
      out.push(a)
    }
  }
  return out
}
export const withText = (w: Word, text: string): Word => ({ ...w, text, raw: text, value: text })
// The value attached to word `a`; unknown when the word is.
const riding = (a: Word, text: string): Word =>
  a.value === undefined ? { ...a, text, raw: text } : withText(a, text)
const SHORT = /^-[^-]$/u
type Named = { rest?: string; skip?: true }
// What word `v` says of the flags: the value riding it (`''`: the next word), or that the next word is
// another flag's.
const namedIn = (v: string, flags: ReadonlySet<string>, takes: string, longs: string[]): Named => {
  const eq = v.indexOf('=')
  const head = eq > 0 ? v.slice(0, eq) : v
  if (flags.has(head) || longOptName(head, longs) !== undefined) {
    return eq > 0 ? { rest: v.slice(eq + 1) } : { rest: '' }
  }
  const short = [...flags].flatMap((f) => (SHORT.test(f) ? [f.slice(1)] : [])).join('')
  const found = short === '' ? undefined : valueAt(v, short + takes)
  if (found === undefined) {
    return {}
  }
  if (short.includes(found.letter)) {
    return { rest: found.rest }
  }
  return found.rest === '' ? { skip: true } : {}
}
// The words a command names with a flag, read as getopt does: the next word, the value riding `=`, a unique
// prefix of a long name, and a short flag's value attached or inside a cluster. A letter in `takes` ends a
// cluster, the rest being its own value. curl takes no abbreviations, so `exact` turns prefixes off.
export const flagValues = (args: Words, flags: ReadonlySet<string>, takes = '', exact = false) => {
  const longs = exact ? [] : [...flags].filter((f) => f.startsWith('--'))
  const out: Words = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as Word
    const v = a.value ?? a.text
    if (v === '--') {
      break
    }
    const { rest, skip } = namedIn(v, flags, takes, longs)
    // `--name=` gives an empty value; a bare flag takes the next word.
    if (rest !== undefined && (rest !== '' || v.includes('='))) {
      out.push(riding(a, rest))
    } else if (rest === '' && args[i + 1] !== undefined) {
      i += 1
      out.push(args[i] as Word)
    } else if (skip) {
      i += 1
    }
  }
  return out
}
const TRAILING_SLASHES = /(?<=.)\/+$/u
// A word naming a file under directory word `dir`.
export const under = (dir: Word, name: string) =>
  withText(dir, `${dir.text.replace(TRAILING_SLASHES, '')}/${name}`)
export const inside = (dir: Word) => under(dir, 'x')
// The value-taking letters of curl and wget, beside the flags read here.
const WGET_TAKES = 'aoOPeitTwQlADRIXUB'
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
// The short options of GNU tar that take a value.
const TAR_TAKES = 'bCfFgHIKLNTVX'
const DASHLESS = /^[A-Za-z]+$/u
// tar's `czf F` spelling: each value letter takes one of the following words, in order.
const tarArgs = (args: Words): Words => {
  const [first, ...rest] = args
  const mode = first?.value
  if (first === undefined || mode === undefined || !DASHLESS.test(mode)) {
    return args
  }
  const out: Words = []
  let taken = 0
  for (const letter of mode) {
    out.push(withText(first, `-${letter}`))
    const value = TAR_TAKES.includes(letter) ? rest[taken] : undefined
    if (value !== undefined) {
      out.push(value)
      taken += 1
    }
  }
  return out.concat(rest.slice(taken))
}
// Whether a long option or a letter of a short cluster is given, read up to the cluster's value letter.
const given = (args: Words, long: readonly string[], letters: string, takes: string) =>
  args.some((a) => {
    const v = a.value ?? ''
    if (v.startsWith('--')) {
      return longOptName(v, long) !== undefined
    }
    const value = valueAt(v, takes)
    const head = value === undefined ? v : v.slice(0, v.indexOf(value.letter))
    return head.startsWith('-') && [...letters].some((l) => head.includes(l))
  })
const tarWrites = (args: Words) => {
  const read = tarArgs(args)
  const named = (flags: string[]) => flagValues(read, new Set(flags), TAR_TAKES)
  const logs = named(['-g', '--listed-incremental', '--index-file'])
  if (given(read, ['--create', '--append', '--update'], 'cru', TAR_TAKES)) {
    return named(['-f', '--file'])
      .filter((w) => w.text !== '-')
      .concat(logs)
  }
  if (
    !given(read, ['--extract', '--get'], 'x', TAR_TAKES) ||
    given(read, ['--to-stdout'], 'O', TAR_TAKES)
  ) {
    return logs
  }
  const dirs = named(['-C', '--directory', '--one-top-level'])
  const base = args[0]
  return (dirs.length === 0 && base ? [withText(base, '.')] : dirs).map(inside).concat(logs)
}
const unzipWrites = (args: Words) => {
  const base = args.find((a) => !(a.value ?? '').startsWith('-'))
  if (base === undefined || given(args, [], 'cltpvzZ', 'dP')) {
    return []
  }
  const dirs = flagValues(args, new Set(['-d']), 'P')
  return (dirs.length === 0 ? [withText(base, '.')] : dirs).map(inside)
}
const GZ = /\.gz$/u
const gzipWrites = (name: string, args: Words) => {
  if (given(args, ['--stdout', '--list', '--test', '--help', '--version'], 'cltLVh', 'S')) {
    return []
  }
  const unpack = name === 'gunzip' || given(args, ['--decompress', '--uncompress'], 'd', 'S')
  return operandWords(args, new Set(['-S', '--suffix'])).flatMap((w) => [
    w,
    withText(w, unpack ? w.text.replace(GZ, '') : `${w.text}.gz`),
  ])
}
// The files an archiver or compressor creates or replaces.
export const archiveWrites = (name: string, args: Words) => {
  switch (name) {
    case 'tar':
      return tarWrites(args)
    case 'unzip':
      return unzipWrites(args)
    case 'gzip':
    case 'gunzip':
      return gzipWrites(name, args)
    default:
      return []
  }
}
export const GH_DIR = new Set(['-D', '--dir'])
// gh release/run download writes its assets into -D, or the call's directory.
export const GH_TAKES = 'RpAODn'
export const ghDefaultDir = (c: Call, args: Words) =>
  c.cwd === undefined || flagValues(args, GH_DIR, GH_TAKES).length > 0
    ? []
    : [withText(args[0] as Word, `${c.cwd}/x`)]
export const CURL_OUT = new Set(['-o', '--output'])
// The options of curl 8.18.0 (`curl --help all`) that take the next word as a value, short and long forms.
export const CURL_VALUE_FLAGS: ReadonlySet<string> = new Set(
  [
    '--abstract-unix-socket --alt-svc --aws-sigv4 --cacert --capath -E --cert --cert-type',
    '--ciphers -K --config --connect-timeout --connect-to -C --continue-at -b --cookie -c',
    '--cookie-jar --create-file-mode --crlfile --curves -d --data --data-ascii --data-binary',
    '--data-raw --data-urlencode --delegation --dns-interface --dns-ipv4-addr --dns-ipv6-addr',
    '--dns-servers --doh-url -D --dump-header --ech --egd-file --engine --etag-compare',
    '--etag-save --expect100-timeout -F --form --form-string --ftp-account',
    '--ftp-alternative-to-user --ftp-method -P --ftp-port --ftp-ssl-ccc-mode',
    '--happy-eyeballs-timeout-ms --haproxy-clientip -H --header --hostpubmd5 --hostpubsha256',
    '--hsts --interface --ip-tos --ipfs-gateway --json --keepalive-cnt --keepalive-time --key',
    '--key-type --knownhosts --krb --libcurl --limit-rate --local-port --login-options',
    '--mail-auth --mail-from --mail-rcpt --max-filesize --max-redirs -m --max-time --netrc-file',
    '--noproxy --oauth2-bearer -o --output --output-dir --parallel-max --parallel-max-host',
    '--pass --pinnedpubkey --preproxy --proto --proto-default --proto-redir -x --proxy',
    '--proxy-cacert --proxy-capath --proxy-cert --proxy-cert-type --proxy-ciphers',
    '--proxy-crlfile --proxy-header --proxy-key --proxy-key-type --proxy-pass',
    '--proxy-pinnedpubkey --proxy-service-name --proxy-tls13-ciphers --proxy-tlsauthtype',
    '--proxy-tlspassword --proxy-tlsuser -U --proxy-user --pubkey -Q --quote --random-file -r',
    '--range --rate -e --referer -X --request --request-target --resolve --retry --retry-delay',
    '--retry-max-time --sasl-authzid --service-name --sigalgs --socks4 --socks4a --socks5',
    '--socks5-gssapi-service --socks5-hostname -Y --speed-limit -y --speed-time --ssl-sessions',
    '--stderr -t --telnet-option --tftp-blksize -z --time-cond --tls-max --tls13-ciphers',
    '--tlsauthtype --tlspassword --tlsuser --trace --trace-ascii --trace-config --unix-socket',
    '-T --upload-file --upload-flags --url --url-query -u --user -A --user-agent --variable',
    '--vlan-priority -w --write-out',
  ]
    .join(' ')
    .split(' '),
)
export const CURL_TAKES = [...CURL_VALUE_FLAGS]
  .flatMap((f) => (SHORT.test(f) ? [f.slice(1)] : []))
  .join('')
// Whether curl's next word is the value of `v`.
export const curlTakesNext = (v: string) =>
  CURL_VALUE_FLAGS.has(v) || valueAt(v, CURL_TAKES)?.rest === ''
const URL_TAIL = /[?#].*$/u
const DOWNLOAD_TAKES: Record<string, string> = {
  aria2c: 'dijlosxkmtUnT',
  curl: CURL_TAKES,
  wget: WGET_TAKES,
}
// The log, header and cookie files a downloader also writes.
const DOWNLOAD_LOG: Record<string, ReadonlySet<string>> = {
  curl: new Set([
    '-D',
    '--dump-header',
    '-c',
    '--cookie-jar',
    '--trace',
    '--trace-ascii',
    '--stderr',
  ]),
  wget: new Set(['-o', '--output-file', '-a', '--append-output', '--save-cookies']),
}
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
  wget: new Set(['-O', '--output-document']),
}
export const CURL_REMOTE_NAME = /^(?:-[a-zA-Z0-9#]*O[a-zA-Z0-9#]*|--remote-name(?:-all)?)$/u
// The file a downloader leaves in its directory: -o's name or, for curl -O and wget, one named by each URL.
export const downloaded = (c: Call, args: Words) => {
  const takes = DOWNLOAD_TAKES[c.name]
  const values = (flags: ReadonlySet<string> | undefined) =>
    flagValues(args, flags ?? new Set<string>(), takes, c.name === 'curl')
  const named = values(DOWNLOAD_OUT[c.name])
    .map((a) => a.text)
    .filter((t) => t !== '-')
  // wget's -O is the whole path: -P does not apply to it.
  const whole = c.name === 'wget' && values(DOWNLOAD_OUT.wget).length > 0
  const dirs = whole ? [] : values(DOWNLOAD_DIR[c.name])
  // Attached log values name no word of their own.
  const logs = values(DOWNLOAD_LOG[c.name]).filter((w) => !args.includes(w) && w.text !== '-')
  const remote =
    (c.name === 'wget' && !whole) ||
    (c.name === 'aria2c' && named.length === 0) ||
    (c.name === 'curl' && args.some((a) => CURL_REMOTE_NAME.test(a.value ?? '')))
  const urls = remote
    ? args.filter((a) => !(a.value ?? '').startsWith('-') && urlName(a.text) !== '')
    : []
  const names = [...named, ...urls.map((u) => urlName(u.text))]
  const base = args[0]
  if (base === undefined) {
    return []
  }
  return names
    .flatMap((name) =>
      dirs.length === 0 ? [withText(base, name)] : dirs.map((d) => under(d, name)),
    )
    .concat(logs)
}
