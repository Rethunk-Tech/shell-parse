// Words built from known values. The known cases run in bash too (printf and echo only), which settles the
// expected words.
import { expect, test } from 'bun:test'
import { commandsOf, scriptOf } from '../src/shell.ts'
import type { Script } from '../src/shellNodes.ts'

import { calls, parse } from './parse.ts'

const words = (command: string) =>
  calls(command, { cwd: '/usr', home: '/h' })
    .at(-1)
    ?.argv.slice(2)
    .map((a) => a.value ?? '?')

const KNOWN = [
  'printf "[%s]" "$(dirname /a/b/c)" "$(dirname a)" "$(dirname //a//)" "$(dirname /)"',
  'printf "[%s]" "$(basename /a/b.sh .sh)" "$(basename -- /a//)" "$(basename .sh .sh)" "$(basename /)"',
  'printf "[%s]" "$(pwd)" "$(cd -- /usr/share && pwd -P)" "$(echo a  b)" "$(echo -n x)" "`dirname /q/r`"',
  `printf "[%s]" "$(printf '%s/%s\\n\\n' a 'b\\n')" "$(printf -- 'x%%')" $(echo c d) $(echo)`,
  'd=$(dirname /a/b); printf "[%s]" "$d/x" "$(basename "${d}")" "$(dirname \'/x/*\')"',
  'a=(); a+=(git); a+=(push); printf "[%s]" "${a[@]}" ${a[@]+"${a[@]}"}',
  'a=(x); for i in 1 2; do a+=("$i"); done; printf "[%s]" "${a[@]}"',
  'a=(); printf "[%s]" z ${a[@]+"${a[@]}"}',
  'b(){ printf "[%s]" "${@:2}" "${@:3:1}" "${*:2:2}"; }; b label git "a b" c',
  'a=(p q r); printf "[%s]" "${a[@]:0:2}" "${a[@]:2}" "${a[@]:5}"',
  'x=/a/b.tar.gz; printf "[%s]" "${x##*/}" "${x#*/}" "${x%/*}" "${x%%.*}" "${x%.gz}" "${x%nope}" "${x%%*}" "${x#/a}"',
  'x=/a/b.tar.gz; printf "[%s]" "${x:3}" "${x:1:2}" "${x:99}" "${x^^}" "${x^}" "${#x}" ${x##*/}',
  `x="A.b.c"; printf "[%s]" "\${x,,}" "\${x,}" "\${x#A.}" "\${x#"A."}" "\${x%'.c'}" "\${x#*.*.}" "\${x##a}"`,
  'a=(p "q r"); f(){ printf "[%s]" "${1##*/}" "${#1}" "${#a[@]}"; }; f /x/yz',
  'f(){ printf "[%s]" "${1:-d}" "${2:-d}" "${3:-d}" "${1:?no}" "${1-d}" "${1?no}"; }; f /x ""',
  'set -- /r /o; OUT=${2:?usage: x}; x=/a; printf "[%s]" "$OUT" "${x:?no}" "${3:-$1/z}"',
  'printf "[%s]" "$(cat <<\'EOF\'\n$HOME `ls` \\ "q"\n\n  two\n\nEOF\n)" z',
  'v=1; printf "[%s]" "$(cat <<EOF\nv=$v \\$x\nEOF\n)" "$(cat <<<"a  b")" $(cat <<<"c d")',
]
test.each(KNOWN)('known, as bash prints it: %s', (command) => {
  const real = Bun.spawnSync(['bash', '-c', command], { cwd: '/usr' }).stdout.toString()
  expect(
    words(command)
      ?.map((w) => `[${w}]`)
      .join(''),
  ).toBe(real)
})

const UNKNOWN = [
  // A symlink would make the text wrong.
  'echo "$(realpath /a/b)"',
  'echo "$(readlink -f /a/b)"',
  'echo "$(pwd -P)"',
  // Not the program of that name.
  'dirname(){ echo /; }; echo "$(dirname /a/b)"',
  'echo(){ :; }; echo "$(echo x)"',
  'alias basename=true\necho "$(basename /a/b)"',
  'pwd(){ :; }; echo "$(cd /a && pwd)"',
  // Not text alone.
  'echo "$(dirname "$X")"',
  'echo "$(dirname /a/*)"',
  'echo "$(echo \'a\\tb\')"',
  'echo "$(printf %q "a b")"',
  'echo "$(printf %d x)"',
  'echo "$(dirname -z /a/b)"',
  'echo "$(echo x >/dev/null)"',
  'echo "$(which git)"',
  'IFS=/; echo $(echo /a/b)',
  // An append that may not have run, or to what is not a known array.
  'a=(x); false && a+=(y); echo "${a[@]}"',
  'a=(x); if t; then a+=(y); fi; echo "${a[@]}"',
  'a=(); t || a+=(\'\'); echo "${a[@]}"',
  'a=(x); while t; do a+=(y); done; echo "${a[@]}"',
  'a=(x); a+=("$Y"); echo "${a[@]}"',
  'a+=(y); echo "${a[@]}"',
  'a=(x); a+=y; echo "${a[@]}"',
  `a=(x); bash -c 'a+=(y); echo "\${a[@]}"'`,
  'echo "${X##*/}"',
  'x=/a/b; echo "${x##*[/]}"',
  'x=/a/b; echo "${x%/$Y}"',
  'x=/a/b; echo "${x/a/b}"',
  'x=/a/b; echo "${x:$n}"',
  'x=é; echo "${#x}"',
  'a=(p q); echo "${a%q}"',
  'cat(){ :; }; echo "$(cat <<<x)"',
  'echo "$(cat <<<"$X")"',
  'echo "$(cat - <<<x)"',
  'echo "$(cat <<<x >f)"',
  // `<<-` drops the tabs that start a line.
  'echo "$(cat <<-\'EOF\'\n\tx\n\tEOF\n)"',
  // Code only the run knows may have set or redefined it.
  'A=/a; . "$LIB"; echo "$A"',
  'A=/a; eval "$X"; echo "$A"',
  'A=/a; eval "B=$X"; echo "$A"',
  'a=(x); source "$LIB"; echo "${a[@]}"',
  'f(){ . "$LIB"; echo "$1"; }; f x',
  '. "$LIB"; echo "$(dirname /a/b)"',
  // The shell ends there, or the argument may be unset.
  'f(){ echo "${2:?no}"; }; f x',
  'f(){ echo "${2-d}"; }; f x',
  'echo "${X:?no}"',
  // Positions only the run knows.
  'b(){ echo "${2:-d}"; }; b $L git',
  'b(){ echo "${@:2}"; }; b $L git push',
  'b(){ echo "${@:$n}"; }; b git push',
  'b(){ echo "${@: -1}"; }; b git push',
]
test.each(UNKNOWN)('unknown: %s', (command) => {
  const out = calls(command, { cwd: '/usr' }).findLast((c) => c.name === 'echo')
  expect(out?.argv.slice(1).some((a) => a.value === undefined)).toBe(true)
})

test.each([
  '"$(command -v git)" push',
  '$(which git) push',
  'G=$(command -v git); "$G" push',
  '$(echo git) push',
  'b(){ "${@:2}"; }; b label git push',
  'a=(git); a+=(push); "${a[@]}"',
])('names git: %s', (command) => {
  const git = calls(command).find((c) => c.name === 'git')
  expect(git?.argv.at(-1)?.value).toBe('push')
})

test('what unread code cannot change, or runs before a value is given, stays known', () => {
  const echoed = (c: string) =>
    calls(c, { cwd: '/w', home: '/h' }).findLast((k) => k.name === 'echo')?.argv[1]?.value
  expect(echoed('. "$LIB"; A=/a; echo "$A"')).toBe('/a')
  expect(echoed('readonly A=/a; . "$LIB"; echo "$A"')).toBe('/a')
  expect(echoed('declare -r A=/a; eval "$X"; echo "$A"')).toBe('/a')
  expect(echoed('A=/a; ( . "$LIB" ); echo "$A"')).toBe('/a')
  expect(echoed('A=/a; bash "$LIB"; echo "$A"')).toBe('/a')
  expect(echoed('A=/a; eval "B=1"; echo "$A"')).toBe('/a')
  expect(echoed('. "$LIB"; echo ~/x')).toBe('/h/x')
})

test('a function a sourced file defines stands for the program it is named after', () => {
  const files = new Map([['/w/lib.sh', 'dirname() { echo /other; }\n']])
  const value = (c: string) =>
    commandsOf(scriptOf(c, parse, undefined, { files, cwd: '/w' }) as Script, {
      cwd: '/w',
    }).findLast((k) => k.name === 'echo')?.argv[1]?.value
  const f = 'f() { R=$(dirname /a/b); echo "$R"; }; '
  expect(value(`${f}f`)).toBe('/a')
  expect(value(`${f}f; . ./lib.sh; f`)).toBeUndefined()
})

test('$0 is the script as its call names it, so a cd moves what a relative one points at', () => {
  const text = 'echo "$(dirname "$0")" "$BASH_SOURCE"; cd /tmp; touch "$0.d"'
  const files = new Map([['/w/s/run.sh', text]])
  const run = (c: string) =>
    commandsOf(scriptOf(c, parse, undefined, { files, cwd: '/w' }) as Script, { cwd: '/w' })
      .filter((k) => k.name === 'echo' || k.name === 'touch')
      .map((k) => [k.cwd, ...k.argv.slice(1).map((a) => a.value)])
  const relative = [
    ['/w', 's', 's/run.sh'],
    ['/tmp', 's/run.sh.d'],
  ]
  expect(run('bash s/run.sh')).toEqual(relative)
  expect(run('s/run.sh')).toEqual(relative)
  expect(run('/w/s/run.sh')).toEqual([
    ['/w', '/w/s', '/w/s/run.sh'],
    ['/tmp', '/w/s/run.sh.d'],
  ])
  expect(run('bash < s/run.sh')[1]).toEqual(['/tmp', undefined])
})
