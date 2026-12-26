// The script files a launcher is handed (`entr ./build.sh`, `tar --to-command=x.sh`, `at -f job`): the tools
// below take a command as an option value or a quoted operand, so the wrapper list does not name it.

import type { Call } from './shellNodes.ts'
import { baseName } from './shellWords.ts'
import { hasShellFlag, isShellFlag } from './wrappers.ts'

const CONTAINERS = new Set(['docker', 'docker-compose', 'nerdctl', 'podman', 'podman-remote'])
const OTHER = new Set([
  'asdf',
  'at',
  'batch',
  'capsh',
  'cgexec',
  'cpulimit',
  'daemonize',
  'dbus-launch',
  'dbus-run-session',
  'distrobox-enter',
  'eatmydata',
  'emacs',
  'entr',
  'expect',
  'fakeroot',
  'faketime',
  'flatpak',
  'flatpak-spawn',
  'gdb',
  'guix',
  'hyperfine',
  'kubectl',
  'lldb',
  'lxc',
  'machinectl',
  'niceload',
  'nq',
  'numactl',
  'perf',
  'prlimit',
  'proot',
  'proxychains4',
  'pueue',
  'run0',
  'runuser',
  'sem',
  'sg',
  'systemd-nspawn',
  'torsocks',
  'ts',
  'tsp',
  'watchexec',
  'xvfb-run',
])
// `flock FILE -c CMD` hands CMD to a shell; the vendored wrapper reads its command only with -c first, so a
// file operand before it leaves the call named `-c`.
const flockShell = (call: Call) =>
  call.name.startsWith('-') || (call.name === 'flock' && hasShellFlag(call.argv, 1))
// Quotes and backslashes vanish as the shell drops them (`gi""t`, `g\it` run git), and `=` and `!` end a word
// (`G=git; $G stash`, an editor's `!git`).
const QUOTING = /['"\\]+/gu
const TOKENS = /[\s;&|()`=!#]+/u
const wordsOf = (text: string) => text.replace(QUOTING, '').split(TOKENS)
// The values an option carries, spaced or `=`-joined, or `-X`-attached for a short one.
const optionValues = (call: Call, long: string[], short: string[] = []) => {
  const words = call.argv.slice(1).map((a) => a.value ?? a.raw)
  return words.flatMap((w, i) => {
    if (long.includes(w) || short.includes(w)) {
      return words[i + 1] === undefined ? [] : [words[i + 1] as string]
    }
    const eq = long.find((l) => w.startsWith(`${l}=`))
    if (eq !== undefined) {
      return [w.slice(eq.length + 1)]
    }
    const attached = short.find((o) => w.startsWith(o) && w.length > o.length)
    return attached === undefined ? [] : [w.slice(attached.length)]
  })
}
// An ssh option that runs a program locally, and sqlite3's dot-commands that run a shell.
const PROGRAM_OPTION = /^(?:proxycommand|localcommand)\b/iu
const SQLITE_SHELL = /^\s*\.(?:shell|system)\b/mu
// ssh only reads its identity and known-hosts files. Only a flat `ssh ...` command is trimmed: in a quoted one
// an `-i` may belong to another program, such as a ProxyCommand.
const FLAT_SSH = /^ssh(?:[ \t]+[\w.,:/@%+~=-]+)*$/u
const SSH_DATA =
  /(?<=[ \t])(?:-i[ \t]*|-o[ \t]*(?:IdentityFile|UserKnownHostsFile|GlobalKnownHostsFile)=)[^ \t]+/giu
const withoutSshData = (text: string) => (FLAT_SSH.test(text) ? text.replace(SSH_DATA, '') : text)
// The text a heredoc or here-string feeds a program's stdin.
const stdinText = (call: Call) =>
  call.redirects.flatMap((r) => {
    if (r.body) {
      return [r.body.text].flat()
    }
    return r.op === '<<<' && r.target ? [r.target.value ?? r.target.raw] : []
  })
// The options that hand a command to the tool: tar's checkpoint action, to-command, compress program and
// info script, rsh and rmt command; rsync's remote shell; man's pager, ssh's ProxyCommand and LocalCommand, a
// shell's rcfile, and the code lua, tclsh and sqlite3's dot-commands read; make's --eval and -E; and an editor's -c / + / --cmd command that starts with `!`.
const handedCommands = (call: Call) => {
  switch (baseName(call.name)) {
    case 'tar':
    case 'bsdtar':
      return optionValues(
        call,
        [
          '--checkpoint-action',
          '--to-command',
          '--use-compress-program',
          '--info-script',
          '--new-volume-script',
          '--rsh-command',
          '--rmt-command',
        ],
        ['-I', '-F'],
      )
    case 'rsync':
      return optionValues(call, ['--rsh'], ['-e']).map(withoutSshData)
    case 'make':
    case 'gmake':
      return optionValues(call, ['--eval'], ['-E'])
    case 'man':
      return optionValues(call, ['--pager'], ['-P'])
    case 'ssh':
      return optionValues(call, [], ['-o']).filter((w) => PROGRAM_OPTION.test(w))
    case 'bash':
    case 'sh':
    case 'zsh':
      return optionValues(call, ['--rcfile', '--init-file'])
    case 'lua':
    case 'luajit':
      return optionValues(call, [], ['-e']).concat(stdinText(call))
    case 'tclsh':
    case 'wish':
      return stdinText(call)
    case 'sqlite3':
      return call.argv
        .map((a) => a.value ?? a.raw)
        .concat(stdinText(call))
        .filter((w) => SQLITE_SHELL.test(w))
    case 'ex':
    case 'less':
    case 'vi':
    case 'view':
    case 'vim':
    case 'nvim':
      return optionValues(call, ['--cmd'], ['-c'])
        .concat(call.argv.map((a) => a.value ?? a.raw).filter((w) => w.startsWith('+')))
        .filter((w) => w.includes('!'))
    default:
      return []
  }
}
// GNU parallel with no command runs each `:::` argument as a command line.
// `parallel sh -c ::: ARG` hands the shell its script at run time, which `askcheck.ts` asks about instead.
const parallelRunsArguments = (call: Call) => {
  const words = call.argv.slice(1).map((a) => a.value ?? a.raw)
  const args = words.findIndex((w) => w.startsWith(':::'))
  return call.name === 'parallel' && args >= 0 && words[args - 1] !== '-c'
}
// `nix develop -c CMD` and `nix shell -c CMD` run CMD in an environment; `nix run nixpkgs#git -- CMD` runs the
// program after the `#`.
const nixRuns = (call: Call) => {
  const words = call.argv.slice(1).map((a) => a.value ?? a.raw)
  return (
    call.name === 'nix' &&
    (words.includes('run') ||
      (words.some((w) => w === 'develop' || w === 'shell') && words.some(isShellFlag)))
  )
}
const carriesWords = (call: Call) =>
  OTHER.has(call.name) || flockShell(call) || parallelRunsArguments(call) || nixRuns(call)
// The script files a launcher is handed (`entr ./build.sh`, `tar --to-command=x.sh`), as the call spells them.
const SCRIPT_NAMED = /^\.{1,2}\/|\.(?:sh|bash|zsh|ksh|dash|fish)$/iu
const SCRIPT_PATH = new RegExp(`/|${SCRIPT_NAMED.source}`, 'iu')
// The job files `at` and `batch` read besides a `<` redirect: an attached `-fFILE` and the file a `cat FILE |`
// producer feeds.
// The files `cat FILE... |` alone feeds a call; none when any other text may be in the pipe.
const cattedFiles = (call: Call, all: readonly Call[]) => {
  const [producer, ...others] = all.filter((k) =>
    k.pipes.some((p) => call.pipes.some((q) => q.id === p.id && q.stage === p.stage + 1)),
  )
  const files = producer?.argv.slice(1).map((a) => a.value) ?? []
  const known = files.every((f): f is string => f !== undefined && !f.startsWith('-'))
  return producer?.name === 'cat' && others.length === 0 && known ? files : []
}
/** Whether what `at` or `batch` reads from its pipe is files discovery reads. */
export const readsJobFiles = (call: Call, all: readonly Call[]) =>
  (call.name === 'at' || call.name === 'batch') && cattedFiles(call, all).length > 0
const ATTACHED_F = /^-f(.+)$/u
const jobFiles = (call: Call, all: readonly Call[]) => {
  if (call.name !== 'at' && call.name !== 'batch') {
    return []
  }
  const attached = call.argv.slice(1).flatMap((a) => {
    const m = ATTACHED_F.exec(a.value ?? a.raw)
    return m?.[1] === undefined ? [] : [m[1]]
  })
  return [...attached, ...cattedFiles(call, all)]
}
export const launcherScripts = (call: Call, all: readonly Call[] = []) => {
  if (CONTAINERS.has(call.name)) {
    return []
  }
  // `at now < job` and `batch < job` read the job from stdin.
  const stdin =
    call.name === 'at' || call.name === 'batch'
      ? call.redirects.flatMap((r) =>
          r.op.startsWith('<') && r.target ? [r.target.value ?? r.target.raw] : [],
        )
      : []
  const words = [
    ...stdin,
    ...handedCommands(call).flatMap(wordsOf),
    ...(carriesWords(call) ? call.argv.slice(1).flatMap((a) => wordsOf(a.value ?? a.raw)) : []),
  ]
  return [...words.filter((w) => SCRIPT_PATH.test(w)), ...jobFiles(call, all)]
}
