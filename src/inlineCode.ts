// Whether a call is an interpreter running code it was handed inline (python -c, node -e, an awk program, a
// heredoc fed to it), and the script file it runs otherwise.

import type { Call, Word } from './shellNodes.ts'

export const PYTHON_NAME = /^python[\d.]*$/u
export const INTERPRETER = /^(?:python[\d.]*|node|bun|deno|perl|ruby|php)$/u
export const AWK = /^[gm]?awk$/u
export const isInlineRunner = (name: string) => INTERPRETER.test(name) || AWK.test(name)
// The flags that make an interpreter's next words its code: python -c, node/bun -e/-p/--eval/--print,
// perl/ruby -e (also bundled, -ne), php -r, `deno eval`; awk's program is always inline.
const INLINE_FLAG = /^(?:(?:--eval|--print)(?:=[\s\S]*)?|-[a-zA-Z]*[eEpr])$/u
// -c is code only to python; elsewhere it checks syntax or names a config.
const PY_INLINE_FLAG = /^-[a-zA-Z]*c$/u
// A short-flag cluster read left to right: a code letter makes what follows (attached or the next word) code,
// a letter that takes a value (`-Mstrict`, `-I dir`) ends the cluster as no code. `p` loops in perl and `r`
// requires a library outside php, so they count only as the cluster's last letter.
const LETTER = /[a-zA-Z]/u
const VALUE_LETTERS = new Set('MmIdDCVFWXQx')
// -I is a switch in python, a directory in perl and ruby.
const PY_VALUE_LETTERS = new Set('mWXQ')
// Where in a word the code letter sits, or -1.
const codeLetterAt = (v: string, name: string) => {
  const takes = PYTHON_NAME.test(name) ? PY_VALUE_LETTERS : VALUE_LETTERS
  for (const [i, ch] of [...v].entries()) {
    if (i === 0) {
      continue
    }
    if (takes.has(ch)) {
      return -1
    }
    if (
      'eE'.includes(ch) ||
      (ch === 'c' && PYTHON_NAME.test(name)) ||
      (ch === 'r' && name === 'php') ||
      (ch === 'p' && !LETTER.test(v[i + 1] ?? ''))
    ) {
      return i
    }
  }
  return -1
}
// The options of each interpreter that take the next word, so that word is no script.
const SPACED_VALUES: Record<string, ReadonlySet<string>> = {
  python: new Set(['-W', '-X', '--check-hash-based-pycs']),
  perl: new Set(['-I']),
  ruby: new Set(['-I', '-r', '-C', '-E', '--encoding']),
  node: new Set([
    '-r',
    '--require',
    '--import',
    '--loader',
    '-C',
    '--conditions',
    '--input-type',
    '--env-file',
    '--title',
  ]),
  php: new Set(['-d', '-c']),
}
const spacedValues = (name: string) => {
  if (name === 'bun') {
    return BUN_VALUE_FLAGS
  }
  return SPACED_VALUES[PYTHON_NAME.test(name) ? 'python' : name]
}
// Flags after the script path are the script's own (`bun probe.ts --eval X`), not the interpreter's.
const inlineBeforeScript = (args: Call['argv'], name: string) => {
  const spaced = spacedValues(name)
  for (let i = 0; i < args.length; i++) {
    const v = args[i]?.value ?? ''
    if (!v.startsWith('-')) {
      return false
    }
    if (spaced?.has(v)) {
      i += 1
      continue
    }
    const python = PYTHON_NAME.test(name) && PY_INLINE_FLAG.test(v)
    const lettered = !v.startsWith('--') && codeLetterAt(v, name) >= 0
    if (python || lettered || INLINE_FLAG.test(v)) {
      return true
    }
  }
  return false
}
const denoVerb = (c: Call) => c.argv.slice(1).find((a) => !a.value?.startsWith('-'))?.value
export const inlineCode = (c: Call) =>
  AWK.test(c.name) ||
  (c.name === 'deno' ? denoVerb(c) === 'eval' : inlineBeforeScript(c.argv.slice(1), c.name))
export const heredocText = (c: Call) => c.redirects.flatMap((r) => r.body?.text ?? [])

// Python searches the working directory for modules unless isolated or safe-path mode is enabled.
const PY_VALUE_FLAG = /^-[WX]/u
export const pythonModuleOf = (c: Call) => {
  if (!PYTHON_NAME.test(c.name)) {
    return
  }
  let isolated = false
  const args = c.argv.slice(1)
  for (let i = 0; i < args.length; i++) {
    const v = args[i]?.value
    if (v === undefined || !v.startsWith('-') || v === '-' || v === '--') {
      return
    }
    if (v === '-m' || v.startsWith('-m')) {
      const name = v === '-m' ? args[i + 1]?.value : v.slice(2)
      return { name, isolated }
    }
    if (v.startsWith('--') || PY_VALUE_FLAG.test(v)) {
      if (v === '-W' || v === '-X') {
        i += 1
      }
      continue
    }
    if (v.includes('c')) {
      return
    }
    isolated ||= v.includes('I') || v.includes('P')
  }
  return
}
const PY_MODULE_NAME = /^\w+(?:\.\w+)*$/u
// The files `python3 -m a.b` may load, unless the call is isolated from the working directory.
export const pythonModuleFiles = (c: Call) => {
  const module = pythonModuleOf(c)
  if (!module || module.isolated || !module.name || !PY_MODULE_NAME.test(module.name)) {
    return []
  }
  const path = module.name.replaceAll('.', '/')
  return [`${path}.py`, `${path}/__main__.py`]
}
// Python's strings and comments, read left to right so an apostrophe in a comment opens nothing; a single-quoted
// string ends on its own line. An f-string holds code in its braces and stays.
const PY_LITERAL =
  /((?:[fF][rR]?|[rR][fF])?)(?:('''|""")(?:\\[\s\S]|(?!\2)[^\\])*\2|(["'])(?:\\.|(?!\3)[^\\\n])*\3)|#[^\n]*/gu
export const pythonCode = (text: string) =>
  text.replace(PY_LITERAL, (m, fstring?: string) => {
    if (fstring) {
      return m
    }
    return m.startsWith('#') ? '' : '""'
  })
// Bun's options that take the next word (`bun --filter web run ship` runs no file named web).
export const BUN_VALUE_FLAGS = new Set([
  '--cwd',
  '--filter',
  '-F',
  '--config',
  '-c',
  '--env-file',
  '--preload',
  '-r',
  '--registry',
  '--elide-lines',
  '--shell',
])
// Bun's own subcommands: the word after `bun` names one of these, never a script file.
const BUN_BUILTINS = new Set(
  'run x install i add a remove rm update upgrade test build init create c link unlink pm repl publish outdated why audit info patch exec completions help feedback'.split(
    ' ',
  ),
)
// `bun run ./x.ts` runs a file; `bun run test` runs a package.json script, which no file read reaches.
const bunRunFile = (c: Call, sub: Word) => {
  if (sub.value !== 'run') {
    return
  }
  const file = c.argv.slice(c.argv.indexOf(sub) + 1).find((a) => !(a.value ?? '-').startsWith('-'))
  return file?.value?.includes('/') || file?.value?.includes('.') ? file : undefined
}
// The file an interpreter is told to run (`python3 p.py`, `node x.ts`). Undefined for inline code, a module
// (`python3 -m m`) or a script from stdin.
export const scriptOperand = (c: Call) => {
  if (!isInlineRunner(c.name) || pythonModuleOf(c) || inlineCode(c)) {
    return
  }
  const args = c.argv.slice(1)
  const name = args.find((a, i) => {
    const v = a.value ?? ''
    const taken = c.name === 'bun' && BUN_VALUE_FLAGS.has(args[i - 1]?.value ?? '')
    return !taken && (v === '-' || !v.startsWith('-'))
  })
  // `python3 -` reads the script from stdin; a word after it is the script's own argument.
  if (name?.value === undefined || name.value === '-') {
    return
  }
  return c.name === 'bun' && BUN_BUILTINS.has(name.value) ? bunRunFile(c, name) : name
}
