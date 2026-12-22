import { expect, test } from 'bun:test'
import {
  type FileReader,
  scriptOfFiles,
  unreadScripts,
  unwrittenScripts,
} from '../src/readFiles.ts'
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
  const mode = await runWith('chmod +x x.sh && touch x.sh && ./x.sh', memory(files))
  expect(unreadScripts(mode)).toEqual([])
  const later = await runWith('bash x.sh; sed -i s/status/push/ x.sh', memory(files))
  expect(unreadScripts(later)).toEqual([])
  expect(later.files?.get('/w/x.sh')).toBe('git status\n')
})

test('an included makefile is read once, and too many includes leave the recipe unread', async () => {
  const counting = (files: Record<string, string>) => {
    const reads: string[] = []
    const reader = memory(files)
    const read = async (p: string) => {
      reads.push(p)
      return reader.read(p)
    }
    return { reads, reader: { ...reader, read } }
  }
  const self = counting({ '/w/Makefile': `${'include Makefile\n'.repeat(25)}push:\n\tgit push\n` })
  const script = await runWith('make push', self.reader)
  expect(unreadScripts(script)).toEqual([])
  expect(self.reads.length).toBe(2)

  const names = Array.from({ length: 101 }, (_, i) => `m${i}.mk`)
  const many = counting({
    ...Object.fromEntries(names.map((n) => [`/w/${n}`, ''])),
    '/w/Makefile': `include ${names.join(' ')}\npush:\n\tgit push\n`,
  })
  expect(unreadScripts(await runWith('make nosuch', many.reader))).toEqual(['/w/Makefile'])
  expect(many.reads.length).toBe(1)
})

test('named, pattern and double-colon rules all make a target, in file order', async () => {
  const makefile = 'all: a.done b\n\n%.done:\n\techo p $@\nb::\n\techo one\nb c::\n\techo two\n'
  const script = await runWith('make all', memory({ '/w/Makefile': makefile }))
  expect(script.files?.get('/w/Makefile#all')).toBe('echo p a.done\necho one\necho two')
})

test('each source takes the assignment made before it', async () => {
  const script = await runWith(
    'bash x.sh',
    memory({
      '/w/x.sh': 'D=/w/a\nsource "$D/s.sh"\ncd "$E"\nE=/w/b\nsource "$E/s.sh"\n',
      '/w/a/s.sh': 'echo a\n',
      '/w/b/s.sh': 'echo b\n',
    }),
  )
  expect(script.files?.get('/w/x.sh')).toBe(
    "D=/w/a\nsource '/w/a/s.sh'\ncd \"$E\"\nE=/w/b\nsource '/w/b/s.sh'\n",
  )
})

test('a named recipe that is not found, or read without an include, is unread', async () => {
  const big = Array.from({ length: 6 }, (_, i) => [`/w/d${i}.mk`, `include d${i + 1}.mk\n`])
  const rows: [string, string, Record<string, string>][] = [
    ['make ship', 'Makefile', { '/w/Makefile': 'include mk/[ab].mk\nother:\n' }],
    ['make ship', 'Makefile', { '/w/Makefile': '-include $(X)\nship: dep\n' }],
    ['make', 'Makefile', { '/w/Makefile': 'include $(X)\n' }],
    [
      'make ship',
      'Makefile',
      { '/w/Makefile': 'include d0.mk\nother:\n', ...Object.fromEntries(big) },
    ],
    ['just ship', 'justfile', { '/w/justfile': "import 'x.just'\nother:\n  true\n" }],
    ['just m ship', 'justfile', { '/w/justfile': 'mod m\n' }],
    ['npm test', 'package.json', { '/w/package.json': '{broken' }],
    ['npm run -w pkg* ship', 'package.json', { '/w/package.json': '{"workspaces":["a"]}' }],
  ]
  for (const [command, name, files] of rows) {
    const script = await runWith(command, memory(files))
    expect([command, unreadScripts(script)]).toEqual([command, [`/w/${name}`]])
  }
  for (const [command, files] of [
    ['make ship', {}],
    ['make ship', { '/w/Makefile': '-include .env\nship:\n' }],
    ['just FOO=1 ship', { '/w/justfile': 'ship:\n' }],
    ['npm test', { '/w/package.json': '{}' }],
    ['npm run ship --if-present', { '/w/package.json': '{}' }],
    ['yarn eslint', { '/w/package.json': '{}' }],
    // The whole file was read: the runner fails on the name, and nothing runs.
    ['make nosuch', { '/w/Makefile': 'ship:\n' }],
    ['npm run nosuch', { '/w/package.json': '{"scripts":{}}' }],
    ['npm run -w nosuch ship', { '/w/package.json': '{"workspaces":["a"]}' }],
    ['just deploy prod', { '/w/justfile': 'deploy env:\n  true\n' }],
    ['just deploy prod', { '/w/justfile': "import 'x.just'\ndeploy env='a:b':\n  true\n" }],
    ['just ship', { '/w/justfile': "import 'x.just'\nship:\n  true\n" }],
    ['make ship', { '/w/Makefile': 'include $(X)\nship: dep main.c\ndep:\n', '/w/main.c': '' }],
    ['make ship', { '/w/Makefile': '-include $(X)\nship:\n\ttrue\n' }],
    ['make', { '/w/Makefile': 'include mk/[ab].mk\nship:\n' }],
  ] as [string, Record<string, string>][]) {
    const script = await runWith(command, memory(files))
    expect([command, unreadScripts(script)]).toEqual([command, []])
  }
})

test('a glob include and a just alias are followed', async () => {
  const make = await runWith(
    'make ship',
    memory({
      '/w/Makefile': 'include mk/*.mk\n',
      '/w/mk/a.mk': 'ship:\n\techo a\n',
      '/w/mk/b.txt': 'ship::\n\techo b\n',
    }),
  )
  expect(unreadScripts(make)).toEqual([])
  expect(make.files?.get('/w/Makefile#ship')).toBe('echo a')

  const just = await runWith(
    'just p',
    memory({ '/w/justfile': 'alias p := push\npush:\n  git push\n' }),
  )
  expect(unreadScripts(just)).toEqual([])
  expect(just.files?.get('/w/justfile#p')).toBe('git push')
})

test('a run-time word keeps the known targets; an unknown target is unread', async () => {
  const files = {
    '/w/Makefile': 'ship:\n\tgit push\n',
    '/w/justfile': 'ship x:\n  git push\n',
    '/w/package.json': '{"scripts":{"ship":"git push"}}',
  }
  for (const [command, key] of [
    ['make ship TAG=$TAG', '/w/Makefile#ship#TAG'],
    ['just ship $X', '/w/justfile#ship'],
    ['npm run ship -- $X', '/w/package.json#ship'],
  ] as const) {
    const script = await runWith(command, memory(files))
    expect([command, unreadScripts(script)]).toEqual([command, []])
    expect(script.files?.get(key)).toBe('git push')
  }
  for (const [command, name] of [
    ['make $T', 'Makefile'],
    ['make -C $D ship', 'Makefile'],
    ['just $T', 'justfile'],
    ['npm run $T', 'package.json'],
    ['bun run "$T"', 'package.json'],
  ] as const) {
    const script = await runWith(command, memory(files))
    expect([command, unreadScripts(script)]).toEqual([command, [`/w/${name}`]])
  }
  // Without `run` an unknown word is a file or a binary; with it, a path is one.
  for (const command of [
    'bun $X/file.ts',
    'bun $X',
    'pnpm $X',
    'yarn $X',
    'bun run $X/file.ts',
    'npm run "$X.sh"',
  ]) {
    const script = await runWith(command, memory(files))
    expect([command, unreadScripts(script)]).toEqual([command, []])
  }
})

test('a conditional inside a recipe keeps every branch', async () => {
  const makefile = 'ship:\n\techo 1\nifdef X\n\techo 2\nelse\n\techo 3\nendif\n\techo 4\n'
  const script = await runWith('make ship', memory({ '/w/Makefile': makefile }))
  expect(script.files?.get('/w/Makefile#ship')).toBe('echo 1\necho 2\necho 3\necho 4')
})

test('order-only prerequisites run, and stay out of $^', async () => {
  const makefile = 'ship: a | b\n\techo $^\na:\n\techo a\nb:\n\techo b\n'
  const script = await runWith('make ship', memory({ '/w/Makefile': makefile }))
  expect(script.files?.get('/w/Makefile#ship')).toBe('echo a\necho b\necho a')
})

test('a chain of prerequisites past the depth limit is unread', async () => {
  const chain = Array.from({ length: 10 }, (_, i) => `t${i}: t${i + 1}\n`).join('')
  for (const command of ['make t0', 'make']) {
    const script = await runWith(command, memory({ '/w/Makefile': `${chain}t10:\n\tgit push\n` }))
    expect([command, unreadScripts(script)]).toEqual([command, ['/w/Makefile']])
  }
})

test('.DEFAULT_GOAL names the target a bare make runs', async () => {
  const makefile = 'a:\n\techo a\n.DEFAULT_GOAL := ship\nship:\n\tgit push\n'
  const script = await runWith('make', memory({ '/w/Makefile': makefile }))
  expect(script.files?.get('/w/Makefile#')).toBe('git push')
  const computed = await runWith('make', memory({ '/w/Makefile': '.DEFAULT_GOAL = $(G)\na:\n' }))
  expect(unreadScripts(computed)).toEqual(['/w/Makefile'])
})

test('just runs the dependencies after && and the backticks of an assignment', async () => {
  const justfile = 'v := `echo v`\nship: a && b\n  echo ship\na:\n  echo a\nb:\n  echo b\n'
  const script = await runWith('just ship', memory({ '/w/justfile': justfile }))
  expect(script.files?.get('/w/justfile#ship')).toBe('echo v\necho a\necho b\necho ship')
})

test('several -f files are read as one makefile', async () => {
  const script = await runWith(
    'make -f a.mk -f b.mk ship',
    memory({ '/w/a.mk': 'ship: dep\n\techo ship\n', '/w/b.mk': 'dep:\n\tgit push\n' }),
  )
  expect(unreadScripts(script)).toEqual([])
  expect([...(script.files?.values() ?? [])].filter(Boolean)).toEqual(['git push\necho ship'])
})

test('a sourced path comes only from a value the script surely holds', async () => {
  const spelled = async (head: string, files: Record<string, string> = {}) => {
    const text = `${head}\nsource "$R/x.sh"\n`
    const script = await runWith(
      'bash s/a.sh',
      memory({ ...files, '/w/s/a.sh': text, '/w/lib/x.sh': '', '/w/x.sh': '' }),
    )
    return script.files?.get('/w/s/a.sh') === text ? '' : script.files?.get('/w/s/a.sh')
  }
  expect(await spelled('R=/w/lib # comment')).toContain("source '/w/lib/x.sh'")
  for (const head of [
    'R=/w/lib; R=/w/other',
    'R=/w/lib\nR=/w/lib',
    'R=/w/lib\nread -r R',
    'R=/w/lib true',
  ]) {
    expect([head, await spelled(head)]).toEqual([head, ''])
  }
  const own = `f() {\n  local R\n  R=$(mktemp -d)\n  cd "$R/y"\n}\nR=/w/lib`
  const text = await spelled(own)
  expect(text).toContain("source '/w/lib/x.sh'")
  expect(text).toContain('cd "$R/y"')
  const git = { '/w/.git': '', '/w/s/.git': '' }
  expect(await spelled('R=$(git rev-parse --show-toplevel)', git)).toContain("source '/w/x.sh'")
})

test('a -f naming a default makefile is keyed apart from the default', async () => {
  const script = await runWith(
    'make ship; make -f Makefile ship',
    memory({
      '/w/GNUmakefile': 'ship:\n\techo gnu\n',
      '/w/Makefile': 'ship:\n\tgit push\n',
    }),
  )
  expect(script.files?.get('/w/Makefile#ship')).toBe('echo gnu')
  expect(script.files?.get('/w/Makefile#ship#-f')).toBe('git push')
})

test('a script is binary only when a NUL comes before its first newline', async () => {
  const script = await runWith('./ship', memory({ '/w/ship': '# bell \u0007 \u0000\ngit push\n' }))
  expect(script.files?.get('/w/ship')).toBe('')
  const text = await runWith('./ship', memory({ '/w/ship': '# bell \u0007\n\u0000\ngit push\n' }))
  expect(text.files?.get('/w/ship')).toContain('git push')
})

test('a package.json with a BOM is read, at the root and in a workspace', async () => {
  const bom = (json: string) => `\ufeff${json}`
  const files = {
    '/w/package.json': bom('{"workspaces":["a"],"scripts":{"ship":"git push"}}'),
    '/w/a/package.json': bom('{"name":"a","scripts":{"ship":"git push"}}'),
  }
  for (const command of ['npm run ship', 'npm run -w a ship']) {
    const script = await runWith(command, memory(files))
    expect([command, unreadScripts(script)]).toEqual([command, []])
    expect([...(script.files?.values() ?? [])]).toEqual(['git push'])
  }
})

test('a script built from other files past the cap is not built', async () => {
  const script = await scriptOfFiles(
    'cat a b > x.sh; bash x.sh',
    asyncParse,
    memory({ '/w/a': 'echo aaaa\n', '/w/b': 'echo bbbb\n' }),
    undefined,
    { cwd: CWD, walk: { ...WALK, fileCap: 15 } as never },
  )
  if (!script) {
    throw new Error('refused')
  }
  expect([...unreadScripts(script), ...unwrittenScripts(script)]).toEqual(['/w/x.sh'])
})

test('an operand the runner finds somewhere else is unread when the path is missing', async () => {
  const base = memory({ '/w/ship.js': '', '/w/dir/__main__.py': '' })
  const reader: FileReader = {
    ...base,
    exists: async (p) => p === '/w/dir' || base.exists(p),
    stat: async (p) => (p === '/w/dir' ? { kind: 'dir', size: 0 } : base.stat(p)),
  }
  for (const [command, path] of [
    ['node ship', '/w/ship'],
    ['node dir', '/w/dir'],
    ['python3 dir', '/w/dir'],
    ['bash tool', '/w/tool'],
  ] as const) {
    const script = await runWith(command, reader)
    expect([command, unreadScripts(script)]).toEqual([command, [path]])
  }
  // A shell that sources a missing file reads nothing.
  for (const command of [
    'bash tool.sh',
    'watchexec -w dir -- ls',
    'bash ./tool.sh; node gone',
    'source env.sh',
    '[ -f .env ] && . .env',
  ]) {
    expect([command, unreadScripts(await runWith(command, reader))]).toEqual([command, []])
  }
})

test('a linked script is read at its target', async () => {
  const script = await runWith('ln -sf /w/a.sh l.sh; bash l.sh', memory({ '/w/a.sh': 'git push' }))
  expect(unreadScripts(script)).toEqual([])
  expect(script.files?.get('/w/a.sh')).toBe('git push')
})

test('a script that may have been written in a directory only the run knows is unread', async () => {
  const unread = async (command: string) => unreadScripts(await runWith(command, memory({})))
  expect(await unread('cd $X/t && [ -f s.sh ] || echo ok > s.sh; ./s.sh')).toEqual(['/w/s.sh'])
  expect(await unread('cd $X; if a; then echo ok > s.sh; fi; bash s.sh')).toEqual(['/w/s.sh'])
  expect(await unread('cd $X && echo ok > s.sh; ./s.sh')).toEqual([])
})

test('a FIFO, socket or device is reported unread and never read', async () => {
  for (const command of ['bash pipe', './pipe', 'make -f pipe', 'python3 pipe']) {
    let reads = 0
    const reader: FileReader = {
      ...memory({ '/w/pipe': '' }),
      stat: async () => ({ kind: 'other', size: 0 }),
      read: async () => {
        reads += 1
        return ''
      },
      readHead: async () => {
        reads += 1
        return new Uint8Array()
      },
    }
    expect([command, unreadScripts(await runWith(command, reader))]).toEqual([command, ['/w/pipe']])
    expect(reads).toBe(0)
  }
})
