// The decoder is held to the bash on this machine, not to a table of what bash is thought to do.
import { expect, test } from 'bun:test'
import { type AnsiMode, ansiC } from '../src/ansi.ts'

const ESCAPES =
  String.raw`\x{a}b \x{41}b \x{141}b \x{41b \x{}b \x{g} \x41 \x414 \412b \777 \0101 \101 \01412 \u41 \cJx \ca \c\\a \c1 \c? \e[ \n \\n`.split(
    ' ',
  )
const hex = (out: Uint8Array) => Buffer.from(out).toString('hex').replace(/00.*$/u, '')
const bash = (script: string, arg = '') =>
  hex(Bun.spawnSync(['bash', '-c', script, '_', arg]).stdout)

test('every escape decodes to the bytes bash gives it', () => {
  const wrong = (mode: AnsiMode, real: (t: string) => string) =>
    ESCAPES.filter((t) => mode === 'string' || !t.includes('\\c'))
      .map((t) => [t, real(t), hex(Buffer.from(ansiC(t, mode), 'latin1'))])
      .filter(([, want, got]) => want !== got)
  expect(wrong('string', (t) => bash(`printf %s $'${t}'`))).toEqual([])
  expect(wrong('format', (t) => bash('printf "$1"', t))).toEqual([])
  expect(wrong('b', (t) => bash('printf %b "$1"', t))).toEqual([])
  expect(wrong('echo', (t) => bash('echo -en "$1"', t))).toEqual([])
})
