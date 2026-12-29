import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import {
  type FileReader,
  readScriptFiles,
  scriptOfFiles,
  unreadScripts,
  unwrittenScripts,
} from '../src/readFiles.ts'
import { isShShebang } from '../src/scriptFile.ts'
import { commandsOf, scriptOfAsync, walksRun } from '../src/shell.ts'
import { CALLS_CUT, type Script } from '../src/shellNodes.ts'
import { writeTexts } from '../src/writes.ts'
import { parse } from './parse.ts'

const CWD = '/w'
const WALK = { cwd: CWD, home: '/h' }
const asyncParse = async (text: string) => parse(text)

test('sh shebangs include rbash but exclude fish', () => {
  expect(isShShebang('#!/bin/rbash')).toBe(true)
  expect(isShShebang('#!/usr/bin/env rbash')).toBe(true)
  expect(isShShebang('#!/usr/bin/fish')).toBe(false)
})

// A real FileReader over a map of path to bytes; a path with no entry is missing.
const memory = (files: Record<string, string | Uint8Array>): FileReader => {
  const bytes = (p: string) => {
    const f = files[p]
    if (f === undefined) {
      throw new Error('ENOENT')
    }
    return typeof f === 'string' ? new TextEncoder().encode(f) : f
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
const run = async (command: string, files: Record<string, string | Uint8Array>) => {
  const script = await scriptOfFiles(command, asyncParse, memory(files), undefined, {
    cwd: CWD,
    walk: WALK,
  })
  if (!script) {
    throw new Error('refused')
  }
  return script
}
const pushes = (s: Script) => commandsOf(s, WALK).some(isPush)
// The command parsed alone, then read with the given limits.
const readWith = async (
  command: string,
  files: Record<string, string | Uint8Array>,
  limits: { passes?: number; fileCap?: number },
) => {
  const script = await scriptOfAsync(command, asyncParse)
  if (!script) {
    throw new Error('refused')
  }
  await readScriptFiles(script, asyncParse, memory(files), { ...WALK, ...limits })
  return script
}

test('scriptOfFiles finds a push in the files and recipes a command runs', async () => {
  const rows: [string, string, Record<string, string>][] = [
    ['bash script.sh', 'bash', { '/w/script.sh': 'git push' }],
    ['./script.sh', 'exec', { '/w/script.sh': '#!/bin/sh\ngit push' }],
    ['source script.sh', 'source', { '/w/script.sh': 'git push' }],
    ['make push', 'make', { '/w/Makefile': 'push:\n\tgit push\n' }],
    [
      'npm run deploy',
      'npm',
      { '/w/package.json': JSON.stringify({ scripts: { deploy: 'git push' } }) },
    ],
    [
      'npm run -w a build',
      'workspaces *',
      {
        '/w/package.json': JSON.stringify({ workspaces: ['*'] }),
        '/w/a/package.json': JSON.stringify({ name: 'a', scripts: { build: 'git push' } }),
      },
    ],
    [
      'npm run -w a build',
      'workspaces ./*',
      {
        '/w/package.json': JSON.stringify({ workspaces: ['./*'] }),
        '/w/a/package.json': JSON.stringify({ name: 'a', scripts: { build: 'git push' } }),
      },
    ],
    ['bash a.sh', 'two passes', { '/w/a.sh': 'source /w/b.sh', '/w/b.sh': 'git push' }],
    ["printf 'git push' > s.sh; bash s.sh", 'written first', {}],
  ]
  for (const [command, label, files] of rows) {
    expect([label, pushes(await run(command, files))]).toEqual([label, true])
  }
})

test('a missing script is unwritten when another call may write it, else empty', async () => {
  expect(unwrittenScripts(await run('bash s.sh; touch s.sh', {}))).toEqual(['/w/s.sh'])
  const lone = await run('bash s.sh', {})
  expect([unwrittenScripts(lone), pushes(lone)]).toEqual([[], false])
})

test('an existing script whose stat fails is unread', async () => {
  const reader: FileReader = {
    ...memory({ '/w/s.sh': 'git push' }),
    stat: async () => {
      throw new Error('EACCES')
    },
  }
  const script = await scriptOfAsync('bash s.sh', asyncParse)
  if (!script) {
    throw new Error('refused')
  }
  await readScriptFiles(script, asyncParse, reader, WALK)
  expect([unreadScripts(script), pushes(script)]).toEqual([['/w/s.sh'], false])
})

test('a chain longer than the passes is reported unread', async () => {
  const files = { '/w/a.sh': 'source /w/b.sh', '/w/b.sh': 'source /w/c.sh', '/w/c.sh': 'git push' }
  const script = await readWith('bash a.sh', files, { passes: 1 })
  expect(unreadScripts(script).length).toBeGreaterThan(0)
})

test('a successful re-read of the same Script clears unread and unwritten', async () => {
  const script = await scriptOfAsync('bash s.sh', asyncParse)
  if (!script) {
    throw new Error('refused')
  }
  const files = memory({ '/w/s.sh': `git push\n${'#'.repeat(200)}` })
  await readScriptFiles(script, asyncParse, files, { ...WALK, fileCap: 50 })
  expect(unreadScripts(script)).toEqual(['/w/s.sh'])
  await readScriptFiles(script, asyncParse, files, { ...WALK, fileCap: 5000 })
  expect([unreadScripts(script), unwrittenScripts(script), pushes(script)]).toEqual([[], [], true])
})

test('an unbuildable hidden script does not skip the other files', async () => {
  const files = { '/w/other.sh': 'git push' }
  for (const command of ['bash /dev/fd/3; bash other.sh', 'bash other.sh; bash /dev/fd/3']) {
    const script = await readWith(command, files, {})
    expect([command, pushes(script), unreadScripts(script)]).toEqual([command, true, ['/dev/fd/3']])
  }
  // A script copied from stdin is unread: neither its stale copy on disk nor the device is read.
  const copied = await readWith(
    "cp /dev/stdin /w/s.sh <<< 'git push'; bash /w/s.sh",
    { '/w/s.sh': 'echo hi' },
    {},
  )
  expect([unreadScripts(copied), [...(copied.files?.keys() ?? [])]]).toEqual([['/w/s.sh'], []])
})

test('a caller inline-code check rejects a built Python file', async () => {
  const command = "python3 - <<'EOF'\nopen('/w/s.sh', 'w').write('git push')\nEOF\nbash /w/s.sh"
  const build = async (inlineRefuses?: (code: string) => boolean) => {
    const script = await scriptOfAsync(command, asyncParse)
    if (!script) {
      throw new Error('refused')
    }
    await readScriptFiles(script, asyncParse, memory({}), { ...WALK, inlineRefuses })
    return pushes(script)
  }
  expect([await build(), await build((code) => code.includes('git push'))]).toEqual([true, false])
})

test('a script built by an edit that may take a comment mark away is unread', async () => {
  const files = {
    '/w/a.sh': '#git push\necho hi # b\n',
    '/w/a.js': "//require('child_process').execSync('git push')\n",
    '/w/d.txt': 'a\nb\n',
    '/w/b.sh': 'git push\n',
    '/w/c.sh': 'echo ok\n',
  }
  const read = async (command: string) => {
    const script = await readWith(command, files, {})
    const left = [...unreadScripts(script), ...unwrittenScripts(script)]
    return left.length > 0 ? 'unread' : pushes(script)
  }
  const sed = (script: string) => `sed ${script} a.sh > n.sh; bash n.sh`
  const pyRun = (code: string, after: string) => `python3 - <<'E'\n${code}\nE\n${after}`
  const py = (edit: string, before = '') =>
    pyRun(`${before}s=open('a.sh').read()\ns=${edit}\nopen('n.sh','w').write(s)`, 'bash n.sh')
  const written = (literal: string) =>
    pyRun(`open('/w/n.sh','w').write(${literal})`, 'bash /w/n.sh')
  const unread = [
    sed("'s/^#//'"),
    sed("-e 's|^.||'"),
    sed("'s/^\\(#\\)//'"),
    sed("'1s/.//'"),
    sed("-E 's/^\\W//'"),
    sed("'s/\\x23//'"),
    sed("'s/^ *.//'"),
    ...["'s/^\\/\\///'", "'s/\\/\\///'", "-E 's/^\\/{2}//'", "'s|//||'"].map(
      (s) => `sed ${s} a.js > n.js; node n.js`,
    ),
    'tail -c +2 a.sh > n.sh; bash n.sh',
    `python3 -c "s=open('a.sh').read(); print(s[1:])" > n.sh; bash n.sh`,
    pyRun("s=open('a.sh').read()\nprint(s[1:], file=open('/w/n.sh','w'))", 'bash /w/n.sh'),
    `git checkout HEAD -- g.sh && ${pyRun(
      "open('g.sh','a').write('')\ns=open('g.sh').read()\nopen('/w/n.sh','w').write(s)",
      'bash /w/n.sh',
    )}`,
    pyRun(`open('/w/n.sh','w').write(f"echo '{open('b.sh').read()}'")`, 'bash /w/n.sh'),
    "sed -i.sh 's/git/x/' a.sh; bash a.sh.sh",
    "sed --in-place='b/*' 's/git/x/' a.sh; bash b/a.sh",
    ...[
      "s.replace('#','')",
      "s.replace(r'#git','git')",
      "s.replace('#git',f'git')",
      "s.lstrip('# ')",
      "s.split('#')[1]",
      's[1:]',
      's[0x1:]',
      's[ +1:]',
      "s.replace('\\043','')",
      "s.replace('\\N{NUMBER SIGN}','')",
      "s.replace('\\U00000023git','git')",
      "s.replace('#git'  ' ','git ')",
      "s.replace('#',\\\n'')",
      `f"{d['#']}"+s.replace('#','')`,
    ].map((e) => py(e)),
    py('s.replace(old,g)', "g='git'\nold='#git'\n"),
    ...[
      "re.sub(r'^#','',s,flags=re.M)",
      "re.sub(r'(?m)^# *','',s)",
      "re.sub(r'^(\\s*)#\\s*',r'\\1',s,flags=re.M)",
      "re.compile(r'^#',re.M).sub('',s)",
    ].map((e) => py(e, 'import re\n')),
    pyRun(
      "from pathlib import Path\nPath('n.sh').write_text(Path('a.sh').read_text().replace('#git','git'))",
      'bash n.sh',
    ),
    pyRun(
      "from pathlib import Path\np=Path('a.sh')\np.write_text(p.read_text().replace('#git','git'))",
      'bash a.sh',
    ),
  ]
  const pushed = [
    sed("'s/hi/git push/'"),
    py("s.replace('hi','x\\ngit push')"),
    `python3 -c "open('n.sh','w').write('git push')"; bash n.sh`,
    written("'echo \\# ; git push'"),
    written('"""git pu\\\nsh"""'),
    written("rf'echo \\# ; git push'"),
    written("'git pu\\x73h'"),
    pyRun("s=open('b.sh' if 1 else 'c').read()\nopen('/w/n.sh','w').write(s)", 'bash /w/n.sh'),
    pyRun(
      `d={'#':1}; x=f"{d["#"]}"; s=open('b.sh').read()\nopen('/w/n.sh','w').write(s)`,
      'bash /w/n.sh',
    ),
  ]
  const harmless = [
    sed("'s/hi/there/; s/#.*//; 1d'"),
    sed("'s/^[[:space:]]*//'"),
    sed("'s/^\\([[:space:]]*\\)echo/\\1printf/'"),
    sed("-E 's/^(PORT)=.*/\\1=2/'"),
    sed("'s|http://localhost:3000|$URL|'"),
    sed("'s/# .*//; s/ # TODO.*//'"),
    sed("'s/^\\([^=]*\\)=.*/\\1=x/'"),
    pyRun(
      "p='c.sh'\ns=open(p).read()\nb='c.sh.bak'\nopen(b,'w').write(s)\nprint(s[-200:], 'v1.2'[1:])\nopen(p,'w').write(s.replace('ok','fine'))",
      'bash c.sh',
    ),
    'tail -n +2 a.sh > n.sh; bash n.sh',
    'head -c 500 a.sh > n.sh; bash n.sh',
    py("s.replace('hi # b','ho # c')"),
    py("s[0:s.index('hi')]+'ho' # it's cut here"),
    py("s.replace('hi','argv[1:]')"),
    py("s.replace('http://a','b')"),
    pyRun(
      "L=open('d.txt').readlines()\nopen('n.py','w').writelines(L[1:])\nx=open('d.txt').read().split()[1:]",
      'python3 n.py',
    ),
    pyRun(
      "for g in ['x']:\n  open(g).read()\nopen('/w/n.sh','w').write('echo ok')",
      'bash /w/n.sh',
    ),
    // An edit nothing here can follow leaves the run as the disk has it.
    py('s.upper()\nimport re'),
  ]
  const got = await Promise.all(
    [
      ...unread.map((c) => [c, 'unread'] as const),
      ...pushed.map((c) => [c, true] as const),
      ...harmless.map((c) => [c, false] as const),
    ].map(async ([c, want]) => ({ c, want, is: await read(c) })),
  )
  expect(got.filter((g) => g.is !== g.want)).toEqual([])
})

test('a non-ELF file at the cap is read, over the cap is unread', async () => {
  const prefix = 'git push\n'
  const N = prefix.length + 8
  const s = prefix + '#'.repeat(N - prefix.length)
  const files = { '/w/s.sh': s }
  const atCap = await readWith('bash s.sh', files, { fileCap: N })
  expect([pushes(atCap), unreadScripts(atCap)]).toEqual([true, []])
  const over = await readWith('bash s.sh', files, { fileCap: N - 1 })
  expect(unreadScripts(over)).toEqual(['/w/s.sh'])
})

test('an ELF file over the cap reads as empty', async () => {
  const elf = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 1, 2, 3])
  const script = await readWith('bash tool', { '/w/tool': elf }, { fileCap: 4 })
  expect([pushes(script), unreadScripts(script)]).toEqual([false, []])
})

test('an over-cap recipe file is unread', async () => {
  const script = await readWith(
    'make deploy',
    { '/w/Makefile': `deploy:\n\tgit push\n${'#'.repeat(200)}` },
    { fileCap: 50 },
  )
  expect([pushes(script), unreadScripts(script)]).toEqual([false, ['/w/Makefile']])
})

test('a missing script under a patch root is unwritten', async () => {
  const files = { '/w/p.diff': '+++ b/new.sh\n+git push\n' }
  const sub = await readWith('git apply --directory=sub p.diff && ./sub/new.sh', files, {})
  const cwd = await readWith('git apply p.diff && ./new.sh', files, {})
  const outside = await readWith('git apply --directory=sub p.diff && ./other.sh', files, {})
  expect(unwrittenScripts(sub)).toEqual(['/w/sub/new.sh'])
  expect(unwrittenScripts(cwd)).toEqual(['/w/new.sh'])
  expect([unwrittenScripts(outside), outside.files?.get('/w/other.sh')]).toEqual([[], ''])
})

// A function's definition walk runs before any call, so the script's own argv must not be its `$1` and `$2`.
test('a function defined in a script run with flags builds no path from them', async () => {
  const lib =
    'pinned() {\n  name=$1 version=$2\n  cache="${XDG_CACHE_HOME:-${HOME}/.cache}/${name}/${version}"\n' +
    '  mkdir -p "$cache"\n  mv -f "$cache/a" "$cache/b"\n}\n'
  const files = {
    '/w/pinned.sh': lib,
    '/w/run.sh': '. /w/pinned.sh\npinned tool 1.0\nmkdir "$(cmd)"/x\n',
  }
  const script = await readWith('bash /w/run.sh -x -S style a.sh', files, {})
  const written = commandsOf(script, WALK).flatMap((c) => writeTexts(c))
  expect(written.filter((t) => /-[xS]\b/u.test(t))).toEqual([])
  expect(written.some((t) => t.endsWith('/x') && t.includes('\u0000'))).toBe(true)
})

// Each file sources the next, so every round discovers one more file. The walk count is pinned, never the time.
test('a chain of sourced scripts is found a round at a time', async () => {
  const chain = {
    '/w/a.sh': 'source ./b.sh\n',
    '/w/b.sh': 'source ./c.sh\n',
    '/w/c.sh': 'source ./d.sh\n',
    '/w/d.sh': 'git push\n',
  }
  const before = walksRun()
  const script = await readWith('source ./a.sh', chain, {})
  const walks = walksRun() - before
  expect(pushes(script)).toBe(true)
  expect([...(script.files?.keys() ?? [])]).toEqual(['/w/a.sh', '/w/b.sh', '/w/c.sh', '/w/d.sh'])
  expect(walks).toBe(6)
})

test('a script file run inside a substitution costs no walk of its own', async () => {
  const before = walksRun()
  const script = await readWith('echo "$(bash ./a.sh)"', { '/w/a.sh': 'git push\n' }, {})
  const walks = walksRun() - before
  expect(pushes(script)).toBe(true)
  expect(walks).toBe(3)
})

test('no walk follows one cut at the call cap', async () => {
  // 100,006 calls from nested functions (a replay each), and a chain of files the cut walk would still find.
  const cut = [
    'source ./next.sh\n',
    "bash -c 'echo z'\n",
    'f() { echo a; echo b; echo c; echo d; echo e; echo f; echo g; echo h; echo i; echo j; }\n',
    `g() { ${'f; '.repeat(10)}}\n`,
    `h() { ${'g; '.repeat(10)}}\n`,
    `i() { ${'h; '.repeat(10)}}\n`,
    `j() { ${'i; '.repeat(10)}}\n`,
    'j; j\n',
  ].join('')
  const files = { '/w/cut.sh': cut, '/w/next.sh': 'source ./last.sh\n', '/w/last.sh': 'git push\n' }
  const before = walksRun()
  const script = await readWith('source ./cut.sh', files, {})
  const walks = walksRun() - before
  expect(script.nested.has(CALLS_CUT)).toBe(true)
  expect([script.files?.has('/w/next.sh'), script.files?.has('/w/last.sh')]).toEqual([false, false])
  expect(walks).toBe(3)
  // The completion parsed the cut walk's texts after it; the walk is final, so a later read is the memo's.
  const again = walksRun()
  commandsOf(script, WALK)
  expect(walksRun() - again).toBe(0)
})

test('a script missing from a directory an earlier call fills is unwritten', async () => {
  for (const [command, path] of [
    ['cp -r src /t/ && bash /t/src/s.sh', '/t/src/s.sh'],
    ['cp $X /t && bash /t/s.sh', '/t/s.sh'],
    ['mv $X /t && bash /t/s.sh', '/t/s.sh'],
    ['install -t /t $X && bash /t/s.sh', '/t/s.sh'],
    ['rsync -a src/ /t/ && bash /t/s.sh', '/t/s.sh'],
    ['tar xf a.tar && bash s.sh', '/w/s.sh'],
    ['tar xf a.tar -C /t && bash /t/s.sh', '/t/s.sh'],
    ['unzip a.zip -d /t && bash /t/s.sh', '/t/s.sh'],
    ['git clone --depth 1 u /t/r && bash /t/r/s.sh', '/t/r/s.sh'],
    ['git clone h:o/r.git && cd r && ./s.sh', '/w/r/s.sh'],
    ['gh repo clone o/r && bash r/s.sh', '/w/r/s.sh'],
  ] as const) {
    expect([command, unwrittenScripts(await run(command, {}))]).toEqual([command, [path]])
  }
  for (const command of [
    'tar tf a.tar && bash s.sh',
    'rsync -n a/ /w/ && bash s.sh',
    'ls; bash s.sh',
  ]) {
    expect([command, unwrittenScripts(await run(command, {}))]).toEqual([command, []])
  }
  expect(pushes(await run('cp s.sh /t/ && bash /t/s.sh', { '/w/s.sh': 'git push' }))).toBe(true)
})

test('a script in a worktree the command adds is read from the checkout git runs in', async () => {
  const files = {
    '/w/s.sh': 'git push',
    '/w/package.json': JSON.stringify({ scripts: { ship: 'git push' } }),
  }
  for (const command of [
    'git worktree add -q -b x wt main && wt/s.sh',
    'git worktree add /t/x && cd /t/x && (bun install; ./s.sh)',
    'cd /; git -C /w worktree add /t/x && bash /t/x/s.sh',
    'git worktree add wt && cd wt && npm run ship',
  ]) {
    const script = await run(command, files)
    expect([command, pushes(script), unwrittenScripts(script)]).toEqual([command, true, []])
  }
  expect(pushes(await run('git worktree list && wt/s.sh', files))).toBe(false)
})

test('a script not in the current directory is read from the first copy on PATH', async () => {
  const gettext = '#!/bin/sh\n# gettext helpers\neval_gettext () {\n  gettext "$1"\n}\n'
  const elf = '\x7fELF\u0002\u0001 git push'
  for (const [command, files, pushed] of [
    ['true; bash gettext.sh', { '/usr/bin/gettext.sh': 'git push' }, true],
    ['bash deploy', { '/usr/bin/deploy': 'git push' }, true],
    ['true; bash gettext.sh && ls', { '/usr/bin/gettext.sh': gettext }, false],
    ['bash gettext.sh', { '/w/gettext.sh': 'ls', '/usr/bin/gettext.sh': 'git push' }, false],
    ['true; sh other.sh', {}, false],
    ['true; bash other', {}, false],
    ['bash tool', { '/usr/bin/tool': elf }, false],
    ['true; . gettext.sh', { '/usr/bin/gettext.sh': 'git push' }, false],
  ] as const) {
    const script = await run(command, files)
    expect([command, pushes(script), unreadScripts(script)]).toEqual([command, pushed, []])
  }
  const over = await readWith('bash x.sh', { '/usr/bin/x.sh': 'git push' }, { fileCap: 4 })
  expect(unreadScripts(over)).toEqual(['/w/x.sh'])
})

test('a new worktree script is read from the commit it checks out, where the reader can', async () => {
  const commits: Record<string, string> = { 'evil:s.sh': 'git push', 'HEAD:s.sh': 'ls' }
  const reader: FileReader = {
    ...memory({ '/w/s.sh': 'ls' }),
    show: async (repo, rev, path) => (repo === '/w' ? commits[`${rev}:${path}`] : undefined),
  }
  for (const [command, pushed] of [
    ['git worktree add wt evil && bash wt/s.sh', true],
    ['git worktree add /t/evil && bash /t/evil/s.sh', true],
    ['git worktree add -b x wt && bash wt/s.sh', false],
    ['git worktree add wt gone && bash wt/s.sh', false],
  ] as const) {
    const script = await scriptOfFiles(command, asyncParse, reader, undefined, {
      cwd: CWD,
      walk: WALK,
    })
    expect([command, script && pushes(script)]).toEqual([command, pushed])
  }
})

test('a committed script the reader cannot show is unread, not the checked-out copy', async () => {
  const reader: FileReader = {
    ...memory({ '/w/s.sh': 'ls' }),
    show: async (_repo, rev) => (rev === 'big' ? null : undefined),
  }
  for (const [command, unread] of [
    ['git worktree add wt big && bash wt/s.sh', ['/w/wt/s.sh']],
    ['git worktree add wt gone && bash wt/s.sh', []],
  ] as const) {
    const script = await scriptOfFiles(command, asyncParse, reader, undefined, {
      cwd: CWD,
      walk: WALK,
    })
    expect([command, script && unreadScripts(script)]).toEqual([command, [...unread]])
  }
})

test('a script is judged by its text when it ran, not by what a later call may have written', async () => {
  const anywhere = 'python3 -c "open(p, \'w\')"'
  const run1 = 'printf "exec %s ar\\n" "$Z" >/t/a; /t/a'
  for (const [command, unread] of [
    [`${run1}; ${anywhere}`, []],
    [`${run1}; ${anywhere}; ${run1}`, []],
    [`echo ls >/t/a; sh /t/a; ${anywhere}`, []],
    [`printf "#!/bin/sh\\nexec %s\\n" "$Z" >/t/a; /t/a; ${anywhere}`, []],
    [`f(){ ${run1}; }; f; ${anywhere}; f; ${anywhere}`, []],
    [`f(){ sh /t/a; }; echo ls >/t/a; ${anywhere}; f`, ['/t/a']],
    [`echo ls >/t/a; ${anywhere}; sh /t/a`, ['/t/a']],
    [`${run1}; ${anywhere}; /t/a`, ['/t/a']],
    ['echo ls >/t/a; sh /t/a; curl x >/t/a; sh /t/a', ['/t/a']],
  ] as const) {
    expect([command, unreadScripts(await run(command, {}))]).toEqual([command, [...unread]])
  }
})

// `links` maps a path to what it links to; a path under none is itself.
const linked = async (command: string, links: Record<string, string>, files = {}) => {
  const script = await scriptOfAsync(command, asyncParse)
  if (!script) {
    throw new Error('refused')
  }
  const realpath = async (path: string): Promise<string> => {
    const from = Object.keys(links).find((l) => path === l || path.startsWith(`${l}/`))
    if (path.includes('missing')) {
      throw new Error('ENOENT')
    }
    return from === undefined ? path : realpath(`${links[from]}${path.slice(from.length)}`)
  }
  await readScriptFiles(script, asyncParse, { ...memory(files), realpath }, WALK)
  return commandsOf(script, WALK)
    .filter((c) => c.name === 'echo')
    .map((c) => c.argv[1]?.value)
}
test('a path realpath is asked for is the one the reader resolves', async () => {
  const links = { '/w/l': '/r/a', '/r/a': '/z' }
  expect(await linked('echo "$(realpath l/x)"', links)).toEqual(['/z/x'])
  expect(await linked('echo "$(readlink -f -- /w/l)" b', links)).toEqual(['/z'])
  expect(await linked('cd l && echo "$(pwd -P)"', links)).toEqual(['/z'])
  expect(await linked('A=$(cd l && pwd -P); echo "$A"', links)).toEqual(['/z'])
  expect(await linked('A=$(realpath l); B=$(realpath "$A/../w/l/y"); echo "$B"', links)).toEqual([
    '/z/y',
  ])
  const files = { '/z/s.sh': 'echo "$(dirname "$(realpath "$0")")"', '/w/l/s.sh': '' }
  expect(await linked('bash "$(realpath l/s.sh)"', links, files)).toEqual(['/z'])
  expect(await linked('git status; echo "$(realpath l)"; rm -rf l', links)).toEqual(['/z'])
})
test('a path realpath cannot resolve costs no further walk', async () => {
  const walksOf = async (command: string) => {
    const before = walksRun()
    await linked(command, {}, { '/w/a.sh': 'true' })
    return walksRun() - before
  }
  const asked = await walksOf('. ./a.sh; echo "$(realpath missing)"')
  expect(asked).toBe(await walksOf('. ./a.sh; echo "$(realpath "$X")"'))
})
test.each([
  'echo "$(realpath missing)"',
  'echo "$(realpath -s l)"',
  'echo "$(realpath l m)"',
  'echo "$(realpath "$X")"',
  'echo "$(readlink l)"',
  'realpath(){ :; }; echo "$(realpath l)"',
  'ln -sfn /q l; echo "$(realpath l)"',
  'rm l; echo "$(realpath l)"',
  'git checkout x; echo "$(realpath l)"',
  'tar xf a.tar; echo "$(realpath l)"',
  'python3 -c "import os; os.symlink(a, b)"; echo "$(realpath l)"',
  'for i in 1 2; do echo "$(realpath l)"; mv a l; done',
  'cd "$X"; echo "$(realpath l)"',
])('realpath stays unknown: %s', async (command) => {
  expect(new Set(await linked(command, { '/w/l': '/z' }))).toEqual(new Set([undefined]))
})

test('a binary run by path is not refused as a script that does not parse', async () => {
  const disk: Record<string, string> = { '/usr/bin/tool': '\x7fELF\x00\x01' }
  const reader: FileReader = {
    exists: async (p) => p in disk,
    stat: async (p) => ({ kind: 'file', size: disk[p]?.length ?? 0 }),
    read: async (p) => disk[p] ?? '',
    readHead: async (p, n) => new TextEncoder().encode(disk[p]).slice(0, n),
    list: async () => [],
  }
  const found = await scriptOfAsync('/usr/bin/tool set a b', asyncParse, undefined, {})
  if (!found) {
    throw new Error('did not parse')
  }
  await readScriptFiles(found, asyncParse, reader, { cwd: '/R', home: '/h', vars: {} })
  expect([...found.nested].filter(([, file]) => file === undefined)).toEqual([])
})

test('a run after an in-place edit that names no file is of unknown text', async () => {
  const files = { '/w/a.sh': 'echo a\n', '/w/list': 'x\n' }
  for (const command of [
    "sed -i 's/a/b/' *.sh && bash a.sh",
    'while read f; do sed -i s/x/y/ "$f"; done < list; bash a.sh',
    "sed -i 's/a/b/' a.sh && bash a.*",
    "sed -i 's/a/b/' a.sh && echo a.sh | xargs bash",
  ]) {
    expect([command, unreadScripts(await run(command, files)).length]).toEqual([command, 1])
  }
  for (const command of [
    "sed -i 's/a/b/' *.md && bash a.sh",
    "rg -l a | xargs sed -i 's/a/b/' && bun gen.ts",
    "bash a.sh && sed -i 's/a/b/' *.sh",
    "sed -i 's/a/b/' *.sh && echo a.sh | xargs bash -n",
    'while read f; do sed -i s/x/y/ "docs/$f.md"; done < list; bash a.sh',
  ]) {
    expect([command, unreadScripts(await run(command, files))]).toEqual([command, []])
  }
})

test('a path through a directory link is read where the kernel opens it', async () => {
  // /w/l and /w/d are links to /w/r/sub and /w/r.
  const followed = (p: string) =>
    p.replace(/^\/w\/l(?=\/|$)/u, '/w/r/sub').replace(/^\/w\/d(?=\/|$)/u, '/w/r')
  const through = async (command: string, on: Record<string, string>) => {
    const disk = memory(on)
    const script = await scriptOfFiles(
      command,
      asyncParse,
      { ...disk, realpath: async (p) => followed(p) },
      undefined,
      { cwd: CWD, walk: WALK },
    )
    return script as Script
  }
  const push = 'git push\n'
  const files = { '/w/r/k.sh': push, '/w/k.sh': 'true\n', '/w/r/a.sh': push, '/w/a.sh': 'true\n' }
  expect(pushes(await through('cd l && bash ../k.sh', files))).toBe(true)
  expect(pushes(await through('bash l/../a.sh', files))).toBe(true)
  expect(pushes(await through('cd r && bash ../k.sh', files))).toBe(false)
  for (const command of [
    'cp k.sh d/a.sh && bash r/a.sh',
    'sed -i s/true/false/ d/a.sh && bash r/a.sh',
  ]) {
    expect(unreadScripts(await through(command, files))).toEqual(['/w/r/a.sh'])
  }
  expect(unreadScripts(await through('sed -i s/a/b/ d/k.sh && bash r/a.sh', files))).toEqual([])
})

test('the files ssh only reads in rsync -e are not scripts', async () => {
  const unread = async (command: string) => unreadScripts(await run(command, {}))
  for (const command of [
    'ls; rsync -a -e "ssh -i /k/id -o UserKnownHostsFile=/dev/null -p 22" a h:',
    'ls; rsync -a --rsh="ssh -i/k/id -oIdentityFile=/k/other" a h:',
    'ls; rsync -a -e "ssh -o GlobalKnownHostsFile=/dev/null" a h:',
  ]) {
    expect([command, await unread(command)]).toEqual([command, []])
  }
  const files = { '/k/cfg': '#!/bin/sh\ngit push', '/k/x.sh': 'git push', '/k/id': 'git push' }
  for (const command of [
    'ls; rsync -a -e "ssh -F /k/cfg" a h:',
    'ls; rsync -a -e "ssh -o ProxyCommand=/k/x.sh" a h:',
    `ls; rsync -a -e "ssh -o 'ProxyCommand=sh -i /k/x.sh'" a h:`,
    'ls; rsync -a -e "/k/x.sh -i /k/id" a h:',
    'ls; bash < /k/x.sh',
  ]) {
    const read = (await run(command, files)).files
    expect([command, read?.has('/k/cfg') || read?.has('/k/x.sh')]).toEqual([command, true])
  }
  expect((await run('ls; rsync -a -e "ssh -i /k/id" a h:', files)).files?.size ?? 0).toBe(0)
  expect(await unread('ls; . /dev/stdin')).toEqual(['/dev/stdin'])
})

test('a printed function name does not make its writes hold against another function runs', async () => {
  const defs = 'b(){ cp "$SRC" bin; }\nc(){ ./bin; }\n'
  const unread = async (rest: string) =>
    unreadScripts(await run('bash x.sh', { '/w/x.sh': `${defs}${rest}`, '/w/bin': '\x7fELF' }))
  expect(await unread('echo b c')).toEqual([])
  expect(await unread('b; c')).toEqual(['/w/bin'])
  expect(await unread('$(echo b); c')).toEqual(['/w/bin'])
})
