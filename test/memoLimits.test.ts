import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { type FileReader, scriptOfFiles } from '../src/readFiles.ts'
import { commandsOf, expandRepeats, scriptOf } from '../src/shell.ts'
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

test('a kept file walk is not replayed inside a text it recursed to, or out of a trial pass', async () => {
  const cycle = { 'a.sh': 'bash b.sh\ngit push\n', 'b.sh': 'bash a.sh\n', 'c.sh': 'bash b.sh\n' }
  const recorded = (command: string) => {
    const files = new Map(Object.entries(cycle).map(([k, v]) => [`/w/${k}`, v]))
    const script = scriptOf(command, parse, undefined, { files, cwd: WALK.cwd }) as Script
    return walk(script).some(isPush)
  }
  expect(recorded('bash a.sh')).toBe(true)
  expect(recorded('bash c.sh')).toBe(true)

  const loop = await read('while true; do bash f.sh; done', {
    'f.sh': 'x=/t; while read -r y; do rm "$x"; x=/etc/passwd; done\n',
  })
  const removed = walk(loop).flatMap((c) => (c.name === 'rm' ? [c.argv[1]?.value] : []))
  expect(removed).toEqual([undefined])

  // A substitution inside a piped run stays outside the pipe on a replay too.
  const piped = await read('bash p.sh | cat; bash p.sh | cat', { 'p.sh': 'x=$(git status)\n' })
  const pipes = walk(piped).flatMap((c) => (c.name === 'git' ? [c.pipes.length] : []))
  expect(pipes).toEqual([0, 0])
})

test('a brace range is counted before it is built, padded and tilde-expanded', async () => {
  const words = async (items: string) =>
    walk(await read(`for i in ${items}; do echo "$i"; done; git push`)).map((c) =>
      c.argv.map((a) => a.value).join(' '),
    )
  expect(await words('{1..999999999999}')).toEqual(['echo ', 'git push'])
  expect(await words('{1..200}{1..200}{1..200}')).toEqual(['echo ', 'git push'])
  const echoed = async (items: string) =>
    (await words(items)).slice(0, -1).map((c) => c.slice('echo '.length))
  expect(await echoed('{01..03}')).toEqual(['01', '02', '03'])
  expect((await echoed('{1..010}'))[0]).toBe('001')
  expect(await echoed('{-01..1}')).toEqual(['-01', '000', '001'])
  expect(await echoed('~/{a,b}')).toEqual(['/h/a', '/h/b'])
})

// The outer script is kept after the text table emptied under it; no later text may take its id.
test('an edited script is not served the walk of the text it replaced', () => {
  const pushed = (files: Record<string, string>) => {
    const script = scriptOf('bash s.sh', parse, undefined, {
      files: new Map(Object.entries(files).map(([k, v]) => [`/w/${k}`, v])),
      cwd: WALK.cwd,
    }) as Script
    // The options scriptOf walked with, so one walk serves both.
    const calls = commandsOf(script, { cwd: WALK.cwd })
    return calls.flatMap((c) => (c.name === 'git' ? [c.argv[2]?.value] : []))
  }
  for (let i = 0; i < 200; i += 1) {
    pushed({ 's.sh': `echo filler${i}\n` })
  }
  const subs = Array.from({ length: 100 }, (_, i) => [`f${i}.sh`, `echo sub${i}\n`])
  const runs = subs.map(([name]) => `bash ${name}\n`).join('')
  pushed({ 's.sh': runs, ...Object.fromEntries(subs) })
  for (let i = 0; i < 300; i += 1) {
    // The files the replaced walk read still stand, so only its key tells the two apart.
    const edited = { 's.sh': `git push o${i}\n`, ...Object.fromEntries(subs) }
    expect(pushed(edited)).toEqual([`o${i}`])
  }
}, 60_000)

test('expandRepeats keeps every run of repeats that overlap', async () => {
  const s = await read('for i in a b; do bash x.sh; bash y.sh; done', {
    'x.sh': 'echo x\n',
    'y.sh': 'echo y\n',
  })
  const echoed = expandRepeats(walk(s)).flatMap((c) =>
    c.name === 'echo' ? [c.argv[1]?.value] : [],
  )
  expect(echoed).toEqual(['x', 'y', 'x', 'y'])
})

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
