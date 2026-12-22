import { expect, test } from 'bun:test'
import { DYN } from '../src/shellNodes.ts'
import { writeTexts } from '../src/writes.ts'
import { calls } from './parse.ts'

const argv = (command: string) =>
  calls(command).map((c) => c.argv.map((w) => w.text.replaceAll(DYN, '?')).join(' '))

test('find -execdir and -okdir run in a directory no one can name', () => {
  const cwd = (c: string) => calls(c).find((x) => x.name === 'touch')?.cwd
  expect(cwd('find /a -execdir touch b \\;')).toBeUndefined()
  expect(cwd('find /a -okdir touch b \\;')).toBeUndefined()
  expect(cwd('find /a -exec touch b \\;')).toBe('/s')
})

test('find -delete writes under its starting points', () => {
  const written = (c: string) => calls(c).flatMap((x) => writeTexts(x))
  expect(written('find a /b -name x -delete')).toEqual(['a', '/b'])
  expect(written('find -delete')).toEqual(['.'])
  expect(written('find -H -L -P a -delete')).toEqual(['a'])
  expect(written('find -files0-from f -delete')).toEqual([DYN])
  expect(written('find a -print')).toEqual([])
})

test('command -v among any of its options looks a command up and runs nothing', () => {
  for (const c of ['command -pv ls /tmp', 'command -p -v ls /tmp', 'command -V ls']) {
    expect([c, argv(c).some((a) => a.startsWith('ls'))]).toEqual([c, false])
  }
  expect(argv('command -p git push')).toContain('git push')
  expect(argv('command -- ls -v')).toContain('ls -v')
})
