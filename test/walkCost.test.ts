import { expect, test } from 'bun:test'
import { type FileReader, readScriptFiles } from '../src/readFiles.ts'
import {
  commandsOf,
  commandsOfAsync,
  expandRepeats,
  expansionsRun,
  scriptOf,
  scriptOfAsync,
  walksRun,
} from '../src/shell.ts'
import { MAX_CALLS } from '../src/shellNodes.ts'
import { setYielder, setYieldSlice, yieldsRun } from '../src/walkSteps.ts'
import { parse, sh, TOOLS } from './parse.ts'

// The guard's flow over a command that calls the 1450-line harness script once and four times. The walk
// count is asserted; the milliseconds are only printed (they vary with load).
const FIXTURES = `${import.meta.dir}/fixtures`
const H = 'scripts/vm/harness'
const ONE = `${H} up real`
const FOUR = `${H} up real; ${H} run real; ${H} down real; ${H} up gate`

const measure = async (command: string) => {
  const disk: Record<string, string> = {
    '/R/scripts/vm/harness': await Bun.file(`${FIXTURES}/harness`).text(),
    '/R/scripts/worktree-seed': await Bun.file(`${FIXTURES}/worktree-seed`).text(),
  }
  const bytes = (p: string) => new TextEncoder().encode(disk[p])
  const reader: FileReader = {
    exists: async (p) => p in disk,
    stat: async (p) => ({ kind: 'file', size: bytes(p).length }),
    read: async (p) => disk[p] ?? '',
    readHead: async (p, n) => bytes(p).slice(0, n),
    list: async () => [],
  }
  const asyncParse = async (text: string) => parse(text)
  const opts = { cwd: '/R', home: '/h', vars: { PATH: '/bin' } }
  const walks = walksRun()
  const t0 = performance.now()
  const script = await scriptOfAsync(command, asyncParse, undefined, { tools: TOOLS })
  await readScriptFiles(script as NonNullable<typeof script>, asyncParse, reader, opts)
  const calls = commandsOf(script as NonNullable<typeof script>, opts)
  const ms = Math.round(performance.now() - t0)
  const ran = walksRun() - walks
  console.log(`walkCost: ${calls.length} calls, ${ran} walks, ${ms} ms: ${command}`)
  return { calls: calls.length, walks: ran }
}

test('the harness walk cost for one call and for four', async () => {
  const one = await measure(ONE)
  const four = await measure(FOUR)
  expect(one.walks).toBeLessThanOrEqual(four.walks)
  // A hang guard, not a speed bound.
}, 30_000)

test('a kept file walk survives an unrelated file the command records after it', async () => {
  const disk: Record<string, string> = { '/R/a.sh': 'f() { :; }\nf; f; f\n' }
  const reader: FileReader = {
    exists: async (p) => p in disk,
    stat: async (p) => ({ kind: 'file', size: disk[p]?.length ?? 0 }),
    read: async (p) => disk[p] ?? '',
    readHead: async (p, n) => new TextEncoder().encode(disk[p]).slice(0, n),
    list: async () => [],
  }
  const asyncParse = async (text: string) => parse(text)
  const opts = { cwd: '/R', home: '/h', vars: { PATH: '/bin' } }
  const before = expansionsRun()
  const script = await scriptOfAsync(
    'bash a.sh; echo x > /R/other; bash a.sh',
    asyncParse,
    undefined,
    {
      tools: TOOLS,
    },
  )
  await readScriptFiles(script as NonNullable<typeof script>, asyncParse, reader, opts)
  commandsOf(script as NonNullable<typeof script>, opts)
  // The second run of a.sh replays the first: the file written between them is not one a.sh read.
  expect(expansionsRun() - before).toBe(3)
})

// Sixty functions (the walk follows at most 64 nested calls) that each call the one before: every definition
// walks the callees below it again, so the expansions grow with the square of the count unless a body already
// walked from the same state is replayed.
const chainOf = (n: number) =>
  [
    'f0() { echo base; }',
    ...Array.from({ length: n - 1 }, (_, i) => `f${i + 1}() { f${i}; echo ${i + 1}; }`),
    `f${n - 1}`,
  ].join('\n')
const walked = (text: string) => {
  const before = expansionsRun()
  const out = commandsOf(sh(text), { cwd: '/s', home: '/h' })
  return { out, expansions: expansionsRun() - before }
}

// The digest is the calls the walk produced before function walks were kept: a faster walk gives the same calls.
test('mutually calling functions are expanded once per state, not once per definition', () => {
  const { out, expansions } = walked(chainOf(60))
  expect([out.length, Bun.hash(JSON.stringify(out)).toString()]).toEqual([
    3720,
    '14351940772366069886',
  ])
  expect(expansions).toBeLessThan(400)
  // In a script file, a body only followed calls reach is walked where it is called and nowhere else.
  const script = scriptOf('bash /s/a.sh', parse, undefined, {
    cwd: '/s',
    files: new Map([['/s/a.sh', chainOf(60)]]),
  })
  expect(commandsOf(script as NonNullable<typeof script>, { cwd: '/s' })).toHaveLength(121)
})

test('a function called from a substitution in a piped stage keeps its own pipes and its via', () => {
  const text = [
    'inner() { cat /k; }',
    'prep() { echo "$(inner)"; }',
    'prep | sha256sum',
    'prep | sha256sum',
  ].join('\n')
  const { out } = walked(text)
  // The substitution's cat is in no pipeline, each echo is stage 0 of its own, numbered after the one before,
  // and the second prep replays the first.
  expect(
    out.map((c) => [c.name, c.via, c.subst, c.pipes.map((p) => `${p.id}:${p.stage}`)]).slice(4),
  ).toEqual([
    ['prep', undefined, false, ['0:0']],
    ['inner', 'prep', true, []],
    ['cat', 'inner', true, []],
    ['echo', 'prep', false, ['0:0']],
    ['sha256sum', undefined, false, ['0:1']],
    ['prep', undefined, false, ['1:0']],
    ['inner', 'prep', true, []],
    ['cat', 'inner', true, []],
    ['echo', 'prep', false, ['1:0']],
    ['sha256sum', undefined, false, ['1:1']],
  ])
})

test('a replayed function call reads the variables it is called with and leaves the ones it sets', () => {
  const echoed = (text: string, last: number) =>
    walked(text)
      .out.filter((c) => c.name === 'echo')
      .slice(-last)
      .map((c) => c.argv[1]?.value)
  // The body reads X: the same body gives each X its own calls, and X back to a value it had gives that call again.
  expect(echoed('f() { echo "$X"; }; X=1; f; X=2; f; X=1; f', 3)).toEqual(['1', '2', '1'])
  // The body sets X: a replayed call still sets it, for the call that reads it after.
  expect(echoed('f() { X=$1; }; g() { echo $X; }; f a; g; f b; g; f a; g', 3)).toEqual([
    'a',
    'b',
    'a',
  ])
})

test('a long walk hands control back and finds the calls a sync walk finds', async () => {
  const text = `f() { echo in; }; ${Array.from({ length: 100 }, (_, i) => `echo ${i}; f`).join('; ')}`
  const asyncParse = async (t: string) => parse(t)
  const fresh = async () =>
    (await scriptOfAsync(text, asyncParse, undefined, { tools: TOOLS })) as NonNullable<
      Awaited<ReturnType<typeof scriptOfAsync>>
    >
  setYieldSlice(0)
  try {
    const before = yieldsRun()
    const yielded = await commandsOfAsync(await fresh(), { cwd: '/R' })
    expect(yieldsRun() - before).toBeGreaterThan(5)
    expect(JSON.stringify(yielded)).toBe(JSON.stringify(commandsOf(await fresh(), { cwd: '/R' })))
    expect(yielded).toHaveLength(301)
  } finally {
    setYieldSlice(10)
  }
})

// A sandboxed host has no global timer: the walk waits on the sleep the host passes instead.
test('an async walk waits on the yielder a host sets', async () => {
  const text = Array.from({ length: 100 }, (_, i) => `echo ${i}`).join('; ')
  const script = (await scriptOfAsync(text, async (t: string) => parse(t), undefined, {
    tools: TOOLS,
  })) as NonNullable<Awaited<ReturnType<typeof scriptOfAsync>>>
  let waits = 0
  setYieldSlice(0)
  setYielder(async () => {
    waits += 1
  })
  try {
    await commandsOfAsync(script, { cwd: '/R' })
    expect(waits).toBeGreaterThan(5)
  } finally {
    setYieldSlice(10)
    setYielder(() => new Promise((resolve) => setTimeout(resolve, 0)))
  }
})

test('two walks in flight each wait on their own script’s wait', async () => {
  const text = Array.from({ length: 100 }, (_, i) => `echo ${i}`).join('; ')
  const waits = { a: 0, b: 0 }
  const namedScript = async (name: 'a' | 'b', parked: boolean) =>
    (await scriptOfAsync(text, async (t: string) => parse(t), undefined, {
      tools: TOOLS,
      wait: async () => {
        waits[name] += 1
        return parked && waits[name] > 20 ? new Promise(() => undefined) : undefined
      },
    })) as NonNullable<Awaited<ReturnType<typeof scriptOfAsync>>>
  setYieldSlice(0)
  try {
    const [a, b] = await Promise.all([namedScript('a', true), namedScript('b', false)])
    const parked = Promise.all(
      Array.from({ length: 5 }, () => commandsOfAsync({ ...a }, { cwd: '/R' })),
    )
    const settled = parked.then(() => 'done')
    expect(await commandsOfAsync(b, { cwd: '/R' })).toHaveLength(100)
    expect(waits.a).toBeGreaterThan(0)
    expect(await Promise.race([settled, Bun.sleep(0).then(() => 'parked')])).toBe('parked')
  } finally {
    setYieldSlice(10)
  }
})

const walkedDisk = async (disk: Record<string, string>, command: string) => {
  const reader: FileReader = {
    exists: async (p) => p in disk,
    stat: async (p) => ({ kind: 'file', size: disk[p]?.length ?? 0 }),
    read: async (p) => disk[p] ?? '',
    readHead: async (p, n) => new TextEncoder().encode(disk[p]).slice(0, n),
    list: async () => [],
  }
  const asyncParse = async (text: string) => parse(text)
  const opts = { cwd: '/R', home: '/h', vars: { PATH: '/bin' } }
  const script = await scriptOfAsync(command, asyncParse, undefined, { tools: TOOLS })
  await readScriptFiles(script as NonNullable<typeof script>, asyncParse, reader, opts)
  return commandsOf(script as NonNullable<typeof script>, opts)
}

test('a script run again from the same state is listed once with a repeat count', async () => {
  const list = await walkedDisk(
    { '/R/a.sh': 'echo a\necho b\n' },
    'bash a.sh; bash a.sh; bash a.sh',
  )
  expect(list.repeats.length).toBe(1)
  expect(list.repeats[0]?.times).toBe(2)
  expect(list.map((c) => c.name)).toEqual(['bash', 'echo', 'echo', 'bash', 'bash'])
  const all = expandRepeats(list).map((c) => `${c.name}`)
  expect(all).toEqual(Array.from({ length: 3 }, () => ['bash', 'echo', 'echo']).flat())
})

test('a run reading a file an earlier run wrote is listed once when its calls are the same', async () => {
  const same = await walkedDisk({ '/R/a.sh': 'cat /R/f\necho y > /R/f\n' }, 'bash a.sh; bash a.sh')
  expect(same.repeats.length).toBe(1)
  expect(expandRepeats(same).map((c) => c.name)).toEqual([
    'bash',
    'cat',
    'echo',
    'bash',
    'cat',
    'echo',
  ])
})

test('six runs of a long script stay under the call cap', async () => {
  const body = 'echo x\n'.repeat(20_000)
  const list = await walkedDisk(
    { '/R/a.sh': body },
    Array.from({ length: 6 }, () => 'bash a.sh').join('; '),
  )
  expect(list.length).toBeLessThan(MAX_CALLS)
  expect(list.repeats.length).toBe(1)
  expect(expandRepeats(list).length).toBe(6 * 20_001)
})

test('a function holding a call only the run knows is released once while another stays uncalled', async () => {
  const list = await walkedDisk(
    { '/R/a.sh': 'f() {\n"$x"\necho in-f\n}\n"$x"\n' },
    'g() { git push; }; bash a.sh',
  )
  expect(list.map((c) => c.name)).toEqual(['bash', '', 'echo', ''])
})

test('a harness-sized script that rewrites what it reads is kept and listed once', async () => {
  const body = `cat /R/f\necho y > /R/f\n${'echo x\n'.repeat(30_000)}`
  const list = await walkedDisk(
    { '/R/a.sh': body },
    Array.from({ length: 4 }, () => 'bash a.sh').join('; '),
  )
  expect(list.length).toBeLessThan(MAX_CALLS)
  expect(list.repeats.length).toBe(1)
  expect(expandRepeats(list).length).toBe(4 * 30_003)
})
