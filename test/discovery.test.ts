import { expect, test } from 'bun:test'
import { type FileReader, scriptOfFiles, unreadScripts } from '../src/readFiles.ts'
import { parse } from './parse.ts'

const CWD = '/w'
const WALK = { cwd: CWD, home: '/h' }
const asyncParse = async (text: string) => parse(text)

// A FileReader over a map of path to text; a path with no entry is missing.
const memory = (files: Record<string, string>): FileReader => {
  const bytes = (p: string) => {
    const f = files[p]
    if (f === undefined) {
      throw new Error('ENOENT')
    }
    return new TextEncoder().encode(f)
  }
  return {
    exists: async (p) => p in files,
    stat: async (p) => ({ kind: 'file', size: bytes(p).length }),
    read: async (p) => new TextDecoder().decode(bytes(p)),
    readHead: async (p, n) => bytes(p).slice(0, n),
    list: async (dir) =>
      Object.keys(files)
        .filter((p) => p.startsWith(`${dir}/`))
        .map((p) => p.slice(dir.length + 1).split('/')[0] ?? ''),
  }
}
const runWith = async (command: string, reader: FileReader) => {
  const script = await scriptOfFiles(command, asyncParse, reader, undefined, {
    cwd: CWD,
    walk: WALK,
  })
  if (!script) {
    throw new Error('refused')
  }
  return script
}

test('a script an earlier call rewrites is unread, one written only later is read', async () => {
  const files = { '/w/x.sh': 'git status\n' }
  for (const write of [
    'sed -i s/status/push/ x.sh',
    'curl -o x.sh https://e.test/x',
    'rsync h:x x.sh',
  ]) {
    for (const use of ['bash x.sh', './x.sh']) {
      const command = `${write}; ${use}`
      const script = await runWith(command, memory(files))
      expect([command, unreadScripts(script)]).toEqual([command, ['/w/x.sh']])
    }
  }
  const later = await runWith('bash x.sh; sed -i s/status/push/ x.sh', memory(files))
  expect(unreadScripts(later)).toEqual([])
  expect(later.files?.get('/w/x.sh')).toBe('git status\n')
})

test('a FIFO, socket or device is reported unread and never read', async () => {
  for (const command of ['bash pipe', './pipe', 'make -f pipe', 'python3 pipe']) {
    let reads = 0
    const reader: FileReader = {
      ...memory({ '/w/pipe': '' }),
      stat: async () => ({ kind: 'other', size: 0 }),
      read: async () => String(++reads),
      readHead: async () => new Uint8Array(++reads),
    }
    expect([command, unreadScripts(await runWith(command, reader))]).toEqual([command, ['/w/pipe']])
    expect(reads).toBe(0)
  }
})
