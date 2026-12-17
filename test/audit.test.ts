import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { calls } from './parse.ts'

const pushes = (c: string) => calls(c).some(isPush)

test('non-ASCII whitespace does not shift the offsets of a nested call', () => {
  expect(pushes(`echo "\u00a0\u00a0\u00a0\u00a0"; bash -c "git push"`)).toBe(true)
})

test('a naked declaration argument runs the substitution it holds', () => {
  for (const c of ['export $(git push)', 'typeset -x $(git push)', 'set -a; declare "$(git push)"']) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('a shell-invoked hook function keeps its definition calls though nothing names it', () => {
  expect(pushes('command_not_found_handle() { git push --force; }; xyzzy')).toBe(true)
  expect(pushes('f() { git push; }; echo hi')).toBe(false)
})
