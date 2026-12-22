// What a script file holds after the calls before it, read as the body a later run of it takes.
import { expect, test } from 'bun:test'
import { commandsOf } from '../src/shell.ts'
import { sh } from './parse.ts'

// The body of each file after one walk and after a second walk of the same Script.
const walked = (command: string) => {
  const script = sh(command)
  return [0, 1].map(() => {
    commandsOf(script, { cwd: '/s', home: '/h' })
    return Object.fromEntries(
      [...(script.files ?? [])].concat([...(script.unknown ?? [])].map((p) => [p, '?'])),
    )
  })
}
const after = (command: string, path = '/s/f') => {
  const [first, second] = walked(command)
  expect([command, second]).toEqual([command, first as Record<string, string>])
  return first?.[path]
}

test('echo ends its text with a newline unless a leading flag holds n', () => {
  expect(after('echo a > f; echo b >> f')).toBe('a\nb\n')
  expect(after("echo -n 'git ' > f; echo push >> f")).toBe('git push\n')
  expect(after('echo -e -n x > f')).toBe('x')
  expect(after('echo a -n > f')).toBe('a -n\n')
})

test('an append survives a second walk of the write before it', () => {
  expect(after("printf 'echo a\\n' > f; printf 'git push\\n' >> f; bash f")).toBe(
    'echo a\ngit push\n',
  )
})
