import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { gitConfigOf, gitVerb } from '../src/shellCall.ts'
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
  expect(calls('rgit push', TOOLS).some(isPush)).toBe(true)
  expect(calls('rgit land', TOOLS).some(isPush)).toBe(false)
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

test('gate -C runs what it wraps in that directory, a computed one leaving it unknown', () => {
  const cwdOf = (c: string, name: string) => calls(c, TOOLS).find((x) => x.name === name)?.cwd
  expect(cwdOf('gate -C /v -- touch f', 'touch')).toBe('/v')
  expect(cwdOf('gate -C d touch f', 'touch')).toBe('/s/d')
  expect(cwdOf('gate -C "$(mk)" -- touch f', 'touch')).toBeUndefined()
  expect(cwdOf('gate touch f', 'touch')).toBe('/s')
  expect(cwdOf('gate -C /v -- sh -c "$P"', 'gate')).toBe('/s')
})

test('one command text read with different tools keeps each reading', () => {
  const text = 'gate git push'
  for (const tools of [undefined, TOOLS, [], undefined, TOOLS]) {
    expect(calls(text, tools).some(isPush)).toBe(tools === TOOLS)
  }
})

test('gitConfigOf lists the pairs a git call sets, the command line over the environment', () => {
  const env = 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.pager GIT_CONFIG_VALUE_0'
  const rows: [string, [string, string | undefined][]][] = [
    ["git -c core.pager='git push' log", [['core.pager', 'git push']]],
    [
      'git -c Core.FSMonitor=x -c Remote.Ori.Url=u status',
      [
        ['core.fsmonitor', 'x'],
        ['remote.Ori.url', 'u'],
      ],
    ],
    ['git -c core.bare log', [['core.bare', 'true']]],
    ['A=v git --config-env=core.pager=A log', [['core.pager', 'v']]],
    ['A=v git --config-env core.pager=A log', [['core.pager', 'v']]],
    ['git --config-env=core.pager=NOPE log', [['core.pager', undefined]]],
    [`${env}=p git log`, [['core.pager', 'p']]],
    [`${env}=p git -c core.pager=q log`, [['core.pager', 'q']]],
    ['git -c "$K=1" log', [['', undefined]]],
    ['git -c core.pager="$P" log', [['', undefined]]],
    [`${env}=x rgit -C /r log`, [['core.pager', 'x']]],
  ]
  for (const [cmd, want] of rows) {
    const call = calls(cmd, TOOLS).at(-1)
    expect([...(call ? gitConfigOf(call) : [])]).toEqual(want)
  }
})
