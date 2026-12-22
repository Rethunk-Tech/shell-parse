import { expect, test } from 'bun:test'
import { type FileReader, readScriptFiles } from '../src/readFiles.ts'
import { commandsOf, commandsOfAsync, scriptOf, scriptOfAsync, walksRun } from '../src/shell.ts'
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
const digest = (calls: unknown) =>
  Bun.hash(JSON.stringify(calls, (k, v) => (k === 'readFile' ? undefined : v))).toString()
const walk = (text: string, files?: Map<string, string>) => {
  const s = scriptOf(text, parse, undefined, { files, cwd: '/R', tools: TOOLS })
  return commandsOf(s as NonNullable<typeof s>, { cwd: '/R', home: '/h' })
}

// The expected digests are what the walk produced before the walk-cost change: a faster walk gives the same calls.
test('the walk of the harness fixture and a snippet corpus is unchanged', async () => {
  const files = new Map([
    [`${R}/vm/harness`, await Bun.file(`${FIXTURES}/harness`).text()],
    [`${R}/worktree-seed`, await Bun.file(`${FIXTURES}/worktree-seed`).text()],
  ])
  const cmd = [1, 2, 3, 4].map((i) => `scripts/vm/harness a${i} b${i}`).join('; ')
  const harness = walk(cmd, files)
  expect([harness.length, digest(harness), ...SNIPPETS.map((t) => digest(walk(t)))]).toEqual([
    36_551,
    '17205597241329528090',
    '746073529392521999',
    '9536642442313427474',
    '9182581359582349889',
    '16751472938967088625',
  ])
})

// The guard's flow (complete, read the script files, walk) over the harness: the completion rounds walk with the
// options the final walk uses, so each state of the script is walked once, not once per option set.
test('reading the harness walks each state of the script once', async () => {
  const disk: Record<string, string> = {
    [`${R}/vm/harness`]: await Bun.file(`${FIXTURES}/harness`).text(),
    [`${R}/worktree-seed`]: await Bun.file(`${FIXTURES}/worktree-seed`).text(),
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
  const before = walksRun()
  const script = await scriptOfAsync('bash /R/scripts/vm/harness a b', asyncParse, undefined, {
    tools: TOOLS,
  })
  await readScriptFiles(script as NonNullable<typeof script>, asyncParse, reader, opts)
  const calls = commandsOf(script as NonNullable<typeof script>, opts)
  expect(calls.length).toBe(8150)
  // One walk before any file is read, then one per state the reading changed: a text is parsed as the walk meets it.
  expect(walksRun() - before).toBe(4)
})

test('the same vars in another key order are served from the memo', () => {
  const script = scriptOf('rm $A $B', parse)
  if (!script) {
    throw new Error('rm $A $B did not parse')
  }
  const before = walksRun()
  commandsOf(script, { vars: { A: '1', B: '2' } })
  commandsOf(script, { vars: { B: '2', A: '1' } })
  expect(walksRun() - before).toBe(1)
})

test('two walks at once of one kept parse give what each gives alone', async () => {
  const harness = await Bun.file(`${FIXTURES}/harness`).text()
  const files = new Map([[`${R}/vm/harness`, harness]])
  const trees = new Map<string, ReturnType<typeof parse>>()
  const kept = (text: string) => {
    trees.set(text, trees.get(text) ?? parse(text))
    return trees.get(text)
  }
  const make = () => {
    const s = scriptOf('scripts/vm/harness a', kept, undefined, { files, cwd: '/R', tools: TOOLS })
    return s as NonNullable<typeof s>
  }
  const opts = { cwd: '/R', home: '/h' }
  const alone = commandsOf(make(), opts).length
  const both = await Promise.all([1, 2].map(() => commandsOfAsync(make(), opts)))
  expect(both.map((c) => c.length)).toEqual([alone, alone])
})

test('a text is parsed where the walk meets it, and one that does not parse is asked for once', async () => {
  const asked: string[] = []
  const slow = async (text: string) => {
    asked.push(text)
    await new Promise((resolve) => setTimeout(resolve, 0))
    return text === 'if (' ? undefined : parse(text)
  }
  const before = walksRun()
  const nested = `f() { bash -c 'bash -c "echo $1; ls"'; }; f a; f b`
  const [one, two] = await Promise.all([scriptOfAsync(nested, slow), scriptOfAsync(nested, slow)])
  expect(walksRun() - before).toBeLessThanOrEqual(4)
  const names = (s: typeof one) => s && commandsOf(s).map((c) => c.name)
  expect(names(one)).toEqual(names(scriptOf(nested, parse)))
  expect(names(two)).toEqual(names(one))
  asked.length = 0
  const bad = await scriptOfAsync(`for i in 1 2 3; do bash -c 'if ('; done`, slow)
  expect([...(bad?.nested ?? [])].map(([, tree]) => tree)).toEqual([undefined])
  expect(asked.filter((t) => t === 'if (').length).toBe(1)
})
