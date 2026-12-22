import { expect, test } from 'bun:test'
import { DYN } from '../src/shellNodes.ts'
import { calls } from './parse.ts'

const argv = (command: string) =>
  calls(command).map((c) => c.argv.map((w) => w.text.replaceAll(DYN, '?')).join(' '))

test('command -v among any of its options looks a command up and runs nothing', () => {
  for (const c of ['command -pv ls /tmp', 'command -p -v ls /tmp', 'command -V ls']) {
    expect([c, argv(c).some((a) => a.startsWith('ls'))]).toEqual([c, false])
  }
  expect(argv('command -p git push')).toContain('git push')
  expect(argv('command -- ls -v')).toContain('ls -v')
})
