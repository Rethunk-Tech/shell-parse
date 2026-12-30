import { expect, test } from 'bun:test'
import { buildFiles } from '../src/boundedFiles.ts'
import { DYN, type Script } from '../src/shellNodes.ts'
import {
  argWriteWords,
  namedWrittenBy,
  opaqueWriter,
  unknownWrite,
  writeTexts,
  writtenBy,
} from '../src/writes.ts'
import { calls } from './parse.ts'

test('argWriteWords lists the argument words a writer names', () => {
  const words = (cmd: string) => calls(cmd).flatMap((c) => argWriteWords(c).map((w) => w.text))
  expect([words('tee -a f'), words('cat f')]).toEqual([['-a', 'f'], []])
})

const texts = (cmd: string) => calls(cmd).flatMap((c) => writeTexts(c))

test('writeTexts names the files a call writes through its words', () => {
  const rows: [string, string[]][] = [
    ['echo hi > f', ['f']],
    ['echo hi 2>&1', []],
    ['cat f', []],
    ['dd if=x of=.git/HEAD', ['.git/HEAD']],
    ['sed -i s/a/b/ .git/HEAD', ['.git/HEAD']],
    ['sed -n -e p f', []],
    ["sed -n 'w out' f", ['out']],
    ['tee -a f', ['-a', 'f']],
    ['cp -t dir a b', ['dir']],
    ['cp a b d', ['d']],
    ['mv a b', ['a', 'b']],
    ['ln -s a b', ['a', 'b']],
    ['install -m 644 a /etc/x', ['/etc/x']],
    ['truncate -s 0 f', ['-s', '0', 'f']],
    ['sort -o out in', ['out']],
    ['git format-patch -o d', ['d/x']],
    ['curl -o out http://h/x', ['-o', 'out', 'out']],
    ['curl --output out http://h/x', ['--output', 'out', 'out']],
    ['curl -D h -c j -o out http://h/x', ['-D', 'h', '-c', 'j', '-o', 'out', 'out']],
    ['curl -O http://h/x', ['-O', 'http://h/x', 'x']],
    ['curl -o out example.com', ['-o', 'out', 'out']],
    ['curl -D h -o out example.com', ['-D', 'h', '-o', 'out', 'out']],
    ['curl -ofile http://h/x', ['-ofile', 'file']],
    ['curl --output=file http://h/x', ['--output=file', 'file']],
    ['curl -H a:b -o out http://h/x', ['-H', '-o', 'out', 'out']],
    ['curl http://h/x', []],
    ['curl -sm 30 -H "a: b" https://h/a', ['-sm', '-H']],
    ['curl --url https://h/a -d @f example.com', ['--url', '-d', 'example.com']],
    [
      'curl -w %{http_code} --config c https://h/a',
      ['-w', '%{http_code}', '--config', 'c', 'https://h/a'],
    ],
    ['curl -m $T http://h/x', ['-m', DYN, 'http://h/x']],
    ['curl -s localhost localhost:1/a LOCALHOST?q 127.0.0.1/a 10.0.0.1:80', ['-s']],
    ['curl --url [::1]:8/a -s [::1] h.test:1234/ box:80/a', ['--url', '-s']],
    [
      'curl localhost.txt out:1 10.0.0.1.log ./localhost/x example.com/a',
      ['localhost.txt', 'out:1', '10.0.0.1.log', './localhost/x', 'example.com/a'],
    ],
    ['chmod +x /x/run.sh', ['/x/run.sh']],
    ['chmod u+rwx,g-w a', ['a']],
    ['chmod =r a', ['a']],
    ['chmod -R 755 -- d', ['-R', '--', 'd']],
    ['chmod -x a', ['-x', 'a']],
    ['chmod --reference=/r a', ['--reference=/r', 'a']],
    ['chmod --reference /r a', ['--reference', 'a']],
    ['chown -R root:root /x', ['-R', '/x']],
    ['chown --from root me a', ['--from', 'a']],
    ['chgrp staff a b', ['a', 'b']],
    ['chown "$U" a', ['a']],
    ['chown $U a', [DYN, 'a']],
    ['chmod "$(stat -c %a "$f")" a', ['a']],
    ['curl -H "a: $(cat "$f")" https://h/a', ['-H']],
    [
      'curl -fsSL --max-time 60 --retry 5 --retry-all-errors -o "$tmp" "$url"',
      ['-fsSL', '--max-time', '--retry', '--retry-all-errors', '-o', DYN, DYN],
    ],
    ['git apply --directory=r p', ['r/x']],
    ['python3 - <<EOF\nopen("/h/f", "w")\nEOF', ['open("/h/f""w")', '/h/f']],
    ['python3 - <<EOF\nprint(open("/h/f"))\nEOF', []],
    ['python3 - <<EOF\nfor l in open(sys.argv[1]): print(l)\nEOF', []],
    ["python3 - <<EOF\nopen(p, 'w')\nEOF", ["open(p, 'w')"]],
    ['python3 - <<EOF\nopen = os.remove\nopen(p)\nEOF', ['open = os.remove', 'open(p)']],
  ]
  for (const [cmd, want] of rows) {
    expect(texts(cmd)).toEqual(want)
  }
})

test('bareDirs lets a caller name more directories whose bare mention writes nothing', () => {
  const [c] = calls("python3 - <<EOF\nos.makedirs('/h/.claude/sessions/')\nEOF")
  const has = (t: string[]) => t.some((x) => x.includes('sessions'))
  expect(c && has(writeTexts(c))).toBe(true)
  expect(c && has(writeTexts(c, { bareDirs: ['.claude/sessions'] }))).toBe(false)
})

test('opaqueWriter and unknownWrite flag the calls whose writes no one can name; writtenBy gives up on them', () => {
  const rows: [string, boolean, boolean][] = [
    ["python3 -c \"open('f','w')\"", true, false],
    ['python3 p.py f', false, false],
    ['echo a | xargs -I{} tee {}', false, true],
    ['echo a | xargs -I% cp x %', false, true],
    ['echo a | xargs tee out', false, true],
  ]
  for (const [cmd, opaque, unknown] of rows) {
    const found = calls(cmd).at(-1)
    expect([found && opaqueWriter(found), found && unknownWrite(found)]).toEqual([opaque, unknown])
  }
  expect(writtenBy(calls("python3 -c \"open('f','w')\""))).toBeUndefined()
  expect(writtenBy(calls('echo | xargs -I{} tee {}'))).toBeUndefined()
})

test('namedWrittenBy resolves each path against its call directory', () => {
  const found = calls('cd /w && tee a && cp x /abs/y')
  expect([...namedWrittenBy(found)].sort((a, b) => a.localeCompare(b))).toEqual(['/abs/y', '/w/a'])
  expect([...(writtenBy(found) ?? [])].sort((a, b) => a.localeCompare(b))).toEqual([
    '/abs/y',
    '/w/a',
  ])
})

test('buildFiles indexes an interpreter write under each WriteOptions', async () => {
  const found = calls(`python3 - <<EOF\nopen("/h/.claude/sessions/", "w").write("x")\nEOF`)
  const path = '/h/.claude/sessions'
  const read = async () => undefined
  const first = await buildFiles(found, [path], { files: new Map() } as Script, { read })
  const second = await buildFiles(found, [path], { files: new Map() } as Script, {
    read,
    writes: { bareDirs: ['.claude/sessions'] },
  })
  expect([...first]).toEqual([path])
  expect([...second]).toEqual([])
})

test('open(PATH) is a read only while the name open is the builtin', () => {
  const reads = (code: string) =>
    [`python3 - <<'EOF'\n${code}\nEOF`, `python3 -c '${code.replaceAll("'", `'\\''`)}'`].map(
      (c) => !texts(c).some((t) => t.includes('/h/f')),
    )
  for (const code of [
    'print(open("/h/f").read())',
    'x = open("/h/f", "r")',
    'print(f"open issues: {len(open(\'/h/f\').read())}")',
    `if __name__ == '__main__':\n    print(f"{d['a']} {x!r}")  # open it\n    x = open("/h/f")`,
    'with open("/h/f") as f: print(f)',
    'for line in open("/h/f"): print(line)',
    'n = sum(1 for _ in open("/h/f"))  # exec the open tasks',
    "for l in open('/h/f',errors='replace'): print(l)",
    'x = open("/h/f", "r", encoding="utf-8", errors="replace")',
    'print(open("/h/f").read(), "open = vars")',
    'W = "/x"\njson.load(open(W+"/h/f"))',
    'import os\nopen(os.path.expanduser("/h/f")).read()',
  ]) {
    expect([code, ...reads(code)]).toEqual([code, true, true])
  }
  for (const code of [
    'open("/h/f", "w", errors="replace")',
    'open("/h/f", errors="replace", mode="w")',
    'o = open\ndef open(p, m): return o(p, "w")\nopen("/h/f", "r")',
    'o = open\nopen = lambda p: o(p, "w")\nopen("/h/f")',
    'o = open\nx, open = 1, lambda p: o(p, "w")\nopen("/h/f")',
    'o = open\nx = 1; open = lambda p: o(p, "w")\nopen("/h/f")',
    'o = open\nfor open in [lambda p: o(p, "w")]: open("/h/f")',
    'w = lambda p: 1\ndef f(open): open("/h/f")\nf(w)',
    '(lambda open: open("/h/f"))(w)',
    'from m import w as open\nopen("/h/f")',
    'open(W+"/h/f", "w")',
    'open(os.path.expanduser("/h/f"), "w")',
    'os.path.expanduser = w\nopen(os.path.expanduser("/h/f"))',
    'globals()["op" "en"] = w\nopen("/h/f")',
    'if (open := w): open("/h/f")',
    'x = open = w\nopen("/h/f")',
    'g = globals\ng()["open"] = w\nopen("/h/f")',
    'e = exec\ne("open = w")\nopen("/h/f")',
    `x = f"{"'"}"; open = w; y = 'z'\nopen("/h/f")`,
    `x = f"{'}' + "'"}"; open = w; y = 'z'\nopen("/h/f")`,
    `x = f"{ {} or "'"}"; open = w; y = 'z'\nopen("/h/f")`,
    's = f"{{"  # x\\\nopen = w\nopen("/h/f")',
    '(lambda: 0).__globals__["open"] = w\nopen("/h/f")',
    'sys._getframe().f_globals["open"] = w\nopen("/h/f")',
    'def \\\nopen(p): return w(p)\nopen("/h/f")',
    'def \uff4fpen(p): return w(p)\nopen("/h/f")',
    'io = Path("/h/f"); io.open("w")',
    '(open) = w\nopen("/h/f")',
    'if 1 == 1: open = w\nopen("/h/f")',
    'import io\nio.open = w\nio.open("/h/f")',
    'match w:\n  case open: open("/h/f")',
    'from shelve import open\nopen("/h/f")',
    'def f(a,\n  open): open("/h/f")',
    'for [open] in [[w]]: open("/h/f")',
    'open \\\n = w\nopen("/h/f")',
  ]) {
    expect([code, ...reads(code)]).toEqual([code, false, false])
  }
})
