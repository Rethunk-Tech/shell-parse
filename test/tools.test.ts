import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { gitVerb } from '../src/shellCall.ts'
import type { ToolRule } from '../src/shellNodes.ts'
import { parse, TOOLS } from './parse.ts'

const calls = (command: string, tools?: readonly ToolRule[]) => {
  const script = scriptOf(command, parse, undefined, { tools })
  if (!script) {
    throw new Error(`shfmt refused: ${command}`)
  }
  return commandsOf(script, { cwd: '/s' })
}

test('rgit reads as git only when the script is read with its rule', () => {
  expect(calls('rgit push').some(isPush)).toBe(false)
  expect(calls('rgit -C /r push').map((c) => gitVerb(c))).toEqual([undefined])
  expect(calls('rgit -C /r push', TOOLS).map((c) => gitVerb(c)?.verb)).toEqual(['push'])
  expect(calls('rgit land', TOOLS).some(isPush)).toBe(true)
  expect(calls('rgit push', TOOLS).some(isPush)).toBe(false)
})

test('gate hands its command on only when the script is read with its rule', () => {
  const names = (tools?: readonly ToolRule[]) =>
    calls('gate git push origin', tools).map((c) => c.name)
  expect(names()).toEqual(['gate'])
  expect(names(TOOLS)).toEqual(['gate', 'git'])
})

test('gate skips the value of --skip and --result', () => {
  for (const c of ['gate --skip lint git push', 'gate --result /tmp/r.json git push']) {
    expect(calls(c, TOOLS).some(isPush)).toBe(true)
  }
})

test('one command text read with different tools keeps each reading', () => {
  const text = 'gate git push'
  for (const tools of [undefined, TOOLS, [], undefined, TOOLS]) {
    expect(calls(text, tools).some(isPush)).toBe(tools === TOOLS)
  }
})
