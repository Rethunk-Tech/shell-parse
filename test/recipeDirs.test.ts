import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { type FileReader, scriptOfFiles, unreadScripts } from '../src/readFiles.ts'
import { commandsOf } from '../src/shell.ts'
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
