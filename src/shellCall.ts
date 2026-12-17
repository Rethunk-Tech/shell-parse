// What a call's words say: its git verb, shell flags and the script file a shell runs.

import type { Call, Word } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'

// git's own subcommands, which no alias can shadow: anything else may be an alias worth looking up.
const GIT_COMMANDS = new Set(
  'add am apply archive bisect blame branch bundle cat-file check-ignore checkout cherry cherry-pick clean clone commit config describe diff diff-files diff-index diff-tree difftool fetch for-each-ref format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree maintenance merge merge-base merge-tree mergetool mv notes prune pull push range-diff rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var verify-commit verify-tag version whatchanged worktree write-tree'.split(
    ' ',
  ),
)
export const gitCommand = (verb: string) => GIT_COMMANDS.has(verb)
// git's subcommand, past its global options.
const GIT_VALUE_OPTS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--config-env',
  '--attr-source',
  '--shallow-file',
])
// The verb of a git call, or of a program the walk's tools name as a git front end.
export const gitVerb = (call: Call) => {
  const valueOpts = call.name === 'git' ? GIT_VALUE_OPTS : call.tool?.gitLike?.valueOpts
  if (valueOpts === undefined) {
    return
  }
  let at = 1
  while (at < call.argv.length) {
    const v = call.argv[at]?.value
    if (v === undefined || !v.startsWith('-')) {
      return { verb: v, at }
    }
    at += valueOpts.has(v) ? 2 : 1
  }
  return { verb: undefined, at }
}

const SHELL_FLAG = /^(?:[-+][A-Za-z]+|--.*)$/u
// Options whose value is the next word: `--rcfile FILE`, and a short cluster ending in o or O (`-o errexit`, `-euo pipefail`).
const SET_OPTION = /^(?:--rcfile|--init-file|--emulate|[-+][A-Za-z]*[oO])$/u
const STDIN_FILES = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
// A shell's leading flags: where its operands start, and whether they said -c or -s.
export const shellFlags = (args: Word[]) => {
  let i = 0
  let dashC = false
  let dashS = false
  while (i < args.length && SHELL_FLAG.test(args[i]?.value ?? '')) {
    const v = args[i]?.value ?? ''
    i += SET_OPTION.test(v) ? 2 : 1
    if (v === '--') {
      break
    }
    // A short group says -c or -s; a long option never does.
    const short = v.startsWith('-') && !v.startsWith('--')
    dashC ||= short && v.includes('c')
    dashS ||= short && v.includes('s')
  }
  // `bash /dev/stdin` reads the commands it is fed, as -s does.
  return { i, dashC, dashS: dashS || STDIN_FILES.has(args[i]?.value ?? '') }
} // at and batch queue the commands they read on stdin; `source /dev/stdin` runs them now.
export const readsStdin = (call: Call, args: Word[]) =>
  call.name === 'at' ||
  call.name === 'batch' ||
  ((call.name === 'source' || call.name === '.') && STDIN_FILES.has(args[0]?.value ?? ''))
const NOEXEC_CLUSTER = /^-[a-z]*n/u
// A shell told only to parse (`bash -n FILE`, `sh -o noexec -c TEXT`): nothing it reads runs.
export const parsesOnly = (call: Call) => {
  if (!SHELLS.has(call.name)) {
    return false
  }
  const args = call.argv.slice(1)
  return args
    .slice(0, shellFlags(args).i)
    .some(
      (a, k, flags) =>
        NOEXEC_CLUSTER.test(a.value ?? '') ||
        (a.value === 'noexec' && flags[k - 1]?.value === '-o'),
    )
}
export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'rbash'])
// Before the script name, -c runs its argument instead and -n (or -o noexec) only parses: no script file runs.
const NO_FILE = /^-[a-z]*[cn]/u
const noFile = (a: Word, k: number, pre: Word[]) =>
  NO_FILE.test(a.value ?? '') || (a.value === 'noexec' && pre[k - 1]?.value === '-o')
// The script file a shell or source call runs, as an absolute path, when its name is literal.
export const scriptFileOf = (call: Call, cwd: string | undefined) => {
  const { i, dashS } = shellFlags(call.argv.slice(1))
  const at = i + 1
  const fed = call.redirects.find((r) => r.op === '<' && (r.fd === undefined || r.fd === '0'))
  // `bash < file`, `bash -s < file` and `bash - < file` run the file as `bash file` does; with -s or `-` the
  // operands are positional parameters, so with no `<` file the script comes from a pipe or the terminal.
  const fromStdin =
    SHELLS.has(call.name) && (dashS || call.argv[at]?.value === '-' || at >= call.argv.length)
  const operand = fromStdin ? fed?.target : call.argv[at]
  const name = operand?.value === '-' ? undefined : operand
  const runs = SHELLS.has(call.name) || call.name === 'source' || call.name === '.'
  const pre = call.argv.slice(1, at)
  if (!runs || name?.value === undefined || pre.some(noFile)) {
    return
  }
  return joinPath(call.cwd ?? cwd, name.value)
}
