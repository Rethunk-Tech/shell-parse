import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { type FileReader, scriptOfFiles } from '../src/readFiles.ts'
import { commandsOf } from '../src/shell.ts'
import { CALLS_CUT, type Script } from '../src/shellNodes.ts'
import { parse } from './parse.ts'

const WALK = { cwd: '/w', home: '/h' }
const reader = (files: Record<string, string>): FileReader => {
  const bytes = (p: string) => {
    const f = files[p.replace('/w/', '')]
    if (f === undefined) {
      throw new Error('ENOENT')
    }
    return new TextEncoder().encode(f)
  }
  return {
    exists: async (p) => p.replace('/w/', '') in files,
    stat: async (p) => ({ kind: 'file', size: bytes(p).length }),
    read: async (p) => new TextDecoder().decode(bytes(p)),
    readHead: async (p, n) => bytes(p).slice(0, n),
    list: async () => Object.keys(files),
  }
}
const read = async (command: string, files: Record<string, string> = {}): Promise<Script> => {
  const script = await scriptOfFiles(command, async (t) => parse(t), reader(files), undefined, {
    cwd: WALK.cwd,
    walk: WALK,
  })
  if (!script) {
    throw new Error('refused')
  }
  return script
}
const walk = (s: Script) => commandsOf(s, WALK)

test('a walk stopped at the expansion cap is marked cut', async () => {
  const many = (name: string) => Array(16).fill(name).join('; ')
  const s = await read(
    `t(){ git "$1"; }; a(){ :; }; b(){ ${many('a')}; }; c(){ ${many('b')}; }; d(){ ${many('c')}; }; t status; d; d; d; t push`,
  )
  walk(s)
  expect(s.nested.has(CALLS_CUT)).toBe(true)
})

// A second Script of the same command must say it was cut, as the first did: with no file recorded the file walk
// is what could be replayed, with one the whole script's walk too.
test('a cut walk is not kept', async () => {
  const files = { 'big.sh': `${':\n'.repeat(100_000)}git push\n` }
  for (const command of ['bash big.sh', 'echo x > log; bash big.sh']) {
    for (const run of [1, 2]) {
      const s = await read(command, files)
      walk(s)
      expect([command, run, s.nested.has(CALLS_CUT)]).toEqual([command, run, true])
    }
  }
}, 60_000)

test('a repeat never collapses onto a run outside the walk being kept', async () => {
  const s = await read('bash outer.sh; bash outer.sh; echo z > log; bash p.sh', {
    'outer.sh': 'bash inner.sh\necho y > log\n',
    'inner.sh': 'git push\n',
    'p.sh': 'bash q.sh\n',
    'q.sh': 'echo y > log\nbash r.sh\n',
    'r.sh': 'echo r\n',
  })
  expect(walk(s).some(isPush)).toBe(true)
})
