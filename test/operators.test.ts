import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { parseJson } from '../src/shellNodes.ts'

const OLD = '/usr/bin/shfmt'
const opOf = (bin: string) =>
  Bun.spawnSync([bin, '--to-json'], { stdin: Buffer.from('a|b') })
    .stdout.toString()
    .match(/"Op": (\S+?),?\n/)?.[1]
// The old tree encodes operators as numbers, 3.13+ as strings.
const HAS_OLD =
  existsSync(OLD) && /^\d/.test(opOf(OLD) ?? '') && opOf('shfmt')?.startsWith('"') === true
const walk = (bin: string, command: string) => {
  const parse = (text: string) =>
    parseJson(Bun.spawnSync([bin, '--to-json'], { stdin: Buffer.from(text) }).stdout.toString())
  const script = scriptOf(command, parse)
  return script ? commandsOf(script, { cwd: '/s', home: '/h' }) : 'refused'
}

// Each command exercises a decoded operator: pipes, lists, every redirect, ${x@P}, each [[ ]] test op.
const COMMANDS = [
  'ls | wc && true || false',
  'ls |& wc',
  'echo a >f 2>&1 >>g <h <>i >&2 <&0 >|j &>k &>>l',
  'cat <<x\nhi\nx',
  'cat <<-x\nhi\nx',
  'cat <<<s',
  'echo $' + '{x@P}',
  'echo $' + '{x@Q}',
  '[[ -v a[$(id)] ]]',
  '[[ $(a) -eq 1 && $(b) -ne 2 && $(c) -le 3 && $(d) -ge 4 && $(e) -lt 5 && $(f) -gt 6 ]]',
  '[[ $(a) == b && $(c) =~ d && -n $(e) ]]',
]

test.skipIf(!HAS_OLD)('shfmt 3.7.0 and 3.14.1 trees walk identically', () => {
  for (const c of COMMANDS) {
    expect(walk('shfmt', c), c).toEqual(walk(OLD, c))
  }
})

test('parseJson rejects non-File JSON', () => {
  expect(parseJson('not json')).toBeUndefined()
  expect(parseJson('null')).toBeUndefined()
  expect(parseJson('[]')).toBeUndefined()
  expect(parseJson('{"Type":"CallExpr"}')).toBeUndefined()
  expect(parseJson('{"Type":"File","Stmts":[]}')).toEqual({ Type: 'File', Stmts: [] })
})
