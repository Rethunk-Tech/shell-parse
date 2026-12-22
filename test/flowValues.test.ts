import { expect, test } from 'bun:test'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { DYN, type Script } from '../src/shellNodes.ts'
import { parse } from './parse.ts'

// Every call as text, `?` for what only the run knows, with the directory it runs in.
const run = (command: string, files: Record<string, string> = {}) =>
  commandsOf(
    scriptOf(command, parse, undefined, {
      files: new Map(Object.entries(files)),
      cwd: '/s',
    }) as Script,
    { cwd: '/s', home: '/h' },
  ).map((c) => ({ text: c.argv.map((w) => w.text.replaceAll(DYN, '?')).join(' '), cwd: c.cwd }))
const texts = (command: string, files?: Record<string, string>) =>
  run(command, files).map((c) => c.text)

const cwdOf = (command: string, text: string) => run(command).find((c) => c.text === text)?.cwd

test('the right of || and else do not see what the left or the condition changed', () => {
  expect(cwdOf('cd /nope || probe x', 'probe x')).toBeUndefined()
  expect(cwdOf('if cd /nope; then :; else probe x; fi', 'probe x')).toBeUndefined()
  expect(cwdOf('if ! cd /nope; then probe x; fi', 'probe x')).toBeUndefined()
  expect(texts('A=1; A=2 && false || echo $A')).toContain('echo ?')
  expect(texts('A=1; A=2 && false || A=$x; echo $A')).toContain('echo ?')
  // The path that went on keeps what it changed.
  expect(cwdOf('cd /a || exit; rm x', 'rm x')).toBe('/a')
  expect(cwdOf('cd /a || { echo no; exit 1; }; rm x', 'rm x')).toBe('/a')
  expect(cwdOf('cd /a && x', 'x')).toBe('/a')
  expect(cwdOf('cd /a || cd sub; x', 'x')).toBeUndefined()
  expect(texts('B=1; A=2 || echo $B')).toContain('echo 1')
  expect(texts('if true; then S=1; fi; echo $S')).toContain('echo 1')
})

test('a prefix assignment reaches the function, eval or sourced file it leads, for that call only', () => {
  expect(texts('V=status; g() { echo $V; }; V=push g; echo $V')).toEqual(
    expect.arrayContaining(['echo push', 'echo status']),
  )
  expect(texts("V=status; V=push eval 'echo e $V'; echo a $V")).toEqual(
    expect.arrayContaining(['echo e push', 'echo a status']),
  )
  const sourced = texts('A=1; A=2 . ./n.sh; echo after $A', { '/s/n.sh': 'echo in $A; A=9' })
  expect(sourced).toEqual(expect.arrayContaining(['echo in 2', 'echo after 1']))
})

test('a recursive call past a branch a known positional pruned is walked once more', () => {
  const body = 'case "$1" in all) main push;; push) probe "$1";; esac'
  expect(texts(`main() { ${body}; }; main all`)).toContain('probe ?')
  const self = 'case "$1" in all) bash "$0" push;; push) probe "$1";; esac'
  expect(texts('bash x.sh all', { '/s/x.sh': self })).toContain('probe ?')
  const ifs = 'main() { if [ "$1" = all ]; then main push; else probe "$1"; fi; }; main all'
  expect(texts(ifs)).toContain('probe ?')
  // Nothing pruned, nothing walked again.
  expect(texts('f() { probe; f; }; f').filter((t) => t === 'probe')).toHaveLength(2)
})

test('a sourced file takes the words it is given; $N past an unquoted unknown word is unknown', () => {
  const files = { '/s/p.sh': 'echo "$1"' }
  expect(texts('set -- old; . ./p.sh new; echo "$1"', files)).toEqual(
    expect.arrayContaining(['echo new', 'echo old']),
  )
  expect(texts('set -- old; . ./p.sh', files)).toContain('echo old')
  const body = 'f() { echo "$1" "$2"; echo "$@"; }; '
  expect(texts(`${body}f $X c`)).toEqual(expect.arrayContaining(['echo ? ?', 'echo ? c']))
  expect(texts(`${body}g() { f "$@"; }; g $X c`)).toContain('echo ? ?')
  expect(texts(`${body}f "$X" c`)).toContain('echo ? c')
  expect(texts('f() { shift; echo "$1"; }; f $X b c')).toContain('echo ?')
  expect(texts('bash x.sh $X c', { '/s/x.sh': 'echo "$2"' })).toContain('echo ?')
})

test("export -f keeps the function's calls, whose caller the walk cannot see", () => {
  const body = 'f(){ probe push; }; g(){ probe other; }; '
  for (const exported of ['export -f f', 'declare -fx f', 'export -f -- f']) {
    expect(texts(`${body}${exported}; make all`)).toContain('probe push')
    expect(texts(`${body}${exported}; make all`)).not.toContain('probe other')
  }
  expect(texts(`${body}export -f "$x"; make all`)).toContain('probe other')
})

test('what follows a conditional return, break or continue may not run', () => {
  expect(texts('f() { [ -n "$1" ] || return; A=2; }; A=1; f; echo $A')).toContain('echo ?')
  expect(texts('A=1; for i in 1; do [ -z "" ] && continue; A=2; done; echo $A')).toContain('echo ?')
  expect(texts('f() { if x; then return; fi; A=2; }; A=1; f; echo $A')).toContain('echo ?')
  // An inner loop keeps its own break, and nothing runs after exit anyway.
  expect(texts('for i in 1; do for j in 1; do break; done; B=2; done; echo $B')).toContain('echo 2')
  expect(texts('A=1; [ -n "$x" ] || exit; A=2; echo $A')).toContain('echo 2')
})

test('nocasematch keeps the case branch that differs only in case', () => {
  const f = 'f() { case $1 in x) other;; push) probe "$1";; esac; }; f PUSH'
  expect([texts(f), texts(`shopt -s nocasematch; ${f}`)]).toEqual([
    expect.not.arrayContaining(['probe PUSH']),
    expect.arrayContaining(['probe PUSH']),
  ])
})
