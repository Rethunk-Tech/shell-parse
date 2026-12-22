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
  // Positions only the run knows.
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
