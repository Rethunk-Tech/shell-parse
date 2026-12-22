// What a script file holds after the calls before it, read as the body a later run of it takes.
import { expect, test } from 'bun:test'
import { commandsOf } from '../src/shell.ts'
import { sh } from './parse.ts'

// The body of each file after one walk and after a second walk of the same Script.
const walked = (command: string) => {
  const script = sh(command)
  // Another home each time, so the second is a walk and not a replay of the first.
  return ['/h', '/h2'].map((home) => {
    commandsOf(script, { cwd: '/s', home })
    return Object.fromEntries(
      [...(script.files ?? [])].concat([...(script.unknown ?? [])].map((p) => [p, '?'])),
    )
  })
}
const after = (command: string, path = '/s/f') => {
  const [first, second] = walked(command)
  expect([command, second]).toEqual([command, first as Record<string, string>])
  return first?.[path]
}

test('echo ends its text with a newline unless a leading flag holds n', () => {
  expect(after('echo a > f; echo b >> f')).toBe('a\nb\n')
  expect(after("echo -n 'git ' > f; echo push >> f")).toBe('git push\n')
  expect(after('echo -e -n x > f')).toBe('x')
  expect(after('echo a -n > f')).toBe('a -n\n')
})

test('a compound stage feeds every written-out echo, else an opaque shell', () => {
  const run = (command: string) => commandsOf(sh(command), { cwd: '/s', home: '/h' })
  const fed = run("(echo 'git push'; echo 'echo hi') | bash").map((c) => c.name)
  expect(fed).toEqual(['echo', 'echo', 'bash', 'git', 'echo'])
  for (const c of ["(curl u; echo 'echo hi') | bash", '{ echo a >x; echo b; } | bash']) {
    expect([c, run(c).find((x) => x.name === 'bash')?.opaqueStdin]).toEqual([c, true])
  }
})

test('a redirect on a compound is one opening: every call writes through it', () => {
  expect(after('{ echo a; echo b; } > f')).toBe('a\nb\n')
  expect(after('echo old > f; { echo a; echo a; } >> f')).toBe('old\na\na\n')
  expect(after('for w in a b; do echo $w; done > f')).toBe('a\nb\n')
  expect(after('echo old > f; { echo a > g; } > f')).toBe('')
  for (const c of [
    '{ curl -s u; echo ok; } > f',
    'echo old > f; { curl -s u; echo ok; } >> f',
    '{ echo a; false && echo b; } > f',
    'if x; then echo a; else echo b; fi > f',
    'for w in $x; do echo a; done > f',
    'g() { true || echo b; }; { echo a; g; } > f',
  ]) {
    expect([c, after(c)]).toEqual([c, '?'])
  }
})

test('the last redirect of a descriptor is the one that counts', () => {
  expect(after('echo x > a > f', '/s/a')).toBe('')
  expect(after('echo x > a > f')).toBe('x\n')
  expect(after('cat <<A <<B > f\nok\nA\necho two\nB')).toBe('echo two\n')
  expect(after('echo old > f; echo ok <> f')).toBe('old\n')
  expect(after('echo old > f; echo ok | tee -ai f')).toBe('old\nok\n')
  expect(after('echo old > f; echo ok | tee --app f')).toBe('old\nok\n')
  expect(after('echo a | tee g > f')).toBe('a\n')
  for (const c of [
    'echo old > f; echo ok 1<> f',
    'echo old > f; echo ok 2> f',
    'echo a | xargs echo git > f',
    'cat <<A > f < disk\nok\nA',
    '{ echo a >&2; } > f',
  ]) {
    expect([c, after(c)]).toEqual([c, '?'])
  }
})

test('cp, mv and ln record the file where it lands', () => {
  const src = 'echo hi > e.sh; '
  for (const c of [
    'cp e.sh d/',
    'cp e.sh d',
    'mv -t d e.sh',
    'cp --target-directory=d e.sh',
    'cp -rt d e.sh',
    'ln -s ../e.sh d/e.sh',
  ]) {
    expect([c, after(src + c, '/s/d/e.sh')]).toEqual([c, 'hi\n'])
  }
  expect(after(`${src}cp -S .bak e.sh f`)).toBe('hi\n')
  for (const c of [
    'echo a > f; echo b > g; cp -n g f',
    'echo a > f; echo b > g; mv -u g f',
    'echo a > f; echo b > g; ln g f',
    'cp disk f; echo ok > disk',
    'echo a > g; ln -s g f; echo b > g',
    'echo a > g; ln g f; echo b >> g',
  ]) {
    expect([c, after(c)]).toEqual([c, '?'])
  }
  expect(after('echo a > g; ln -s g f; echo b > f', '/s/g')).toBe('?')
})

test('escapes, precision and flags decode as bash does', () => {
  for (const [c, body] of [
    ["echo $'\\u0062ash' > f", 'bash\n'],
    ["echo -e 'a\\cb' > f", 'a'],
    ["printf '%b|%s' 'a\\cb' x > f", 'a'],
    ["printf '%.3s' abcdef > f", 'abc'],
    ['printf -- x > f', 'x'],
    ["printf '%.2d' 1 > f", '?'],
    ['echo a > f; rm f; echo ok >> f', 'ok\n'],
    ['echo a > f; false && rm f; echo ok >> f', '?'],
  ] as const) {
    expect([c, after(c)]).toEqual([c, body])
  }
})

test('an append survives a second walk of the write before it', () => {
  expect(after("printf 'echo a\\n' > f; printf 'git push\\n' >> f; bash f")).toBe(
    'echo a\ngit push\n',
  )
})

test('a writer the file ops do not model leaves the file unknown', () => {
  for (const c of [
    'echo ok > f; curl -so f https://example.com',
    'cat > f <<X\nok\nX\nsed -i s/ok/no/ f',
    'echo ok > f; dd if=g of=f',
    "echo ok > f; python3 -c 'print(1)'",
  ]) {
    expect([c, after(c)]).toEqual([c, '?'])
  }
  expect(after('echo ok > f; cat f; grep o f; chmod +x f; sed s/o/x/ f')).toBe('ok\n')
})
