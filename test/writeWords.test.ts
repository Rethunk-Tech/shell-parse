import { expect, test } from 'bun:test'
import { writeTexts } from '../src/writes.ts'
import { calls } from './parse.ts'

const texts = (cmd: string) => calls(cmd).flatMap((c) => writeTexts(c))
// Each row: a command, the paths it must name, and the words it must not.
type Row = [string, string[], string[]?]
// The rows that fail, each with the paths it lacks and the words it should not have.
const wrong = (rows: Row[]) =>
  rows.flatMap(([cmd, want, never = []]) => {
    const got = texts(cmd)
    const lacks = want.filter((w) => !got.includes(w))
    const extra = never.filter((w) => got.includes(w))
    return lacks.length + extra.length === 0 ? [] : [{ cmd, lacks, extra }]
  })

test('an output flag value is read attached, clustered and shortened', () => {
  const rows: Row[] = [
    ['sort -oF a', ['F']],
    ['sort -uoF a', ['F']],
    ['sort --out=F a', ['F']],
    ['sort --o F a', ['F']],
    ['sort -to a', [], ['a']],
    ['shuf -n1 -oF a', ['F']],
    ['gpg -aoF a', ['F']],
    ['curl -sSLoF http://h/x', ['F']],
    ['curl -sD F -o a http://h/x', ['F']],
    ['curl -o /dev/null -sDF http://h/x', ['F']],
    ['curl -#LO http://h/x.sh', ['x.sh']],
    ['wget -qOF http://h/y', ['F'], ['y']],
    ['wget -qPD http://h/y', ['D/y']],
    ['cp --target=D a', ['D']],
    ['cp --t=D a', ['D']],
    ['cp -Sbkt a F', ['F']],
    ['mv -tD a', ['D']],
    ['mv --target=D a', ['D']],
    ['patch -oF a p', ['F']],
    ['patch -dD -p1', ['D/x']],
    ['git archive -oF HEAD', ['F']],
    ['git archive --outp=F HEAD', ['F']],
    ['git format-patch -oD -1', ['D/x']],
    ['gh release download v1 -OF', ['F']],
  ]
  expect(wrong(rows)).toEqual([])
})
