import { expect, test } from 'bun:test'
import { calls } from './parse.ts'

const argv = (command: string) => calls(command).map((c) => c.argv.map((w) => w.text).join(' '))

test('a tmux word ending in an escaped ; ends that tmux command', () => {
  for (const c of [
    'tmux new -d git push\\; kill-server',
    "tmux new 'git push;' send-keys x",
    'tmux ls\\; new-window git push',
  ]) {
    expect([c, argv(c).filter((a) => a === 'git push')]).toEqual([c, ['git push']])
  }
  // `\\\\;` reaches tmux as `\;`, a literal semicolon.
  expect(argv("tmux new 'git push\\;' x")).not.toContain('git push')
})
