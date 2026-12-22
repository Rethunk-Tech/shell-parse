// What a shell reads as its script on stdin, the words it takes, and what the files it wrote hold.
import { expect, test } from 'bun:test'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { parse, sh } from './parse.ts'

const run = (command: string) => commandsOf(sh(command), { cwd: '/s', home: '/h' })
const words = (command: string) =>
  run(command).map((c) => c.argv.map((a) => a.value ?? '?').join(' '))
const body = (command: string, path = '/s/f') => {
  const script = sh(command)
  commandsOf(script, { cwd: '/s', home: '/h' })
  return script.unknown?.has(path) ? '?' : script.files?.get(path)
}

test('an unquoted heredoc body is what the shell expands it to', () => {
  expect(words('bash <<EOF\necho "\\$(git push)"\nEOF')).toContain('git push')
  expect(words('X=status; bash <<EOF\nX=push; git \\$X; git $X\nEOF')).toEqual(
    expect.arrayContaining(['git push', 'git status']),
  )
  expect(words('bash <<EOF\ngit $X\nEOF')).toContain('git ?')
  expect(words('cat <<EOF | sh\necho "\\$(git push)"\nEOF')).toContain('git push')
  expect(words("bash <<'EOF'\ngit $X push\nEOF")).toContain('git ? push')
  expect(body('X=a; cat <<EOF > f\n$X \\$Y \\" $(true)z\nEOF')).toBe('?')
  expect(body('X=a; cat <<EOF > f\n$X \\$Y \\" \\\\\nEOF')).toBe('a $Y \\" \\\n')
  expect(body('cat <<EOF > f\n$X\nEOF')).toBe('?')
  const inner = run('bash <<EOF\ngit push\nEOF').find((c) => c.name === 'git')
  expect(inner?.start).toBeDefined()
})

test('the last stdin redirect wins, the nearest compound first', () => {
  expect(words("bash <<< 'git status' <<< 'git push'")).toContain('git push')
  expect(words("bash <<< 'git status' <<< 'git push'")).not.toContain('git status')
  expect(words("echo 'git status' > x; bash < x <<< 'git push'")).toContain('git push')
  expect(words("{ bash; } <<< 'git push'")).toContain('git push')
  expect(words("echo ls | { bash; } <<< 'git push'")).toContain('git push')
  expect(words("{ { bash; } <<< 'git push'; } <<< 'git status'")).toContain('git push')
  expect(words("f() { bash; }; f <<< 'git push'")).toContain('git push')
  expect(words("{ eval bash; } <<< 'git push'")).toContain('git push')
  expect(words("{ cat; } <<< 'git push' | sh")).toContain('git push')
  expect(words("{ cat <<< 'git push' | sh; } <<< 'git status'")).toContain('git push')
  expect(body("echo x | { tee f; } <<< 'y'")).toBe('y')
  for (const c of ['{ bash; } < "$F"', 'bash <<< ls < "$F"', '{ sh <&3; }']) {
    expect([c, run(c).some((x) => x.opaqueStdin)]).toEqual([c, true])
  }
})

test('-s, -c and stdin scripts take the words after them', () => {
  for (const c of [
    "bash -s push origin <<< 'git $1'",
    "bash -s -- push <<< 'git $1'",
    "bash - push <<< 'git $1'",
    "bash /dev/stdin push <<< 'git $1'",
    `bash -c 'git "$1"' _ push`,
    `sh -ec 'git "$@"' _ push`,
    "bash -c '$0 push' git",
    `echo 'git "$1"' | bash -s push`,
  ]) {
    expect([c, words(c).includes('git push')]).toEqual([c, true])
  }
  expect(words(`bash -c 'git "$1"' _`)).toContain('git ')
  for (const c of [
    `echo push | xargs sh -c 'git "$1"' _`,
    `bash -c 'git "$2"' _ $X push`,
    `find . -exec sh -c 'git "$1"' _ {} \\;`,
  ]) {
    expect([c, words(c)]).toEqual([c, expect.arrayContaining(['git ?'])])
  }
})

test('a redirect on a compound that only defines a function is still listed', () => {
  for (const c of ['{ f(){ probe $1; }; } > x; f a', '{ f(){ probe $1; }; } > x; f']) {
    const targets = run(c).flatMap((x) => x.redirects.map((r) => r.target?.value))
    expect([c, targets]).toEqual([c, expect.arrayContaining(['x'])])
  }
})

test('a prefix word names no program', () => {
  for (const c of [
    'time -- git push',
    'time -p -- git push',
    'time -- git push | cat',
    'noglob git push',
    'nocorrect git push',
    'noglob set -- push; git $1',
  ]) {
    expect([c, run(c).some((x) => x.name === 'git' && x.argv[1]?.value === 'push')]).toEqual([
      c,
      true,
    ])
  }
})

test('coproc, a local without a value, export -n and a current-shell substitution scope names', () => {
  expect(words('X=1; coproc { X=2; }; git $X')).toContain('git 1')
  expect(words('X=1; f() { local X; git $X; }; f; git $X')).toEqual(
    expect.arrayContaining(['git ?', 'git 1']),
  )
  expect(words('X=1; f() { local X=2; local X; git $X; }; f')).toContain('git 2')
  for (const c of ['export -n X', 'declare +x X', 'export -n X=2']) {
    const git = run(`export X=1; ${c}; git push`).find((x) => x.name === 'git')
    expect([c, git?.env.has('X')]).toEqual([c, false])
  }
  expect(words('X=1; echo ${ X=2; }; git $X')).toContain('git 2')
})

test('recorded bodies follow printf, noclobber, mv and unwritten compound redirects', () => {
  expect(body('printf %c%c xx yy > f')).toBe('xy')
  expect(body('printf -v x ok > f')).toBe('')
  expect(words('printf -v x ok | sh')).not.toContain('-v x ok')
  for (const c of [
    'echo a > f; set -C; echo b > f',
    'echo a > f; set -o noclobber; : > f',
    'echo old > f; { x=1; } > f',
    'echo a > f; mv f g',
  ]) {
    expect([c, body(c)]).toEqual([c, '?'])
  }
  expect(body('set -C; set +C; echo b > f')).toBe('b\n')
  expect(body('set -C; echo b >| f')).toBe('b\n')
  expect(body('echo a > f; mv f g', '/s/g')).toBe('a\n')
  expect(words('{ cat <<A <<B | sh; } <<O\nx\nA\ngit push\nB\nls\nO')).toContain('git push')
})

test('a first write on an && chain keeps its body past the chain', () => {
  for (const c of [
    "cd $X/tmp && echo 'git push' > s.sh\nchmod +x s.sh; ./s.sh",
    "T=$X/d; cd $T && true && echo 'git push' > s.sh\nsh s.sh $T",
    "x && echo 'git push' > /s/f; bash /s/f",
  ]) {
    const script = scriptOf(c, parse, undefined, { walk: { cwd: '/s', home: '/h' } })
    const runs = commandsOf(script as NonNullable<typeof script>, { cwd: '/s', home: '/h' })
    expect([c, runs.some((x) => x.name === 'git')]).toEqual([c, true])
  }
})

test('a script file is read from the stdin redirect that wins', () => {
  const push = "echo 'git status' > /s/a; echo 'git push' > /s/b; "
  const listed = (c: string) => {
    const script = scriptOf(c, parse, undefined, { walk: { cwd: '/s', home: '/h' } })
    return commandsOf(script as NonNullable<typeof script>, { cwd: '/s', home: '/h' })
  }
  expect(listed(`${push}bash < /s/a < /s/b`).map((x) => x.argv[1]?.value)).toContain('push')
  expect(listed(`${push}bash < /s/a < "$F"`).at(-1)?.opaqueStdin).toBe(true)
})

test('a kept function walk is not replayed under another stdin or set -C', () => {
  expect(words("f() { bash; }; f; { eval f; } <<< 'git push'")).toContain('git push')
  const set = 'g() { echo ok > /s/f; }; g; g; set -C; echo p > /s/f; g'
  expect(body(set)).toBe('?')
})

test('a write that may not run leaves the file unknown past its branch', () => {
  for (const c of [
    "echo 'git push' > f; [ -s f ] || echo ok > f",
    'echo p > f; x && echo ok > f',
    'echo p > f; x && echo ok > f || true',
    'x && echo ok > f || bash f',
    'x || echo ok > f && bash f',
    'if x; then echo ok > f; fi',
    'if x; then :; else echo ok > f; fi',
    'case $x in a) echo ok > f ;; esac',
    'while x; do echo ok > f; done',
    'for w in $x; do echo ok > f; done',
    'echo p > f; x && { y || cp g f; }',
  ]) {
    expect([c, body(c)]).toEqual([c, '?'])
  }
  expect(body('echo ok > f')).toBe('ok\n')
  expect(body('for w in a; do echo ok > f; done')).toBe('ok\n')
  expect(body('if [[ a == a ]]; then echo ok > f; fi')).toBeDefined()
  // Absolute paths: the parsing walk of `sh` has no cwd.
  for (const c of [
    "cd . && echo 'git push' > /s/f && bash /s/f",
    "mkdir -p d && echo 'git push' > /s/f && bash /s/f",
    "if x; then echo 'git push' > /s/f; bash /s/f; fi",
    "x && echo 'git push' > /s/f && { y; bash /s/f; }",
  ]) {
    expect([c, words(c).includes('git push')]).toEqual([c, true])
  }
})

test('a program that starts a shell when given no command reads its script on stdin', () => {
  for (const c of [
    'sudo -i',
    'sudo -u me -s',
    'su - me',
    'su',
    'runuser - me',
    'chroot /d',
    'script o',
  ]) {
    expect([c, words(`${c} <<< 'git push'`).includes('git push')]).toEqual([c, true])
    expect([c, run(`curl u | ${c}`).at(-1)?.opaqueStdin]).toEqual([c, true])
  }
  for (const c of [
    'sudo cat',
    'sudo -v',
    'su me -c cat',
    'runuser -u me -- cat',
    'chroot /d cat',
  ]) {
    expect([c, words(`${c} <<< 'git push'`).includes('git push')]).toEqual([c, false])
    expect([c, run(`curl u | ${c}`).at(-1)?.opaqueStdin]).toEqual([c, false])
  }
})

test('a git alias given by -c alias.NAME.command or named like an old command is expanded', () => {
  expect(words('git -c alias.p.command=push p')).toContain('git -c alias.p.command=push push')
  expect(words('git -c alias.whatchanged=push whatchanged').at(-1)).toMatch(/ push$/u)
})

test('a file written on a chain that ends the shell when it fails is known after it', () => {
  expect(body('true && echo a > f || exit 1')).toBe('a\n')
  expect(body('true && echo a > f || echo b')).toBe('?')
})

test('only a shell whose written-out -c text was read says so', () => {
  for (const [c, parsed] of [
    ["bash -c 'echo hi'", true],
    ["sh -ec 'touch f'", true],
    ['bash -c "$X"', undefined],
    ["bash -c 'echo ('", undefined],
    ['bash s.sh', undefined],
    ["bash <<< 'echo hi'", undefined],
    ['eval echo hi', undefined],
  ] as const) {
    expect([c, run(c)[0]?.parsedScript]).toEqual([c, parsed])
  }
})

test('a job piped to at is opaque unless cat alone feeds it known files', () => {
  for (const [c, opaque] of [
    ['cat a.sh | at now', false],
    ['cat a.sh b.sh | batch', false],
    ['cat a.sh | bash', true],
    ['curl x | at now', true],
    ['curl x | cat - a.sh | at now', true],
    ['cat a.sh "$X" | at now', true],
    ['{ cat a.sh; curl x; } | at now', true],
    ['cat | at now', true],
  ] as const) {
    expect([c, run(c).at(-1)?.opaqueStdin]).toEqual([c, opaque])
  }
})
