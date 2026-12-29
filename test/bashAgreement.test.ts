// What a command runs, against what bash ran for it.
import { expect, test } from 'bun:test'
import { type FileReader, scriptOfFiles, unreadScripts } from '../src/readFiles.ts'
import { commandsOf } from '../src/shell.ts'
import { braceExpand, mayBraceExpand } from '../src/shellFields.ts'
import { DYN } from '../src/shellNodes.ts'
import { parse, sh } from './parse.ts'

// Each command, and the calls bash 5.3 made for it to stub programs (`p1`, `p5`, `rm`, `git`), over runs where
// every stub succeeded and where every one failed. A directory is named where it is not the starting one.
const CASES: [command: string, bash: string[], listed: string[]][] = [
  // Only a script the command runs is one it did not read: a syntax check and a bare unknown program are not.
  ['D=$(mktemp -d); p1 > $D/x.sh; bash -n $D/x.sh', ['p1'], ['p1']],
  ['o=$(mktemp); p5 > $o; B=$(mktemp -u); $B a', ['p5'], ['p5', '? a']],
  // A vanishing value with a flag or nothing after it leaves no other word to run.
  ['T=$(p5); timeout -s $T -k 1 5 p1', ['p5'], ['p5', 'p1']],
  ['p5 && D=/a || D=/b; rm -rf "$D"', ['p5', 'rm -rf /a', 'rm -rf /b'], ['p5', 'rm -rf ?']],
  [
    'p5 && F=--force || F=--dry-run; git push $F',
    ['p5', 'git push --force', 'git push --dry-run'],
    ['p5', 'git push ?'],
  ],
  ['y=p1 || y=p2; $y z', ['p1 z'], ['? z']],
  ['shopt -s expand_aliases\np5 && alias x=p1 || alias x=p2\nx', ['p5', 'p1', 'p2'], ['p5', '?']],
  [
    'f() { p5 && local y=/a || local y=/b; p1 $y; }; f',
    ['p5', 'p1 /a', 'p1 /b'],
    ['p5', 'p1 ?', 'p5', 'p1 ?'],
  ],
  ['cd /a || cd /b; p1', ['/a$ p1'], ['?$ p1']],
  [
    'for D in /a /b; do p5 $D && break; done; rm -rf $D',
    ['p5 /a', 'rm -rf /a', 'p5 /b', 'rm -rf /b'],
    ['p5 /a', 'p5 /b', 'rm -rf ?'],
  ],
  ['for c in p1 p2; do command -v $c && break; done; $c x', ['p1 x'], ['? x']],
  [
    'f() { for i in a b; do p5 $i && return; done; }; f; p1',
    ['p5 a', 'p1', 'p5 b'],
    ['p5 a', 'p5 b', 'p5 a', 'p5 b', 'p1'],
  ],
  ['for i in a b; do X=$i; done; p1 $X', ['p1 b'], ['p1 b']],
  [
    "Q=$(mktemp -d); cat > $Q/x.sh <<'E'\np1\nE\nchmod +x $Q/x.sh; $Q/x.sh",
    ['p1'],
    ['?/x.sh', 'unread'],
  ],
  ['Q=$(mktemp -d); echo p1 > $Q/x.sh; bash "$Q/x.sh"', ['p1'], ['unread']],
  ['if p5; then y=/a; else p1 "${y:-/b}"; fi', ['p5', 'p1 /b'], ['p5', 'p1 ?']],
  ['case $z in a) y=/a;; *) p1 "${y:-/b}";; esac', ['p1 /b'], ['p1 ?']],
  ['p5 && y=/a; p1 ${y:-/b}', ['p5', 'p1 /a', 'p1 /b'], ['p5', 'p1 ?']],
  ['if p5; then y=/a; else y=/b; fi; p1 $y', ['p5', 'p1 /a', 'p1 /b'], ['p5', 'p1 ?']],
  ['y=/s; if p5; then y=/a; else p1 $y; fi', ['p5', 'p1 /s'], ['p5', 'p1 /s']],
  ['if p5; then cd /a; else p1; fi', ['p5', 'p1'], ['p5', 'p1']],
  ['D=/a; trap \'rm -rf "$D"\' EXIT; D=/b', ['rm -rf /b'], ['rm -rf /a', 'rm -rf /b']],
  ['trap p1 EXIT; cd /a', ['/a$ p1'], ['p1', '/a$ p1']],
  ['h() { p1 $D; }; D=/a; trap h EXIT; D=/b', ['p1 /b'], ['p1 ?', 'p1 /a', 'p1 /b']],
  ["D=/a; trap 'D=/b' USR1; kill -USR1 $$; p1 $D", ['p1 /b'], ['p1 ?']],
  ["D=/a; trap 'p1 $D' EXIT", ['p1 /a'], ['p1 /a']],
  ["set -- a; trap 'p1 $1' EXIT; set -- b", ['p1 b'], ['p1 a', 'p1 b']],
  ['cd /a*; p1', ['/a$ p1'], ['?$ p1']],
  ['pushd /a*; p1', ['/a$ p1'], ['?$ p1']],
  ["cd '/a*'; p1", [], ['/a*$ p1']],
  ['env -C/a p1', ['/a$ p1'], ['/a$ p1']],
  ['env -iC /a p1', ['/a$ p1'], ['/a$ p1']],
  ['env -C /a -C b p1', ['/s/b$ p1'], ['/s/b$ p1']],
  ['shopt -s nocasematch; set -- a; if [[ $1 == A ]]; then p1; else p2; fi', ['p1'], ['p1', 'p2']],
  ["bash -O nocasematch -c 'case a in A) p1;; *) p2;; esac'", ['p1'], ['p1', 'p2']],
  ['timeout $T 5 p1 x', ['p1 x'], ['? 5 p1 x']],
  ['xargs -n $z 1 p1', ['p1'], ['? 1 p1']],
  ['env -u $z A p1', ['p1'], ['? A p1']],
  ['T=3; timeout $T p1', ['p1'], ['p1']],
  ['timeout "$T" p1', [], ['p1']],
  ['jobs -x p1 x', ['p1 x'], ['p1 x']],
  ["compgen -C 'p2 a'", ['p2 a compgen  '], ['p2 a ?']],
  ["compgen -W '$(p1)'", ['p1'], ['p1']],
  ['i=\'a[$(p1)0]\'; : "${!i}"', ['p1'], ['p1']],
  ["declare -i n; n='a[$(p1)0]'", ['p1'], ['p1']],
  ["f() { local -i n=$1; }; f 'a[$(p1)0]'", ['p1'], ['p1']],
  ["x='a[$(p1)0]'; y=x; : $((y))", ['p1'], ['p1']],
  ["read x <<< 'a[$(p1)0]'; : $((x))", ['p1'], ['p1']],
  ["f() { : $(($1)); }; f 'a[$(p1)0]'", ['p1'], ['p1']],
  ['let x=a[\\$\\(p1\\)]', ['p1'], ['p1']],
  ["x='a[$(p1)0]'; printf -v 'a[x]' y", ['p1'], ['p1']],
  ['x=p1; read x[0] <<< p2; $x', ['p2'], ['?']],
  ["shopt -s xpg_echo; echo 'p1\\np2 a' | bash", ['p1', 'p2 a'], ['p1', 'p2 a']],
  ['shopt -s expand_aliases\nBASH_ALIASES[a]=p1\na z', ['p1 z'], ['p1 z']],
  ['BASH_CMDS[q]=/bin/p1; q z', ['p1 z'], ['/bin/p1 z']],
  ['x=p1; shopt -s lastpipe; echo p2 | read x; $x', ['p2'], ['?']],
  ['f() { local -n r=$1; r=p2; }; x=p1; f x; $x', ['p2'], ['?']],
  ['x=p1; declare -n r; r=x; r=p2; $x', ['p2'], ['?']],
  ['x=p1; set -o posix; x=p2 :; $x', ['p2'], ['p2']],
  ['time -- FOO=1 p1', ['p1'], ['p1']],
  ["export x=1; env -u x bash -c '${x:-p5}'", ['p5'], ['p5']],
  ["export x=1; env -i bash -c '${x:-p5}'", ['p5'], ['p5']],
  ['echo ok && p1 a', ['p1 a'], ['p1 a']],
  ['for i in a b; do p1 $i; done', ['p1 a', 'p1 b'], ['p1 a', 'p1 b']],
  ['for i in {/a,{b}}; do p1 $i; done', ['p1 /a', 'p1 {b}'], ['p1 ?']],
  ['for i in {x{a,b}; do p1 $i; done', ['p1 {xa', 'p1 {xb'], ['p1 ?']],
  ['if [ -n "$x" ]; then p1; else p2; fi', ['p2'], ['p1', 'p2']],
  ['case a in a) p1;; b) p2;; esac', ['p1'], ['p1', 'p2']],
]

const none: FileReader = {
  exists: async () => false,
  stat: async () => Promise.reject(new Error('none')),
  read: async () => '',
  readHead: async () => new Uint8Array(),
  list: async () => [],
}
const walk = { cwd: '/s', home: '/h' }
const STUB = /^(?:p\d|rm|git|.*\/p\d)$|\0/u
const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
// The stub calls listed, an unknown directory or word written `?`; `unread` when a script was not read.
const listed = async (command: string) => {
  const script = await scriptOfFiles(command, async (t) => parse(t), none, undefined, {
    cwd: '/s',
    walk,
  })
  if (!script) {
    throw new Error(`shfmt refused: ${command}`)
  }
  const lines = commandsOf(script, walk)
    .filter((c) => STUB.test(c.argv[0]?.text ?? ''))
    .map((c) => {
      const dir = c.cwd === '/s' ? '' : `${c.cwd ?? '?'}$ `
      return dir + c.argv.map((w) => w.text.replaceAll(DYN, '?')).join(' ')
    })
  return unreadScripts(script).length > 0 ? [...lines, 'unread'] : lines
}
// Whether a listed line stands for what bash ran: each `?` for any text.
const covers = (line: string, ran: string) => {
  // The stub logs a program run by path under its name.
  const named = line.replace(/^\/bin\//u, '')
  const open = named.startsWith('?$ ')
  const pattern = (open ? named.slice(3) : named).split('?').map(escaped).join('.*')
  // An unknown program may be any call.
  return (
    line === 'unread' ||
    line.startsWith('? ') ||
    new RegExp(`^${open ? '(?:\\S+\\$ )?' : ''}${pattern}$`, 'su').test(ran)
  )
}

test.each(CASES)('%s', async (command, bash, expected) => {
  const lines = await listed(command)
  expect(lines).toEqual(expected)
  expect(bash.filter((ran) => !lines.some((l) => covers(l, ran)))).toEqual([])
})

// Brace expansion, against bash itself: each word is only ever printed.
const TOKENS = [
  ...['{', '{', '{', '}', '}', '}', ',', ',', '..', 'a', 'c', '1', '3', '=', '-', '.'],
  ...[
    '"x,y"',
    "'{'",
    '"}"',
    "'..'",
    '\\{',
    '\\}',
    '\\,',
    "$'\\x2c'",
    "$'\\''",
    '${u}',
    '${u:-,}',
    '${u:-{}',
    '{}',
  ],
]
const words = (count: number) => {
  let seed = 7
  const next = (n: number) => {
    seed = (seed * 48_271) % 2_147_483_647
    return seed % n
  }
  const made = Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(9) }, () => TOKENS[next(TOKENS.length)]).join(''),
  )
  const fixed = [
    '{/home/h,{x}}',
    '{stash,{x}}',
    '{x{a,b}',
    '{x}{a,b}',
    '{x},y}',
    'a{},b}',
    '{a..c}',
    '{1..5..2}',
  ]
  return [...new Set([...fixed, ...made])]
}
// What bash prints for each word, with or without brace expansion.
const printed = (list: string[], braces: boolean) => {
  const script = list.map((w) => `printf '%s\\0' ${w}; printf '\\1\\0'`).join('\n')
  const run = Bun.spawnSync(['bash', '--norc', braces ? '-B' : '+B', '-f'], {
    stdin: Buffer.from(script),
    env: { PATH: process.env.PATH ?? '' },
  })
  expect(run.stderr.toString()).toBe('')
  return run.stdout.toString().split('\u0001\0').slice(0, -1)
}

test('a word bash brace-expands is never read as plain', () => {
  const list = words(20_000)
  const [on, off] = [printed(list, true), printed(list, false)]
  expect(on.length).toBe(list.length)
  const argv = commandsOf(sh(list.map((w) => `p1 ${w}`).join('\n')), walk).map((c) => c.argv[1])
  expect(argv.length).toBe(list.length)
  const missed = list.filter(
    (w, i) => on[i] !== off[i] && !(mayBraceExpand(w) && argv[i]?.value === undefined),
  )
  expect(missed.slice(0, 20)).toEqual([])
  // Where the words are written out, the ones given are bash's.
  const wrong = list.filter((w, i) => {
    const out = /['"\\$]/u.test(w) ? undefined : braceExpand(w)
    // printf given no word at all still prints one NUL.
    return out !== undefined && (out.map((o) => `${o}\0`).join('') || '\0') !== on[i]
  })
  expect(wrong.slice(0, 20)).toEqual([])
})

test('a tilde after an assignment-like name is the home directory', () => {
  expect(commandsOf(sh('p1 of=~/x a=~ --b=~'), walk)[0]?.argv.map((w) => w.text)).toEqual([
    'p1',
    'of=/h/x',
    'a=/h',
    '--b=~',
  ])
})
