import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { gitVerb } from '../src/shellCall.ts'
import type { Call } from '../src/shellNodes.ts'
import { calls } from './parse.ts'

const pushes = (c: string) => calls(c).some(isPush)

test('non-ASCII whitespace does not shift the offsets of a nested call', () => {
  expect(pushes(`echo "\u00a0\u00a0\u00a0\u00a0"; bash -c "git push"`)).toBe(true)
})

test('a naked declaration argument runs the substitution it holds', () => {
  for (const c of [
    'export $(git push)',
    'typeset -x $(git push)',
    'set -a; declare "$(git push)"',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('a shell-invoked hook function keeps its definition calls though nothing names it', () => {
  expect(pushes('command_not_found_handle() { git push --force; }; xyzzy')).toBe(true)
  expect(pushes('f() { git push; }; echo hi')).toBe(false)
})

test('a known-empty expansion is no word, and braces or globs in the program or verb are run-only', () => {
  for (const c of ['X=; $X git push', 'E=; git $E push']) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(calls('{"git",push}')[0]?.argv[0]?.value).toBeUndefined()
  expect(calls('gi? push')[0]?.name).toBe('')
  for (const c of ['git pu{sh,"x"}', 'git pus[h]', 'git pu?h']) {
    expect([c, gitVerb(calls(c)[0] as Call)?.verb]).toEqual([c, undefined])
  }
  expect(gitVerb(calls('git status *.ts')[0] as Call)?.verb).toBe('status')
})

test('eval skips a leading --', () => {
  expect(pushes('eval -- git push')).toBe(true)
  expect(pushes('eval -- "git push"')).toBe(true)
})
