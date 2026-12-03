import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { calls } from './parse.ts'

const pushes = (c: string) => calls(c).some(isPush)

test('isPush is true for every verb that sends commits', () => {
  for (const c of [
    'git push',
    'git -C /r push origin main',
    'rgit push',
    'git-push origin main',
    '/usr/lib/git-core/git-push origin main',
    'git send-pack /r main',
    'git-send-pack /r main',
    'git subtree push --prefix p origin main',
    'git push -o ci.skip origin main',
    'git push -o -n origin main',
    'git push --no-dry-run origin',
    'git push -n --no-dry-run',
    'git push -- -n',
    'git push --dry-run --no-dry origin main',
    'git push -uo -n origin main',
    'git push --push-opt -n origin main',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('isPush is false for a dry run, help or a call that is no push', () => {
  for (const c of [
    'git push -n',
    'git push --dry-run origin main',
    'git push -fn origin main',
    'git push --no-dry-run --dry-run',
    'git push -h',
    'git push --help',
    'git push -fh',
    'git send-pack -n /r main',
    'git subtree push --dry-run p',
    'git-push -n',
    'git commit --push',
    'git pull',
    'echo git push',
    'git subtree pull p',
  ]) {
    expect([c, pushes(c)]).toEqual([c, false])
  }
})
