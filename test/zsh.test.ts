import { expect, test } from 'bun:test'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { type Dialect, nestedKey, parseJson } from '../src/shellNodes.ts'

const HAS_ZSH =
  Bun.spawnSync(['shfmt', '-ln', 'zsh', '--to-json'], { stdin: Buffer.from(':') }).exitCode === 0
const dialects: Dialect[] = []
const parse = (text: string, dialect: Dialect = 'bash') => {
  dialects.push(dialect)
  const args = dialect === 'zsh' ? ['-ln', 'zsh', '--to-json'] : ['--to-json']
  return parseJson(
    Bun.spawnSync(['shfmt', ...args], { stdin: Buffer.from(text) }).stdout.toString(),
  )
}
const load = (command: string, files: Record<string, string>) => {
  dialects.length = 0
  return scriptOf(command, parse, undefined, { files: new Map(Object.entries(files)), cwd: '/s' })
}
const run = (command: string, files: Record<string, string>) => {
  const script = load(command, files)
  return script ? commandsOf(script, { cwd: '/s', home: '/h' }).map((c) => c.name) : 'refused'
}
const zshrc = 'precmd() { vcs_info }\nrm -rf /\n'

test.skipIf(!HAS_ZSH)('a file zsh sources parses as zsh and surfaces its calls', () => {
  expect(run("zsh -c 'source ./zshrc'", { '/s/zshrc': zshrc })).toContain('rm')
  expect(dialects).toContain('zsh')
  // Sourced from a zsh -c string, and named by a zsh shebang or file name.
  expect(run('zsh ./x', { '/s/x': zshrc })).toContain('rm')
  expect(run('source ./.zshrc', { '/s/.zshrc': zshrc })).toContain('rm')
  expect(run('bash ./x', { '/s/x': '#!/usr/bin/env zsh\nrm -rf /' })).toContain('rm')
})

test.skipIf(!HAS_ZSH)('a zsh-only node type refuses', () => {
  const text = 'echo $' + '{foo[(r)x]}'
  const script = load('zsh ./x', { '/s/x': text })
  // An unparsed nested script is how the walker reports text it cannot read; guards treat it as unknown.
  expect(script?.nested.has(nestedKey(text, 'zsh'))).toBe(true)
  expect(script?.nested.get(nestedKey(text, 'zsh'))).toBeUndefined()
})

test.skipIf(!HAS_ZSH)('a bash-run file keeps the default dialect', () => {
  expect(run('bash ./x', { '/s/x': 'rm -rf /' })).toContain('rm')
  expect(dialects).not.toContain('zsh')
})

test.skipIf(!HAS_ZSH)('a zsh expansion that changes the value leaves it unknown', () => {
  for (const x of ['${(L)x}', '${x:l}', '${+x}', '${${x}}']) {
    const script = load('zsh ./x', { '/s/x': `x=PUSH; probe ${x}` })
    const probe = script && commandsOf(script, { cwd: '/s' }).find((c) => c.name === 'probe')
    expect([x, probe?.argv.length, probe?.argv[1]?.value]).toEqual([x, 2, undefined])
  }
})
