import { expect, test } from 'bun:test'
import { isPush } from '../src/push.ts'
import { commandsOf, scriptOf, scriptOfAsync } from '../src/shell.ts'
import { gitVerb, parsesOnly } from '../src/shellCall.ts'
import { plainTree } from '../src/shellComplete.ts'
import { type Call, MAX_CALLS, type Script, type WalkOptions } from '../src/shellNodes.ts'
import { calls, parse, sh, TOOLS } from './parse.ts'

const pushes = (c: string) => calls(c).some(isPush)

test('non-ASCII whitespace does not shift the offsets of a nested call', () => {
  expect(pushes(`echo "\u00a0\u00a0\u00a0\u00a0"; bash -c "git push"`)).toBe(true)
})

test('a naked declaration argument runs the substitution it holds', () => {
  for (const c of [
    'export $(git push)',
    'typeset -x $(git push)',
    'set -a; declare "$(git push)"',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('a shell-invoked hook function keeps its definition calls though nothing names it', () => {
  expect(pushes('command_not_found_handle() { git push --force; }; xyzzy')).toBe(true)
  expect(pushes('f() { git push; }; echo hi')).toBe(false)
})

test('a known-empty expansion is no word, and braces or globs in the program or verb are run-only', () => {
  for (const c of ['X=; $X git push', 'E=; git $E push']) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(calls('{"git",push}')[0]?.argv[0]?.value).toBeUndefined()
  expect(calls('gi? push')[0]?.name).toBe('')
  for (const c of ['git pu{sh,"x"}', 'git pus[h]', 'git pu?h']) {
    expect([c, gitVerb(calls(c)[0] as Call)?.verb]).toEqual([c, undefined])
  }
  expect(gitVerb(calls('git status *.ts')[0] as Call)?.verb).toBe('status')
})

test('eval skips a leading --', () => {
  expect(pushes('eval -- git push')).toBe(true)
  expect(pushes('eval -- "git push"')).toBe(true)
})

test("echo -e and printf %b read \\0nnn octal, $'..' stops at a NUL, and a shell fed from a non-literal redirect is opaque", () => {
  const text = (c: string) => calls(c)[0]?.argv[1]?.value
  expect(pushes('echo -e "\\0147it push" | sh')).toBe(true)
  expect(pushes('printf %b "\\0147it push" | sh')).toBe(true)
  expect(pushes('printf %b "\\147it push" | sh')).toBe(true)
  expect(pushes('echo -e "\\147it push" | sh')).toBe(false)
  expect(text("echo $'ab\\0cd'")).toBe('ab')
  for (const c of ['sh < <(echo hi)', 'sh < "$F"', 'bash -s < $(echo f)']) {
    expect([c, calls(c).at(-1)?.opaqueStdin]).toEqual([c, true])
  }
  expect(calls('sh < ./x.sh').at(-1)?.opaqueStdin).toBe(false)
})

test('completion asks for a nested text once, even when it does not parse', () => {
  const asked: string[] = []
  const script = scriptOf(
    `tmux send-keys "it's" Enter`,
    (t) => {
      asked.push(t)
      return parse(t)
    },
    undefined,
    { tools: TOOLS },
  )
  expect(script).toBeDefined()
  expect(new Set(asked).size).toBe(asked.length)
})

test('async completion asks for a nested text once, even when it does not parse', async () => {
  const asked: string[] = []
  const script = await scriptOfAsync(
    `tmux send-keys "it's" Enter`,
    async (t) => {
      asked.push(t)
      return parse(t)
    },
    undefined,
    { tools: TOOLS },
  )
  expect(script).toBeDefined()
  expect([...script!.nested.values()].includes(undefined)).toBe(true)
  expect(new Set(asked).size).toBe(asked.length)
})

test('a script cut at the depth cap is marked unparsed', () => {
  const last = 70
  const chain = `${Array.from({ length: last }, (_, i) => i + 1)
    .map((i) => `f${i}() { ${i === last ? 'eval "$1"' : `f${i + 1} "$1"`}; }`)
    .join('\n')}\nf1 "git push"`
  const script = sh(chain)
  expect([...script.nested.values()].includes(undefined)).toBe(true)
})

test('a dozen chained functions are read, and a message handed to the last is no code', () => {
  const chain = `${Array.from({ length: 12 }, (_, i) => i + 1)
    .map((i) => `f${i}() { ${i === 12 ? 'die "no $X left"' : `f${i + 1}`}; }`)
    .join('\n')}\ndie() { echo "$*"; exit 1; }\nf1`
  const script = sh(chain)
  expect(script.nested.size).toBe(0)
})

test('completion walks with the options the consumer reads with', async () => {
  const cases: [string, WalkOptions][] = [
    ['eval git -C ~ push', { cwd: '/s', home: '/h' }],
    ['bash -c "$CMD"', { cwd: '/s', vars: { CMD: 'git push' } }],
  ]
  for (const [c, opts] of cases) {
    for (const script of [
      scriptOf(c, parse, undefined, { tools: TOOLS, walk: opts }),
      await scriptOfAsync(c, async (t) => parse(t), undefined, { tools: TOOLS, walk: opts }),
    ]) {
      expect([c, [...(script?.nested.values() ?? [])].includes(undefined)]).toEqual([c, false])
      expect([c, commandsOf(script as Script, opts).some(isPush)]).toEqual([c, true])
    }
  }
})

test('subscripts, offsets, unset and test -v operands and declare -i values are evaluated as arithmetic', () => {
  for (const c of [
    `x='a[$(git push)]'; echo \${b[x]}`,
    `x='a[$(git push)]'; echo \${v:x}`,
    `x='a[$(git push)]'; echo \${v:1:x}`,
    `unset 'a[$(git push)]'`,
    `test -v 'a[$(git push)]'`,
    `[ -v 'a[$(git push)]' ]`,
    `declare -i n='a[$(git push)]'`,
    `x='a[$(git push)]'; y[x]=1`,
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(pushes(`x='a[$(git push)]'; echo $x`)).toBe(false)
})

test('the [ program is not a glob', () => {
  expect(calls('[ -f x ]')[0]?.name).toBe('[')
})

test('a sourced file runs in the caller scope, and printf -v, x:=, declare -n and read -a rebind names', () => {
  const read = (c: string, files: Record<string, string> = {}) =>
    commandsOf(
      scriptOf(c, parse, undefined, {
        files: new Map(Object.entries(files)),
        cwd: '/s',
        tools: TOOLS,
      }) as Script,
      { cwd: '/s', home: '/h' },
    )
  const verbOf = (c: string, files?: Record<string, string>) =>
    gitVerb(read(c, files).at(-1) as Call)?.verb
  expect(verbOf('V=status; . x.sh; git $V', { '/s/x.sh': 'V=push\n' })).toBe('push')
  expect(read('source x.sh; git push', { '/s/x.sh': 'cd /etc\n' }).at(-1)?.cwd).toBe('/etc')
  expect(verbOf('V=status; printf -v V push; git $V')).toBeUndefined()
  expect(verbOf(`x=; y=\${x:=push}; git "$x"`)).toBeUndefined()
  expect(verbOf('x=status; declare -n r=x; r=push; git $x')).toBeUndefined()
  expect(verbOf(`a=(status push); read -a a; git "\${a[@]}"`)).toBeUndefined()
})

test('a walk is capped in calls and marks the script unread past it; substitutions are walked once', () => {
  const items = Array.from({ length: 16 }, (_, i) => i).join(' ')
  const loops = `for a in ${items}; do for b in ${items}; do for c in ${items}; do for d in ${items}; do for e in ${items}; do git status; done; done; done; done; done`
  const script = sh(loops)
  const cs = commandsOf(script, { cwd: '/s' })
  expect(cs.length).toBeLessThanOrEqual(MAX_CALLS + 1)
  expect([...script.nested.values()].includes(undefined)).toBe(true)
  expect(calls('a=($(git push) $x)').filter(isPush).length).toBe(1)
  let cd = '"$X"'
  for (let i = 0; i < 10; i++) {
    cd = `"$(cd ${cd} && pwd)"`
  }
  expect(calls(`echo ${cd}`).length).toBeLessThan(100)
})

test('a plain-word text builds the tree shfmt gives, without a parser', () => {
  const strip = (o: unknown): unknown =>
    JSON.parse(JSON.stringify(o), (k, v) => (k === 'Line' || k === 'Col' ? undefined : v))
  for (const t of ['bun run test', 'pnpm lint', 'find . -exec rm', 'git', 'a/b-c.d_e 1 2']) {
    expect([t, strip(plainTree(t))]).toEqual([t, strip(parse(t))])
  }
  for (const t of ['if x', 'time ls', 'a=b c', 'a  b', ' a', 'a\n', 'é', 'a;b', '']) {
    expect([t, plainTree(t)]).toEqual([t, undefined])
  }
})

test('a script file that runs itself is read, not marked cut at the depth cap', () => {
  const files = new Map([['/s/self.sh', 'echo hi\nbash /s/self.sh']])
  const script = scriptOf('bash /s/self.sh', parse, undefined, { files, cwd: '/s' })
  const s = script as NonNullable<typeof script>
  expect(commandsOf(s, { cwd: '/s', home: '/h' }).length).toBeGreaterThan(2)
  expect([...s.nested.values()].includes(undefined)).toBe(false)
})

test('the directory after a cd that may not have run is unknown', () => {
  const cwdOfLast = (text: string) => {
    const s = scriptOf(text, parse) as NonNullable<ReturnType<typeof scriptOf>>
    return commandsOf(s, { cwd: '/s', home: '/h' }).at(-1)?.cwd
  }
  expect(cwdOfLast('false && cd /tmp; rm x')).toBeUndefined()
  expect(cwdOfLast('x || cd /tmp; rm x')).toBeUndefined()
  expect(cwdOfLast('if x; then cd /a; fi; rm y')).toBeUndefined()
  expect(cwdOfLast('while x; do cd /a; done; rm y')).toBeUndefined()
  expect(cwdOfLast('case $x in a) cd /a;; esac; rm y')).toBeUndefined()
  expect(cwdOfLast('for f in $(ls); do cd $f; done; rm y')).toBeUndefined()
  expect(cwdOfLast('cd /tmp && rm x')).toBe('/tmp')
  expect(cwdOfLast('cd /tmp; rm x')).toBe('/tmp')
  expect(cwdOfLast('cd /a && cd b && rm y')).toBe('/a/b')
  expect(cwdOfLast('for d in a b; do cd /$d; done; rm y')).toBe('/b')
  expect(cwdOfLast('env cd /tmp; rm x')).toBe('/s')
  expect(cwdOfLast('command cd /tmp; rm x')).toBe('/tmp')
})

test('"$@" runs the call-site program even when a later argument is only known at run', () => {
  const names = (c: string) => calls(c).map((x) => x.name)
  expect(names('t(){ "$@" >/dev/null; }; for d in /a $big; do t git -C $d status; done')).toContain(
    'git',
  )
  expect(pushes('t(){ "$@"; }; t git -C $d push')).toBe(true)
  expect(names('t(){ "$@"; }; t $x push')).not.toContain('git')
})

test('a shell told only to parse is parsesOnly', () => {
  const only = (c: string) =>
    parsesOnly(calls(c).find((x) => x.name === 'bash' || x.name === 'sh') as Call)
  expect(only('bash -n $f')).toBe(true)
  expect(only('bash -en x.sh')).toBe(true)
  expect(only('sh -o noexec x.sh')).toBe(true)
  expect(only('bash x.sh')).toBe(false)
  expect(only('bash -c "echo n"')).toBe(false)
})

test('set -- with known words sets the positional parameters', () => {
  const last = (c: string) =>
    calls(c)
      .at(-1)
      ?.argv.map((a) => a.value)
  expect(last('x="a b"; set -- $x; rm /t/$2')).toEqual(['rm', '/t/b'])
  expect(last('for x in "p q"; do set -- $x; rm /t/$1; done')).toEqual(['rm', '/t/p'])
  expect(last('set -- $UNKNOWN; rm /t/$1')).toEqual(['rm', undefined])
  expect(last('set -- *.c; rm /t/$1')).toEqual(['rm', undefined])
})

const rmArgs = (c: string) =>
  calls(c)
    .filter((x) => x.name === 'rm')
    .map((x) => x.argv.slice(1).map((a) => a.value))

test('shift drops the leading positional parameters of a function', () => {
  const last = (c: string) =>
    calls(c)
      .at(-1)
      ?.argv.map((a) => a.value)
  expect(last('t(){ n=$1; shift; echo "$@"; }; t a b c')).toEqual(['echo', 'b', 'c'])
  expect(last('t(){ shift 2; echo "$@"; }; t a b c d')).toEqual(['echo', 'c', 'd'])
  expect(last('t(){ shift 9; echo "$@"; }; t a b')).toEqual(['echo', 'a', 'b'])
  expect(last('t(){ shift $n; echo "$@"; }; t a b')).toEqual(['echo', undefined])
  expect(last('t(){ [ -n "$1" ] && shift; echo "$@"; }; t a b')).toEqual(['echo', undefined])
})

test('a loop body stands for every pass: what one pass changes is unknown at the next', () => {
  // The walk reads the body once; the second pass of each of these deletes /etc/passwd.
  expect(rmArgs('x=/t/ok; while true; do rm -- "$x"; x=/etc/passwd; done')).toEqual([
    ['--', undefined],
  ])
  expect(rmArgs('x=/t/ok; for i in $(seq 2); do rm -- "$x"; x=/etc/passwd; done')).toEqual([
    ['--', undefined],
  ])
  expect(
    rmArgs('f(){ while [ $# -gt 0 ]; do rm -- "$1"; shift; done; }; f /t/ok /etc/passwd'),
  ).toEqual([['--', undefined]])
  expect(rmArgs('cd /a; while true; do rm rel; cd /etc; done')[0]).toEqual(['rel'])
  expect(
    calls('cd /a; while true; do rm rel; cd /etc; done').find((c) => c.name === 'rm')?.cwd,
  ).toBe(undefined)
  // A written-out list runs each word in turn, and a pass that changes nothing keeps what it knows.
  expect(rmArgs('x=/t/ok; for i in 1 2; do rm -- "$x"; x=/etc/passwd; done')).toEqual([
    ['--', '/t/ok'],
    ['--', '/etc/passwd'],
  ])
  expect(rmArgs('x=/t/ok; while true; do rm -- "$x"; done')).toEqual([['--', '/t/ok']])
})

test('a branch that may not run leaves what it changed unknown', () => {
  expect(rmArgs('y=/etc/passwd; [ -n "$q" ] && y=/t/ok; rm "$y"')).toEqual([[undefined]])
  expect(rmArgs('y=/etc/passwd; if [ -n "$q" ]; then y=/t/ok; fi; rm "$y"')).toEqual([[undefined]])
  expect(rmArgs('y=/t/ok; [ -n "$q" ] && echo; rm "$y"')).toEqual([['/t/ok']])
  expect(rmArgs('y=/t/ok && rm "$y"')).toEqual([['/t/ok']])
  // A name nothing held before keeps the value the list gave it: `cd d && S=/t/x; rm $S`.
  expect(rmArgs('cd /t && S=/t/x; rm "$S"')).toEqual([['/t/x']])
  expect(rmArgs('if [ -n "$q" ]; then S=/t/x; fi; rm "$S"')).toEqual([['/t/x']])
  expect(rmArgs('while true; do rm -- "$x"; x=/etc/passwd; done')).toEqual([['--', undefined]])
})

test('a for over a brace list runs its body once per word', () => {
  const rms = (c: string) =>
    calls(c)
      .filter((x) => x.name === 'rm')
      .map((x) => x.argv[1]?.value)
  expect(rms('for d in /t/a{1,2}b /t/c; do rm $d; done')).toEqual(['/t/a1b', '/t/a2b', '/t/c'])
  expect(rms('for d in /t/{1..3}; do rm $d; done')).toEqual(['/t/1', '/t/2', '/t/3'])
  expect(rms('for d in "/t/{x,y}"; do rm $d; done')).toEqual([undefined])
  expect(rms('for d in /t/{a,{b,c}}; do rm $d; done')).toEqual(['/t/a', '/t/b', '/t/c'])
})
