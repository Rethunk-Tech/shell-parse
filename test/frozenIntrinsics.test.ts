import { expect, test } from 'bun:test'

// The guard runs inside a host that freezes the built-in prototypes; a walk must not write to them.
test('a function walk runs with the built-in prototypes frozen', () => {
  const run = Bun.spawnSync(
    [
      'bun',
      '-e',
      `for (const c of [Map, Set, Array, Object, String, Function]) Object.freeze(c.prototype)
const { commandsOf } = await import('./src/shell.ts')
const { sh } = await import('./test/parse.ts')
const calls = commandsOf(sh('f() { echo "$1"; }; f a; f a'), { cwd: '/s', home: '/h' })
console.log(JSON.stringify(calls.map((c) => c.argv.map((w) => w.text))))`,
    ],
    { cwd: `${import.meta.dir}/..` },
  )
  expect(`${run.stdout.toString()}${run.stderr.toString()}`.trim()).toBe(
    '[["f","a"],["echo","a"],["f","a"],["echo","a"]]',
  )
})
