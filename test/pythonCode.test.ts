import { expect, test } from 'bun:test'
import { pythonCode } from '../src/inlineCode.ts'

test('an escaped quote does not end a triple-quoted string, so the code after it stays code', () => {
  expect(pythonCode("x = '''a\\'''b''' ; run()")).toBe('x = "" ; run()')
  expect(pythonCode('x = """a\\"""b""" ; run()')).toBe('x = "" ; run()')
})

test('an f-string keeps the code in its braces, whatever quotes they hold', () => {
  const names = (text: string) => pythonCode(text).match(/\bv\d\b/gu) ?? []
  expect(names(`x = f"{"'"}"; v1 = 1; y = 'v2'`)).toEqual(['v1'])
  expect(names(`x = f"{ {} or "'"}"; v1; y = 'v2'`)).toEqual(['v1'])
  expect(names(`x = t"{"'"}"; v1; y = 'v2'`)).toEqual(['v1'])
  expect(names(`f"{{v1}} {v2!r:>{v3}} {d['v4']:%H:%M v5} \\N{v6} \\{v7}"`)).toEqual([
    'v2',
    'v3',
    'v7',
  ])
  expect(names(`s = f"{{"  # x\\\nv1`)).toEqual(['v1'])
  expect(names(`# it's v1\nv2 # "\nv3`)).toEqual(['v2', 'v3'])
  expect(names(`x = 1 and'a'; v1; y = ''`)).toEqual(['v1'])
  expect(names(`x = 1 if'{'else 2; v1; z = '}'`)).toEqual(['v1'])
  expect(pythonCode('x = 1 if 0 else\\\nv1')).toBe('x = 1 if 0 else v1')
  // Text no python runs stays whole, in time that does not grow with the nesting.
  const broken = `${'f"{'.repeat(20_000)}v1`
  expect(pythonCode(broken)).toBe(broken)
  expect(names(`f'{v1`)).toEqual(['v1'])
})
