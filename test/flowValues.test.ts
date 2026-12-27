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

test('a case on a known argument walks only the arms it can take', () => {
  const seen = (args: string, body: string) => texts(`bash x.sh ${args}`, { '/s/x.sh': body })
  const arms = 'up) echo up;; down) echo down;; *) echo other;; esac'
  const only = (all: string[]) =>
    ['echo up', 'echo down', 'echo other', 'echo glob'].filter((t) => all.includes(t))
  expect(only(seen('down', `case $1 in ${arms}`))).toEqual(['echo down'])
  expect(only(seen('x', `case "\${1:-up}" in ${arms}`))).toEqual(['echo other'])
  expect(only(seen('', `case \${1:-up} in ${arms}`))).toEqual(['echo up'])
  expect(only(seen('', `case $1 in ${arms}`))).toEqual(['echo other'])
  // A glob arm may take the word, so it and the arm that surely does both stay.
  expect(only(seen('down', `case $1 in d*) echo glob;; ${arms}`))).toEqual([
    'echo down',
    'echo glob',
  ])
  expect(
    only(seen('down', 'case $1 in up) echo up;; *) echo other;; d*) echo glob;; esac')),
  ).toEqual(['echo other'])
  // An unknown word, a fall-through and a default that is not plain text rule nothing out.
  for (const [args, body] of [
    ['"$X"', `case $1 in ${arms}`],
    ['up', `case $1 in ${arms.replaceAll(';;', ';&')}`],
    ['', `case \${1:-$X} in ${arms}`],
  ] as const) {
    expect(only(seen(args, body))).toEqual(['echo up', 'echo down', 'echo other'])
  }
  // What one of two possible arms sets is not certain after it.
  expect(seen('down', 'case $1 in d*) A=1;; down) A=2;; esac; echo $A')).toContain('echo ?')
  expect(seen('down', 'case $1 in up) A=1;; *) A=2;; esac; echo $A')).toContain('echo 2')
})

test('a definition is walked where a run may reach the function other than by a followed call', () => {
  const arms = 'f() { case $1 in a) echo a;; *) rm -rf /x;; esac; }; '
  const runs = (text: string) =>
    texts('bash /s/a.sh', { '/s/a.sh': text }).some((t) => t.startsWith('rm '))
  expect(runs(`${arms}f a`)).toBe(false)
  for (const reach of [
    'trap f EXIT',
    'timeout 5 f b',
    'export -f f; bash -c "$x"',
    '$x b',
    'eval "$x"',
    '. "$x"',
    'g() { trap f EXIT; }; g',
    'g() { $x; }; trap g EXIT',
  ]) {
    expect([reach, runs(`${arms}f a; ${reach}`)]).toEqual([reach, true])
  }
  expect(runs(`set -a; ${arms}set +a; f a`)).toBe(true)
  // The command's own functions are always walked: only there do the calls say where they stand.
  expect(texts(`${arms}f a`)).toContain('rm -rf /x')
  // A quoted path ends in its own file name, which f does not; unquoted, it may split into f and an argument.
  expect(runs(`${arms}f a; "$x/install.sh"`)).toBe(false)
  expect(runs(`${arms}f a; $x/install.sh`)).toBe(true)
  expect(runs(`${arms}f a; "\${a[@]}/install.sh"`)).toBe(true)
  expect(runs('d/install.sh() { rm -rf /x; }; "$x/install.sh"')).toBe(true)
})

test('an unreadable name in a script file runs only the functions that shell declared', () => {
  const read = (child: string, before = '') =>
    commandsOf(
      scriptOf('bash /s/p.sh', parse, undefined, {
        cwd: '/s',
        files: new Map([
          ['/s/p.sh', `${before}f() { rm -rf /x; }; ./c.sh`],
          ['/s/c.sh', child],
        ]),
      }) as never,
      { cwd: '/s' },
    ).flatMap((c) => (c.name === 'rm' ? [c.argv.at(-1)?.value] : []))
  expect(read('g() { rm /y; }; $x')).toEqual(['/y'])
  expect(read('g() { rm /y; }; $x', 'set -a; ')).toEqual(['/x', '/y'])
  expect(read('g() { rm /y; }; $x; bash -c "$y"', 'export -f f; ').sort()).toEqual(['/x', '/y'])
})

test('a function named, or possibly run, only by one that never runs is dropped', () => {
  const defs = 'a() { b; "$X" y; }; b() { probe; }; c() { b; }; '
  expect(texts(`${defs}echo hi`)).toEqual(['echo hi'])
  expect(texts(`${defs}c`)).toEqual(expect.arrayContaining(['c', 'probe']))
  expect(texts(`${defs}c`)).not.toContain('? y')
  expect(texts(`${defs}a`)).toEqual(expect.arrayContaining(['? y', 'probe']))
  expect(texts(`${defs}"$Z"`)).toEqual(expect.arrayContaining(['? y', 'probe']))
  expect(texts(`${defs}trap c EXIT`)).toContain('probe')
  // A function another one defines runs only when both are named.
  expect(texts('a() { d() { probe; }; }; echo d')).toEqual(['echo d'])
  expect(texts('a() { d() { probe; }; }; a; d')).toContain('probe')
})

test("a variable's name is no run of the function it shares it with", () => {
  const ran = (rest: string) => texts(`b() { probe; }; ${rest}`).includes('probe')
  for (const named of [
    'run "$b"',
    'run $b ${b} "${#b}" "${b[@]}"',
    'run "${b:-x}" "${b#x}"',
    'run "$((b + 1))" $((b))',
    'b=1; run "$b"',
  ]) {
    expect([named, ran(named)]).toEqual([named, false])
  }
  for (const used of [
    '"$b" x',
    '${b[@]} x',
    'eval "$b"',
    'timeout 5 "$b"',
    'env "$b"',
    'exec "$b"',
    'echo x | xargs "$b"',
    'trap "$b" EXIT',
    'command "$b"',
    'builtin "$b"',
    'mapfile -C "$b" a',
    'complete -F "$b" c',
    'compgen -C "$b"',
    'declare -n r="$b"; $r',
    'run "${!b}"',
    'run b "$x"',
    'run "${x:-b}"',
    'run "${x-b}"',
    'x=b; run "$x"',
    'run $$b',
    "run '$b'",
    'run "$(b)"',
    'run "${x:-$(b)}"',
    'run "${a[$(b)]}"',
    'run "$(($(b) + 1))"',
  ]) {
    expect([used, ran(used)]).toEqual([used, true])
  }
})

test('a function name only printed, tested or read into is no run of it', () => {
  const b = 'b() { probe; }; '
  const ran = (rest: string, files?: Record<string, string>) =>
    texts(`${b}${rest}`, files).includes('probe')
  for (const inert of [
    'echo b c',
    'echo "stop b" >&2',
    'echo b 2>/dev/null',
    "printf '%s\\n' b",
    '[ "$1" = b ]',
    'test b = "$x"',
    'read -r pid b _',
    'if [ x = b ]; then echo b; fi',
    'exec 9> /s/lock; echo b; exec 9>&-',
  ]) {
    expect([inert, ran(inert)]).toEqual([inert, false])
  }
  // A sourced file's echo is captured where the source is.
  expect(ran('. ./c.sh | sh', { '/s/c.sh': 'echo b' })).toBe(true)
  expect(ran('. ./c.sh > f; . ./f', { '/s/c.sh': 'echo b' })).toBe(true)
  expect(ran('eval "echo b" > f; . ./f')).toBe(true)
  expect(ran('{ . ./c.sh; } > f; . ./f', { '/s/c.sh': 'echo b' })).toBe(true)
  expect(ran('s() { . ./c.sh; }; s > f; . ./f', { '/s/c.sh': 'echo b' })).toBe(true)
  for (const used of [
    '$(echo b)',
    '`echo b`',
    'x=$(echo b); $x',
    'eval "$(echo b)"',
    'echo b | sh',
    'echo b | bash',
    '{ echo b; } | sh',
    'p() { echo b; }; p | sh',
    '. <(echo b)',
    'echo b > f; . ./f',
    '{ echo b; } > f; . ./f',
    'exec > f; echo b; . ./f',
    'while read l; do $l; done < <(echo b)',
    'run b',
    'f() { "$@"; }; f b',
    'trap b EXIT',
    'eval b',
    'command b',
    'builtin b',
    'echo x | xargs b',
    'export -f b; bash -c b',
    'find . -exec b {} ";"',
    'read x; "$x"',
    'printf -v x b; $x',
    'printf "$o" x b; $x',
    'echo() { "$1"; }; echo b',
    'alias echo=eval; echo b',
    'mapfile -C b a',
    'complete -F b c',
    "[ -v 'a[$(b)]' ]",
    "read 'a[$(b)]'",
    'echo b |& sh',
    'echo b >> f; source ./f',
    'echo b | tee f; . ./f',
    'printf b 1<> f; . ./f',
    '{ echo b >&2; } 2> f; . ./f',
    'exec 2> f; echo b >&2; . ./f',
    'exec 3> f; exec 1>&3; echo b; . ./f',
    'exec 3> f; echo b >&3; . ./f',
    'p() { echo b; }; p > f; . ./f',
    'p() { echo b >&2; }; p 2> f; . ./f',
    'p() { echo b; } > f; p; . ./f',
    'p() { echo b; }; x=$(p); $x',
    'coproc echo b; read -u "${COPROC[0]}" x; "$x"',
  ]) {
    expect([used, ran(used)]).toEqual([used, true])
  }
})
