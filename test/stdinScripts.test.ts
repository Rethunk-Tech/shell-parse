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
