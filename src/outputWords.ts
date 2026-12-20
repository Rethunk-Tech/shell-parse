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
const ATTACHED_O = /^-o.+/u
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
  const attachedOut =
    c.name === 'curl'
      ? args.filter((a) => ATTACHED_O.test(a.value ?? '')).map((a) => a.text.slice(2))
      : []
  const named = [
    ...flagValues(args, DOWNLOAD_OUT[c.name] ?? new Set<string>()).map((a) => a.text),
    ...attachedOut,
  ]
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
