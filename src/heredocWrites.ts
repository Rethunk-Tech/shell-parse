// Which paths an interpreter's, sed's or awk's script text writes, read from the text alone.

import { pythonCode } from './inlineCode.ts'

// A sed command: its addresses and `s` or `y` bodies are matched text, and only `w`, `W` and the `w` flag
// name a file, which runs to the end of the line.
const SED_REGEX = String.raw`(?:\/(?:\\.|[^\\/\n])*\/|\\(.)(?:\\.|(?!\1)[^\\\n])*\1)[IM]*`
const SED_ADDRESS = new RegExp(String.raw`^(?:[\s;{}!,~+$\d]|${SED_REGEX})+`, 'u')
const SED_SUBSTITUTE = /^[sy](.)(?:\\[\s\S]|(?!\1)[^\\])*\1(?:\\[\s\S]|(?!\1)[^\\])*\1/u
const SED_FLAGS = /^[gpeiImM\d]*/u
const SED_TEXT = /^(?:[aicrR#][^\n]*|[:btT][^;\n}]*|.)/u
const SED_FILE = /^[wW][ \t]*([^\n]*)/u
export const sedWrites = (script: string) => {
  const files: string[] = []
  let at = script
  while (at !== '') {
    at = at.replace(SED_ADDRESS, '')
    const body = SED_SUBSTITUTE.exec(at)
    if (body) {
      at = at.slice(body[0].length)
      at = body[0].startsWith('y') ? at : at.replace(SED_FLAGS, '')
    }
    const file = SED_FILE.exec(at)
    if (file) {
      files.push((file[1] ?? '').trim())
      at = at.slice(file[0].length)
    } else if (!body) {
      at = at.replace(SED_TEXT, '')
    }
  }
  return files.filter((f) => f !== '')
}
const AWK_STRING = /"((?:\\.|[^"\\\n])*)"/gu
const AWK_GROUP = /\([^()]*\)/gu
// Only a print or printf statement redirects; `>` elsewhere, or inside parentheses, compares.
const AWK_REDIRECT = /\bprintf?\b[^;\n{}|]*?(?<![>=!-])>>?(?!=)[ \t]*(?<target>[^;\n}]+)/gu
const AWK_LITERAL = /^"(\d+)"\s*$/u
export const awkWrites = (program: string) => {
  const strings: string[] = []
  let code = program.replace(AWK_STRING, (_, s: string) => `"${strings.push(s) - 1}"`)
  let bare = code
  do {
    code = bare
    bare = code.replace(AWK_GROUP, ' ')
  } while (bare !== code)
  const targets = [...bare.matchAll(AWK_REDIRECT)].map((m) =>
    AWK_LITERAL.exec((m.groups?.target ?? '').trim()),
  )
  return {
    files: targets.flatMap((t) => (t ? [strings[Number(t[1])] ?? ''] : [])),
    computed: targets.some((t) => t === null),
  }
}

// A string literal spanning lines is data the script handles: collapsed, it names no write. Python's triple
// quotes and a JS template are such literals; in any other interpreter those characters mean something else.
const PY_STRING = /("""|''')[\s\S]*?\1/gu
const JS_STRING = /(`)[\s\S]*?\1/gu
const JS_RUNNER = /^(?:node|bun|deno|tsx)$/u
const withoutMultilineStrings = (script: string, interpreter: string) => {
  const literal = JS_RUNNER.test(interpreter) ? JS_STRING : PY_STRING
  return interpreter.startsWith('python') || literal === JS_STRING
    ? script.replace(literal, (m, q: string) => (m.includes('\n') ? q + q : m))
    : script
}
// python's open(PATH) or open(PATH, 'r'), with the path a literal, only reads it: the call is no write target.
// A method's `.open("w")` takes a mode, not a path; only io's and codecs' `.open` take one. In Python the path
// may also be a name, attribute or subscript: elsewhere such an `open` may be anything.
const readOnlyOpen = (path: string) =>
  new RegExp(
    String.raw`(?:(?<!\.)|(?<=\b(?:io|codecs)\.))\bopen\(\s*${path}\s*(?:,\s*["']r[bt]?["']\s*)?(?:,\s*(?:encoding|errors)=["'][\w-]+["']\s*)*\)`,
    'gu',
  )
const LITERAL_PATH = String.raw`(?:"[^"'\n]*"|'[^"'\n]*')`
const READ_ONLY_OPEN = readOnlyOpen(LITERAL_PATH)
// A python path of literals and names, joined by `+` or passed through expanduser: it runs nothing that writes.
const PY_PART = String.raw`(?:${LITERAL_PATH}|[A-Za-z_][\w.]*(?:\[[\w'"]+\])*)`
const pyPath = (part: string) => String.raw`${part}(?:\s*\+\s*${part})*`
const PY_READ_ONLY_OPEN = readOnlyOpen(pyPath(PY_PART))
const PY_READ_ONLY_HOME_OPEN = readOnlyOpen(
  pyPath(String.raw`(?:os\.path\.expanduser\(\s*${PY_PART}\s*\)|${PY_PART})`),
)
// The script may have given expanduser, or the os it is read from, another meaning.
const OTHER_EXPANDUSER =
  /\bexpanduser\b(?!\()|\bdef\s+expanduser\b|\bas\s+os\b|\bos(?:\.path)?\s*=(?!=)/u
// The name `open` anywhere but in a call of it (an assignment, a parameter, an import, a loop target), a definition
// of it, or a way to the namespace that holds it: it may be something else by the time it is called.
const OTHER_OPEN =
  /\bopen\b(?!\()|\b(?:def|class|function)\s+open\b|(?<!\.)\b(?:globals|locals|vars|exec|eval|setattr)\b|\b(?:builtins|__(?:builtins|dict|import|globals)__|f_(?:globals|locals|builtins))\b|\b(?:io|codecs)\s*=(?!=)|\bsys\.modules\b|\bimport\s*\*/u
const NOTHING = /(?!)/gu
/** What matches the calls in a script that only read: none once the script gives `open` another meaning. */
export const plainReads = (script: string, python = false) => {
  const code = pythonCode(script).normalize('NFKC')
  if (OTHER_OPEN.test(code)) {
    return NOTHING
  }
  if (!python) {
    return READ_ONLY_OPEN
  }
  return OTHER_EXPANDUSER.test(code) ? PY_READ_ONLY_OPEN : PY_READ_ONLY_HOME_OPEN
}
export const ADJOINING_LITERALS = /['"]\s*[+.]\s*['"]/gu
// A heredoc script's text is mostly data: a path names a write only on a line that opens, moves or writes a
// file or within the next few lines of one (a call's argument on its own line), spelled there or through a
// variable assigned a quoted path.
const FILE_WRITE =
  /\bopen\s*\(|\bopen\s+\w+\s*,|\b(?:os|shutil|fs|fsp|Bun|File|FileUtils|Dir)\.\w+|\.(?:write_text|write_bytes|touch|unlink|rmdir|rename|symlink_to|hardlink_to)\s*\(|\b(?:writeFile|appendFile|createWriteStream|rm|unlink)(?:Sync)?\s*\(/u
// `.replace(` writes a file only as Path.replace(target), one argument (a trailing comma allowed); str.replace(old, new)
// and JS's take two. The unbound `Path.replace(self, target)` is the call at any arity.
const PATH_REPLACE =
  /\bPath\.replace\s*\(|\.replace\s*\(\s*(?:[^,()"']|"[^"]*"|'[^']*'|\((?:[^()]|\([^()]*\))*\))*(?:,\s*)?\)/u
const writesFile = (api: RegExp, text: string) => api.test(text) || PATH_REPLACE.test(text)
const ASSIGN = /^\s*(?:(?:const|let|var|my)\s+)?\$?(\w+)\s*=(.*)$/u
const QUOTED_PATH = /(['"])([^'"\s]+)\1/gu
const WRITE_REACH = 3
// A variable set from a method call on another value (str.replace, .format, .read) holds content, not a path.
const VALUE_METHOD = /\.(?:replace|sub|subn|format|read|readlines|strip|split|decode|encode)\s*\(/u
// A quoted literal with a space is prose or a message, and names a write target only when it redirects or pipes
// (a spawned shell is refused whole elsewhere).
const SPACED_LITERAL = /(["'`])(?:\\.|(?!\1)[^\\])*\s(?:\\.|(?!\1)[^\\])*\1/gu
const REDIRECTS = /[>|]/u
const withoutProse = (line: string) =>
  line.replace(SPACED_LITERAL, (m) => (REDIRECTS.test(m) ? m : '""'))
// The quoted absolute or home paths of a writing line. The whole line is joined to the call's directory as one
// relative word, which would place `open('/etc/x', 'w')` inside the fence; a line that only reads names none.
const READ_CALL =
  /\b(?:exists|isfile|isdir|listdir|readdir|readFile\w*|read_text|read_bytes|stat|lstat|access|walk|glob|scandir|getsize|realpath|abspath)\b/u
const absoluteWrites = (line: string, reads: RegExp) =>
  READ_CALL.test(line)
    ? []
    : [...line.replace(reads, '').matchAll(QUOTED_PATH)].flatMap((q) =>
        q[2]?.startsWith('/') || q[2]?.startsWith('~') ? [q[2]] : [],
      )
const FROM_IMPORT = /^\s*from\s+(?:os|shutil)\s+import\s+([\w, \t]+)/gmu
const AS_IMPORT = /^\s*import\s+(?:os|shutil)\s+as\s+(\w+)/gmu
// FILE_WRITE, plus the names a script imports os and shutil under.
const writeApi = (text: string) => {
  const names = [...text.matchAll(FROM_IMPORT)].flatMap((m) => (m[1] ?? '').match(/\w+/gu) ?? [])
  const aliases = [...text.matchAll(AS_IMPORT)].map((m) => m[1] ?? '')
  const more = [
    ...(names.length > 0 ? [`(?<![.\\w])(?:${names.join('|')})\\s*\\(`] : []),
    ...(aliases.length > 0 ? [`\\b(?:${aliases.join('|')})\\.\\w+`] : []),
  ]
  return more.length === 0 ? FILE_WRITE : new RegExp([FILE_WRITE.source, ...more].join('|'), 'u')
}
// A path argument spelled whole: one literal with nothing interpolated, ending the argument.
const LITERAL = String.raw`\s*(?:["'][^"'\n{$]*["'])\s*[,)]`
// The write calls whose path is computed: the first argument, the destination (second) of a copy or move,
// or the receiver of a path method.
const COMPUTED_WRITE = new RegExp(
  [
    String.raw`(?<![.\w])open\((?!${LITERAL})(?:[^()\n]|\([^()\n]*\))*,\s*["'][rbt]*[wax+]`,
    String.raw`(?<!Path\(\s*["'][^"'\n]*["']\s*\))\.(?:write_text|write_bytes|touch|unlink|rmdir|symlink_to|hardlink_to)\s*\(`,
    String.raw`(?<!Path\(\s*["'][^"'\n]*["']\s*\))\.open\(\s*["'][rbt]*[wax+]`,
    String.raw`\b(?:(?:writeFile|appendFile|createWriteStream|rm|unlink)(?:Sync)?|os\.(?:remove|unlink|rmdir|makedirs|mkdir)|shutil\.rmtree)\s*\((?!${LITERAL})`,
    String.raw`\b(?:os\.(?:rename|replace)|shutil\.(?:copy\w*|move))\s*\([^,()\n]*,(?!${LITERAL})`,
  ].join('|'),
  'u',
)
/** Whether a script writes a path the text does not spell. */
export const writesComputed = (script: string, interpreter: string) =>
  COMPUTED_WRITE.test(withoutMultilineStrings(script, interpreter))
export const heredocWrites = (text: string, interpreter: string) => {
  const api = writeApi(text)
  const reads = plainReads(text, interpreter.startsWith('python'))
  const lines = withoutMultilineStrings(text, interpreter).split('\n')
  const paths = new Map<string, string[]>()
  for (const line of lines) {
    const m = ASSIGN.exec(line)
    if (m?.[1] && m[2] && !VALUE_METHOD.test(m[2])) {
      paths.set(
        m[1],
        [...m[2].matchAll(QUOTED_PATH)].flatMap((q) => q[2] ?? []),
      )
    }
  }
  return lines
    .filter((_, i) => {
      // An earlier write line reaches this one only while its call is still open (an argument on its own line).
      let open = 0
      return lines
        .slice(Math.max(0, i - WRITE_REACH), i + 1)
        .reverse()
        .some((l, k) => {
          open += k > 0 ? (l.match(/[([{]/gu)?.length ?? 0) - (l.match(/[)\]}]/gu)?.length ?? 0) : 0
          const bare = l.replace(reads, (m) => (REDIRECTS.test(m) ? m : ''))
          return (k === 0 || open > 0) && writesFile(api, bare)
        })
    })
    .flatMap((line) => [
      withoutProse(line.replace(ADJOINING_LITERALS, '')),
      ...absoluteWrites(line, reads),
      ...[...paths].flatMap(([name, found]) =>
        new RegExp(`(?<![\\w$])\\$?${name}(?!\\w)`, 'u').test(line) ? found : [],
      ),
    ])
}
