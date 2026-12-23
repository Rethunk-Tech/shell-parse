import { expect, test } from 'bun:test'
import { pythonCode } from '../src/inlineCode.ts'

test('an escaped quote does not end a triple-quoted string, so the code after it stays code', () => {
  expect(pythonCode("x = '''a\\'''b''' ; run()")).toBe('x = "" ; run()')
  expect(pythonCode('x = """a\\"""b""" ; run()')).toBe('x = "" ; run()')
})
