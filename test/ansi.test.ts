// Decoding is held to the bash on this machine, not to a table of what bash is thought to do.
import { expect, test } from 'bun:test'
import { type AnsiMode, ansiC } from '../src/ansi.ts'
import { calls } from './parse.ts'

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

test('every short quoted or bare word is the text bash passes', () => {
  const texts = ['']
  for (const t of texts) {
    if (t.length < 5) {
      texts.push(...['\\', '\n', 'a', '#', '"', '$'].map((c) => t + c))
    }
  }
  const quoted = texts.filter((t) => /^(?:\\[\s\S]|[^\\"$])*$/u.test(t)).map((t) => `"${t}"`)
  const bare = texts.filter((t) => /^(?:\\[\s\S]|[^\\"$\n#])*$/u.test(t)).map((t) => `x${t}y`)
  const words = [...quoted, ...bare]
  const script = words.map((w) => `p ${w}`).join('\n')
  const real = Bun.spawnSync(['bash'], {
    stdin: Buffer.from(`p() { printf '%s\\0' "$1"; }\n${script}\n`),
  })
  const want = real.stdout.toString().split('\0').slice(0, -1)
  const got = calls(script).flatMap((c) => (c.name === 'p' ? [c.argv[1]?.value] : []))
  expect(want.length).toBe(words.length)
  expect(words.filter((_, i) => want[i] !== got[i])).toEqual([])
})

test('a shell handed a double-quoted script runs the lines after an escaped backslash', () => {
  expect(calls('bash -c "true #\\\\\nrm x"').map((c) => c.name)).toContain('rm')
})

test('a heredoc delimiter split over two lines is as bare as it was', () => {
  const body = (delimiter: string) =>
    calls(`python3 - <<${delimiter}\na = '\\\\'\nEF`)[0]?.redirects[0]?.body?.text
  expect(body('EF')).toBe("a = '\\'\n")
  expect(body('E\\\nF')).toBe("a = '\\'\n")
  expect(body("'EF'")).toBe("a = '\\\\'\n")
})
