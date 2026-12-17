// Which paths an interpreter's script text writes, read from the text alone.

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
export const READ_ONLY_OPEN =
  /\bopen\(\s*(["'])[^"'\n]*\1\s*(?:,\s*["']r[bt]?["']\s*)?(?:,\s*encoding=["'][\w-]+["']\s*)?\)/gu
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
const absoluteWrites = (line: string) =>
  READ_CALL.test(line)
    ? []
    : [...line.replace(READ_ONLY_OPEN, '').matchAll(QUOTED_PATH)].flatMap((q) =>
        q[2]?.startsWith('/') || q[2]?.startsWith('~') ? [q[2]] : [],
      )
export const heredocWrites = (text: string, interpreter: string) => {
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
          const bare = l.replace(READ_ONLY_OPEN, (m) => (REDIRECTS.test(m) ? m : ''))
          return (k === 0 || open > 0) && writesFile(FILE_WRITE, bare)
        })
    })
    .flatMap((line) => [
      withoutProse(line.replace(ADJOINING_LITERALS, '')),
      ...absoluteWrites(line),
      ...[...paths].flatMap(([name, found]) =>
        new RegExp(`(?<![\\w$])\\$?${name}(?!\\w)`, 'u').test(line) ? found : [],
      ),
    ])
}
