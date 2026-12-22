// What a shell reads as its script on stdin, the words it takes, and what the files it wrote hold.
import { expect, test } from 'bun:test'
import { commandsOf } from '../src/shell.ts'
import { sh } from './parse.ts'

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
