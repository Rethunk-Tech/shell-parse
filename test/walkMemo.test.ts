import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { nestedKey } from '../src/shellNodes.ts'
import { gate } from '../src/tools/gate.ts'
import { rgit } from '../src/tools/rgit.ts'
import { parse } from './parse.ts'

const names = (script: NonNullable<ReturnType<typeof scriptOf>>) =>
  commandsOf(script, { cwd: '/s', home: '/h' }).map((c) => c.name)

test('a walk read with a text unparsed is not replayed once the text parses', () => {
  // A text of plain words is read without the parser, so the nested text here has a separator.
  const text = 'bash -c "echo hi; echo bye"'
  const script = scriptOf(text, (t) => (t === text ? parse(t) : undefined))
  const s = script as NonNullable<typeof script>
  expect(names(s)).toEqual(['bash'])
  s.nested.set(nestedKey('echo hi; echo bye'), parse('echo hi; echo bye'))
  expect(names(s)).toEqual(['bash', 'echo', 'echo'])
})

test('tools changed in place or assigned after a walk are read again', () => {
  const script = scriptOf('rgit push', parse, undefined, { tools: [] })
  const s = script as NonNullable<typeof script>
  const tools: (typeof rgit)[] = []
  s.tools = tools
  const pushes = () => commandsOf(s, { cwd: '/s', home: '/h' }).some(isPush)
  expect(pushes()).toBe(false)
  tools.push(rgit)
  expect(pushes()).toBe(true)
  s.tools = [gate]
  expect(pushes()).toBe(false)
})
