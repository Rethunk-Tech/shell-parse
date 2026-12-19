import { expect, test } from 'bun:test'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { parse, TOOLS } from './parse.ts'

// A 1450-line harness script and the script it runs, walked for four distinct calls.
const FIXTURES = `${import.meta.dir}/fixtures`
const R = '/R/scripts'
const SNIPPETS = [
  'f() { rm -rf "$1"; }; f /a; f /b',
  'f() { echo "$1"; }; g() { f "$1"; }; g x && S=/t || S=/u; rm $S',
  'X=1; true && X=2; false || X=3; for i in a b; do rm $X$i; done',
  'a=(x y); [ -n "$a" ] && a=(z); echo "$a" | cat; cd d && Q=/q; rm $Q',
]
const digest = (calls: unknown) => Bun.hash(JSON.stringify(calls)).toString()
const walk = (text: string, files?: Map<string, string>) => {
  const s = scriptOf(text, parse, undefined, { files, cwd: '/R', tools: TOOLS })
  return commandsOf(s as NonNullable<typeof s>, { cwd: '/R', home: '/h' })
}

// The expected digests are what the walk produced before the walk-cost change: a faster walk gives the same calls.
test('the walk of the harness fixture and a snippet corpus is unchanged', async () => {
  const files = new Map([
    [`${R}/vm/harness`, await Bun.file(`${FIXTURES}/harness.sh`).text()],
    [`${R}/worktree-seed`, await Bun.file(`${FIXTURES}/worktree-seed.sh`).text()],
  ])
  const cmd = [1, 2, 3, 4].map((i) => `scripts/vm/harness a${i} b${i}`).join('; ')
  const harness = walk(cmd, files)
  expect([harness.length, digest(harness), ...SNIPPETS.map((t) => digest(walk(t)))]).toEqual([
    37_836,
    '17432804646730214439',
    '746073529392521999',
    '9536642442313427474',
    '9182581359582349889',
    '16751472938967088625',
  ])
})
