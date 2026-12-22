import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { type FileReader, scriptOfFiles, unreadScripts } from '../src/readFiles.ts'
import { fileScriptOf, recipesOf } from '../src/scriptFile.ts'
import { commandsOf, scriptOf } from '../src/shell.ts'
import type { Script } from '../src/shellNodes.ts'
import type { W } from '../src/shellWords.ts'
import { parse } from './parse.ts'

const WALK = { cwd: '/w', home: '/h' }
const memory = (files: Record<string, string>): FileReader => ({
  exists: async (p) => p in files,
  stat: async (p) => ({ kind: 'file', size: files[p]?.length ?? 0 }),
  read: async (p) => {
    const text = files[p]
    if (text === undefined) {
      throw new Error('ENOENT')
    }
    return text
  },
  readHead: async () => new Uint8Array(),
  list: async (dir) => [
    ...new Set(
      Object.keys(files)
        .filter((p) => p.startsWith(`${dir}/`))
        .map((p) => p.slice(dir.length + 1).split('/')[0] ?? ''),
    ),
  ],
})
const run = async (command: string, files: Record<string, string>) => {
  const script = await scriptOfFiles(command, async (t) => parse(t), memory(files), undefined, {
    cwd: WALK.cwd,
    walk: WALK,
  })
  if (!script) {
    throw new Error('refused')
  }
  return { pushes: commandsOf(script, WALK).some(isPush), unread: unreadScripts(script) }
}
const pkg = (scripts: Record<string, string>, more: object = {}) =>
  JSON.stringify({ ...more, scripts })
const ship = pkg({ ship: 'git push' })

test('git config alias.NAME.command binds NAME', async () => {
  expect((await run('git config alias.P.command push; git P', {})).pushes).toBe(true)
  expect((await run('git config alias.p.command log; git p', {})).pushes).toBe(false)
})

test('a script a recipe names is read from the directory its runner uses', async () => {
  const files = {
    '/w/sub/Makefile': 'ship:\n\tbash ./d.sh\n',
    '/w/sub/package.json': pkg({ ship: './d.sh' }),
    '/w/sub/d.sh': 'git push',
  }
  for (const c of ['make -C sub ship', 'npm --prefix sub run ship']) {
    expect([c, (await run(c, files)).pushes]).toEqual([c, true])
  }
})

test('a recipe runs in the directory its runner uses', async () => {
  const call = (command: string) =>
    commandsOf(scriptOf(command, parse, undefined, { cwd: '/w' }) as Script, WALK)[0] as never
  for (const [command, dir] of [
    ['make -C sub ship', '/w/sub'],
    ['npm --prefix sub run ship', '/w/sub'],
    ['just -f sub/justfile ship', '/w/sub'],
    ['just -f sub/justfile -d other ship', '/w/other'],
    ['just --justfile sub/justfile --working-directory=other ship', '/w/other'],
  ] as const) {
    const [r] = recipesOf(call(command), '/w')
    expect([command, r?.cwd]).toEqual([command, dir])
    const files = new Map([[r?.key ?? '', 'bash ./d.sh']])
    const w = { script: { files }, opts: { cwd: '/w' } } as unknown as W
    expect(fileScriptOf(w, call(command))?.dir?.value).toBe(dir)
  }
  // The packages of a selector run each in their own directory.
  const root = pkg({}, { workspaces: ['p/*'] })
  const own = pkg({ ship: 'bash ./d.sh' })
  const files = {
    '/w/package.json': root,
    '/w/p/a/package.json': own,
    '/w/p/a/d.sh': 'git push',
  }
  expect((await run('npm -ws run ship', files)).pushes).toBe(true)
})

test('a package manager option and its value are not the script', async () => {
  const files = { '/w/package.json': ship, '/w/sub/package.json': ship }
  for (const c of [
    'npm --loglevel silent run ship',
    'npm run --loglevel silent ship',
    'bun run --cwd sub ship',
    'bun run --cwd=sub ship',
    'pnpm run --reporter silent ship',
    'yarn --mutex network run ship',
  ]) {
    expect([c, (await run(c, files)).pushes]).toEqual([c, true])
  }
  expect((await run('npm restart', { '/w/package.json': pkg({ stop: 'git push' }) })).pushes).toBe(
    true,
  )
})

test('a selector covering several packages is unread unless each shows the script', async () => {
  const root = pkg({}, { workspaces: ['p/*'] })
  const all = { '/w/package.json': root, '/w/p/a/package.json': ship, '/w/p/b/package.json': ship }
  const one = { ...all, '/w/p/b/package.json': pkg({}) }
  for (const c of [
    'npm -ws run ship',
    'npm run ship --workspaces',
    'pnpm -r run ship',
    'pnpm recursive run ship',
    "pnpm --filter '*' ship",
    "bun run --filter '*' ship",
    'yarn workspaces run ship',
  ]) {
    expect([c, await run(c, all)]).toEqual([c, { pushes: true, unread: [] }])
    expect([c, (await run(c, one)).unread]).toEqual([c, ['/w/package.json']])
  }
  expect((await run('npm -ws run ship --if-present', one)).unread).toEqual([])
  expect((await run('pnpm -r exec ls', one)).unread).toEqual([])
})
