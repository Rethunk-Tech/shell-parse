// What a call's words say: its git verb, shell flags and the script file a shell runs.

import type { Call, Redirect, Word } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'

// git's own subcommands, which no alias can shadow: anything else may be an alias worth looking up.
const GIT_COMMANDS = new Set(
  'add am apply archive bisect blame branch bundle cat-file check-ignore checkout cherry cherry-pick clean clone commit config describe diff diff-files diff-index diff-tree difftool fetch for-each-ref format-patch fsck gc grep hash-object help init log ls-files ls-remote ls-tree maintenance merge merge-base merge-tree mergetool mv notes prune pull push range-diff rebase reflog remote repack replace reset restore rev-list rev-parse revert rm shortlog show show-branch show-ref sparse-checkout stash status submodule switch symbolic-ref tag update-index update-ref var verify-commit verify-tag version worktree write-tree'.split(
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
// Options whose value is the next word.
const VALUE_LONG = /^(?:--rcfile|--init-file|--emulate)$/u
// Each o or O of a cluster that ends in them, or in c after them, takes a word (`-euo pipefail`, `-oc errexit`, `-oo a b`).
const SET_CLUSTER = /^[-+][A-Za-z]*[oO]c*$/u
const O_LETTER = /[oO]/u
const valueWords = (v: string) => {
  if (VALUE_LONG.test(v)) {
    return 1
  }
  return SET_CLUSTER.test(v) ? v.split(O_LETTER).length - 1 : 0
}
const STDIN_FILES = new Set(['/dev/stdin', '/dev/fd/0', '/proc/self/fd/0'])
// A shell's leading flags: where its operands start, and whether they said -c or -s.
export const shellFlags = (args: Word[]) => {
  let i = 0
  let dashC = false
  let dashS = false
  while (i < args.length && SHELL_FLAG.test(args[i]?.value ?? '')) {
    const v = args[i]?.value ?? ''
    i += 1 + valueWords(v)
    if (v === '--') {
      break
    }
    // A short group says -c or -s; a long option never does. bash takes `+c` as -c.
    const short = v.startsWith('-') && !v.startsWith('--')
    dashC ||= (short || v.startsWith('+')) && v.includes('c')
    dashS ||= short && v.includes('s')
  }
  // `bash /dev/stdin` reads the commands it is fed, as -s does.
  return { i, dashC, dashS: dashS || STDIN_FILES.has(args[i]?.value ?? '') }
}
// ssh options that take the next word, so it is not the host.
const SSH_VALUE_OPT = /^-[BbcDEeFIiJLlmOopQRSWw]$/u
// localhost, a loopback address, or this machine's own name by substitution.
const LOCAL_HOST =
  /^"?(?:[^@]*@)?(?:localhost|127(?:\.\d+){3}|\[?::1\]?|\$\(hostname[^)]*\)|`hostname[^`]*`|\$\{?HOSTNAME\}?)"?$/u
// The command words of an ssh to this machine (ssh reads options after the host too), or undefined for another host.
export const localSshCommand = (args: Word[]) => {
  const operandFrom = (from: number) => {
    let i = from
    while (args[i]?.raw.startsWith('-') && args[i]?.raw !== '--') {
      i += SSH_VALUE_OPT.test(args[i]?.raw ?? '') ? 2 : 1
    }
    return i
  }
  const at = operandFrom(0)
  // A `--` before the host ends the options there.
  const hostAt = args[at]?.raw === '--' ? at + 1 : at
  const host = args[hostAt]
  if (host === undefined || !LOCAL_HOST.test(host.raw)) {
    return
  }
  const rest = args.slice(operandFrom(hostAt + 1))
  return rest[0]?.raw === '--' ? rest.slice(1) : rest
}
const SU_COMMAND = /^(?:-[a-zA-Z]*c|--(?:session-)?command(?:=.*)?$)/u
const SUDO_SHELL = /^(?:-[a-zA-Z]*[is]|--login|--shell)$/u
// A program that, given no command, starts a shell on its own stdin. One given a command goes by that name.
const startsShell = ({ name }: Call, args: Word[]) => {
  const says = (option: RegExp) => args.some((a) => option.test(a.value ?? ''))
  return (
    name === 'chroot' ||
    (name === 'sudo' && says(SUDO_SHELL)) ||
    ((name === 'su' || name === 'runuser' || name === 'script') && !says(SU_COMMAND))
  )
}
// at and batch queue the commands they read on stdin; `source /dev/stdin` and a bare local ssh run them now.
export const readsStdin = (call: Call, args: Word[]) =>
  (call.name === 'ssh' && localSshCommand(args)?.length === 0) ||
  startsShell(call, args) ||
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
const NO_FILE = /^(?:-[a-z]*[cn]|\+[a-z]*c)/u
const noFile = (a: Word, k: number, pre: Word[]) =>
  NO_FILE.test(a.value ?? '') || (a.value === 'noexec' && pre[k - 1]?.value === '-o')
export const onStdin = (r: Redirect) => r.op.startsWith('<') && (r.fd ?? '0') === '0'
// `call.redirects` lists every level's, which does not say which of them is nearest.
const STDIN = new WeakMap<Call, Redirect>()
export const noteStdin = (call: Call, input: Redirect | undefined) => {
  if (input) {
    STDIN.set(call, input)
  }
}
export const stdinRedirect = (call: Call) => STDIN.get(call) ?? call.redirects.findLast(onStdin)
// The script file a shell or source call runs, as an absolute path, when its name is literal.
export const scriptFileOf = (call: Call, cwd: string | undefined) => {
  const name = scriptNameOf(call)?.name
  return name === undefined ? undefined : joinPath(call.cwd ?? cwd, name)
}
// The script's name as written, and whether the shell reads it on its stdin ($0 is then the shell's own).
export const scriptNameOf = (call: Call) => {
  const { i, dashS } = shellFlags(call.argv.slice(1))
  const at = i + 1
  const input = stdinRedirect(call)
  const fed = input?.op === '<' ? input : undefined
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
  return { name: name.value, fromStdin }
}

// git folds a config key's section and variable name to lower case and keeps its subsection.
const configKey = (key: string) => {
  const first = key.indexOf('.')
  if (first < 0) {
    return key.toLowerCase()
  }
  const last = key.lastIndexOf('.')
  return key.slice(0, first).toLowerCase() + key.slice(first, last) + key.slice(last).toLowerCase()
}
const CONFIG_ENV = '--config-env='
// The `-c` and `--config-env` settings among a git call's global words, as [flag, text] pairs in order.
const globalSettings = (globals: Word[]) =>
  globals.flatMap((g, i): [string, string | undefined][] => {
    const prev = globals[i - 1]?.value
    if (prev === '-c' || prev === '--config-env') {
      return [[prev, g.value]]
    }
    return g.value?.startsWith(CONFIG_ENV)
      ? [['--config-env', g.value.slice(CONFIG_ENV.length)]]
      : []
  })
// Every config pair a git call sets, the command line over the environment: `GIT_CONFIG_COUNT` with its
// `GIT_CONFIG_KEY_n` / `GIT_CONFIG_VALUE_n`, then `-c key=value`, `-c key` (true) and `--config-env=key=VAR`.
// A value only the run knows maps to undefined; a key only the run knows is recorded under '' with undefined.
export const gitConfigOf = (call: Call) => {
  const out = new Map<string, string | undefined>()
  const set = (key: string | undefined, value: string | undefined) =>
    key === undefined ? out.set('', undefined) : out.set(configKey(key), value)
  const count = Number(call.env.get('GIT_CONFIG_COUNT'))
  for (let n = 0; n < count && n < 1000; n++) {
    set(call.env.get(`GIT_CONFIG_KEY_${n}`), call.env.get(`GIT_CONFIG_VALUE_${n}`))
  }
  const at = gitVerb(call)?.at ?? 1
  for (const [flag, text] of globalSettings(call.argv.slice(1, at))) {
    const eq = text?.indexOf('=') ?? -1
    const key = eq < 0 ? text : text?.slice(0, eq)
    const rest = eq < 0 ? undefined : text?.slice(eq + 1)
    const fromEnv = rest === undefined ? undefined : call.env.get(rest)
    set(key, flag === '-c' ? (rest ?? 'true') : fromEnv)
  }
  return out
}
