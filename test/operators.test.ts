import { expect, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { parseJson } from '../src/shellNodes.ts'

const NEW = `${homedir()}/.local/opt/shfmt-v3.14.1/shfmt`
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

test.skipIf(!existsSync(NEW))('shfmt 3.7.0 and 3.14.1 trees walk identically', () => {
  for (const c of COMMANDS) {
    expect(walk(NEW, c), c).toEqual(walk('shfmt', c))
  }
})
