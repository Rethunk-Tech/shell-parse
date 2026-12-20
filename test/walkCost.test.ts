import { expect, test } from 'bun:test'
import { type FileReader, readScriptFiles } from '../src/readFiles.ts'
import { commandsOf, expansionsRun, scriptOfAsync, walksRun } from '../src/shell.ts'
import { parse, TOOLS } from './parse.ts'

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
})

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
