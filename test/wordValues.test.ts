import { expect, test } from 'bun:test'
import { calls } from './parse.ts'

// The words of each `probe` call, '?' for one only the run knows.
const probed = (command: string) =>
  calls(command)
    .filter((c) => c.name === 'probe')
    .map((c) => c.argv.slice(1).map((a) => (a.value === undefined ? '?' : a.value)))
const one = (command: string) => probed(command).at(-1)

test('quoted, computed and builtin declarations bind', () => {
  expect(one('A=1; export "A=2"; probe $A')).toEqual(['2'])
  expect(one('A=1; builtin export A=2; probe $A')).toEqual(['2'])
  expect(one('A=1; command declare "A=2"; probe $A')).toEqual(['2'])
  expect(one('f() { local "A=2"; }; A=1; f; probe $A')).toEqual(['1'])
  expect(one('f() { command local A=2; }; A=1; f; probe $A')).toEqual(['1'])
  expect(one('A=1; B=1; declare "$n=2"; probe $A $B')).toEqual(['?', '?'])
  expect(one('A=1; B_x=1; export "B_$n=2"; probe $A $B_x')).toEqual(['1', '?'])
  expect(one('A=1; declare -p "$n"; export -f "$f"; probe $A')).toEqual(['1'])
  expect(calls("builtin export A=2; bash -c 'probe $A'").at(-1)?.argv[1]?.value).toBe('2')
})

test('a word that expands to nothing unquoted is dropped', () => {
  for (const command of [
    'E=; ${E:-} probe x',
    'E=; ${E-} probe x',
    'E=; probe ${E:-} x',
    'a=(""); probe ${a[@]} x',
    'set -- ""; probe $@ x',
    'e=; a=($e x); probe "${a[@]}"',
  ]) {
    expect(one(command), command).toEqual(['x'])
  }
  expect(one('E=; probe "${E:-}" ${E:-\'\'} "" x')).toEqual(['', '', '', 'x'])
  expect(one('a=("" x); probe "${a[@]}"')).toEqual(['', 'x'])
})

test('"${a[*]}" is one word', () => {
  expect(one('a=(x y); probe "${a[*]}"')).toEqual(['x y'])
  expect(one('a=(x y); probe ${a[*]} "${a[@]}"')).toEqual(['x', 'y', 'x', 'y'])
})

test('an array forgets elements the shell replaces', () => {
  for (const command of [
    'a=(x); mapfile -t a; probe "${a[@]}"',
    'a=(x); readarray -n 1 a; probe "${a[@]}"',
    'MAPFILE=(x); mapfile -t; probe "${MAPFILE[@]}"',
    'a=(x); read -ra a; probe "${a[@]}"',
    'a=(x y); unset \'a[0]\'; probe "${a[@]}"',
    'a=(x); f() { local a=(y); }; f; probe "${a[@]}"',
    'a=(x); for a in z; do :; done; probe "${a[@]}"',
  ]) {
    expect(one(command), command).toEqual(['?'])
  }
  expect(one('t=x; mapfile -t a; probe "$t"')).toEqual(['x'])
})

test('single-quoted values, prompts and ${#x} run nothing', () => {
  for (const command of [
    "export M='$(probe)'",
    "declare -r M='$(probe)'",
    "export 'M=$(probe)'",
    "read -rp '$(probe)' v",
    "M='$(probe)'; : ${#M}",
  ]) {
    expect(probed(command), command).toEqual([])
  }
  for (const command of ["declare -i n='a[$(probe)]'", "declare 'a[$(probe)]=1'"]) {
    expect(probed(command).length, command).toBeGreaterThan(0)
  }
})

test('HOME, PWD, OLDPWD, bare pushd and the tilde forms', () => {
  expect(one('HOME=/tmp; probe ~ ~/x')).toEqual(['/tmp', '/tmp/x'])
  expect(one('HOME=$X; probe ~/x')).toEqual(['?'])
  expect(calls('HOME=/tmp; cd; probe').at(-1)?.cwd).toBe('/tmp')
  expect(calls("HOME=/tmp; bash -c 'cd; probe'").at(-1)?.cwd).toBe('/tmp')
  expect(calls('pushd /a; pushd; probe').at(-1)?.cwd).toBeUndefined()
  expect(one('cd /a; cd /b; probe $PWD $OLDPWD ~+ ~-/x')).toEqual(['/b', '/a', '/b', '/a/x'])
  expect(one('PWD=/z; cd /a; probe $PWD')).toEqual(['/a'])
  expect(calls('cd /a; cd /b; cd -; probe').at(-1)?.cwd).toBe('/a')
  expect(one('probe ~root/x ~1')).toEqual(['?', '?'])
})

test('"$*" at another IFS, "x$@" and a glob in a variable are unknown', () => {
  expect(one('set -- a b; IFS=:; probe "$*"')).toEqual(['?'])
  expect(one('a=(a b); IFS=; probe "${a[*]}" "${a[@]}"')).toEqual(['?', 'a', 'b'])
  expect(one('set -- a b; probe "x$@"')).toEqual(['?'])
  expect(one('set -- a; probe "x$@" "$*"')).toEqual(['xa', 'a'])
  expect(one("G='./prob?'; probe $G")).toEqual(['?'])
  expect(one('G=\'*.ts b\'; probe $G "$G"')).toEqual(['?', 'b', '*.ts b'])
})

test('namerefs, attributes and names builtins write leave no stale value', () => {
  for (const command of [
    'declare -n r=x; x=status; r=push; probe $x',
    'x=status; declare -n r=x; read r; probe $x',
    'declare -l v=PUSH; probe $v',
    'declare -u v; v=push; probe $v',
    'O=1; getopts q O; probe $O',
    'REPLY=1; read; probe $REPLY',
    'REPLY=1; select x in a; do :; done; probe $REPLY',
    'Z=1; printf -vZ hi; probe $Z',
    'A=1; exec {A}>/dev/null; probe $A',
  ]) {
    expect(one(command), command).toEqual(['?'])
  }
  expect(one('declare -i n=5; declare -l v=ok; probe $n $v')).toEqual(['5', 'ok'])
})

test('arithmetic and := forget their target', () => {
  for (const command of [
    'A=1; ((A=2)); probe $A',
    'A=1; ((A+=2)); probe $A',
    'A=1; ((++A)); probe $A',
    'A=1; let "A=3"; probe $A',
    'A=1; let A--; probe $A',
    'A=1; : $((A=2)); probe $A',
    'A=1; for ((A=0;A<1;A++)); do :; done; probe $A',
    "A=1; e='A=4'; ((e)); probe $A",
    'A=1; [[ ${A:=v} ]]; probe $A',
    'A=1; : ${A:=v}; probe $A',
    'A=1; x[A++]=1; probe $A',
  ]) {
    expect(one(command), command).toEqual(['?'])
  }
  expect(one('A=1; ((A==2, A<=3)); [[ $A == A=2 ]]; probe $A')).toEqual(['1'])
})
