// The commands that run another command after their own options (sudo, env, timeout, uv run, ...).
import { LAUNCHERS, MEASURING, NSENTER_LONGS, STRACE_LONGS, XARGS_VALUES } from './wrapperLongs.ts'
export const SHELL_FLAGS = new Set(['-c', '--command'])
export const isShellFlag = (w: string) => SHELL_FLAGS.has(w) || w.startsWith('--command=')
// Whether a `-c CMD` / `--command=CMD` comes before any `--`.
export const hasShellFlag = (words: { value?: string }[], from: number) => {
  const dashes = words.findIndex((w, k) => k >= from && w.value === '--')
  return words.slice(from, dashes < 0 ? undefined : dashes).some((w) => isShellFlag(w.value ?? ''))
}

const SHORT_VALUE = /^-[A-Za-z]$/u
export const ENV_LONGS = [
  '--ignore-environment',
  '--null',
  '--unset',
  '--chdir',
  '--split-string',
  '--debug',
  '--argv0',
  '--block-signal',
  '--default-signal',
  '--ignore-signal',
  '--list-signal-handling',
  '--help',
  '--version',
]
// Commands that run the command after their own options, with the options that take a value, and
// how many words (timeout's duration) sit between those and the command. `sub` is the subcommand that runs it
// (`uv run`, `pnpm exec`); `dashes` means the command follows the first `--` when there is one (`mise exec
// node@20 -- cmd`), the words before it being options and tool names.
export type WrapperSpec = {
  values: string[]
  // `NAME=value` words sit among the options (and after `--`) and set the command's environment (`sudo FOO=1 cmd`).
  assigns?: boolean
  // A lone `-` is an option (`env - cmd` is `env -i cmd`).
  loneDash?: boolean
  // Every long option of the command, when it takes abbreviations (`env --chd`).
  longs?: string[]
  lead?: number
  // The lead word is only there when it is a number (`chrt [PRIORITY] CMD`).
  leadNumeric?: boolean
  sub?: string
  // A second spelling of `sub` (`mise x`).
  alias?: string
  // `-c CMD` / `--command CMD` runs CMD in a shell, so the wrapper has no command words.
  shell?: boolean
  // A first word matching this comes before the options (`setarch x86_64 -R cmd`).
  arch?: RegExp
  // An option among its own that makes it run nothing (`sudo -l`).
  idle?: RegExp
  // With `shell`, the -c may also be spelled as su spells it (`-lc`, `-cCMD`, `--session-command`).
  su?: boolean
  // `workspace NAME` may come before `sub` (`yarn workspace web exec cmd`).
  workspace?: boolean
  dashes?: boolean
  // Tool words (`node@20`) that sit between the options and the command, with no `--` after them.
  tools?: boolean
  // Options that take two words (`bwrap --bind SRC DEST`).
  pairs?: string[]
  // Options that take three words (`bwrap --overlay RWSRC WORKDIR DEST`).
  triples?: string[]
  // Options that name what `lead` would count (`taskset -c LIST cmd` has no mask word).
  leadUnless?: string[]
  // Short-option letters whose value is the next word when they end a cluster (`screen -dmS name`).
  bundles?: string
  // Letters that each take the next word, wherever they sit in a short cluster (`screen -tS title name`).
  each?: string
  // Letters that take an optional argument attached, so they end a short cluster and take no word (`xargs -eI`).
  optional?: string
  // Letters whose cluster takes the next word as an operand unless it starts with `-`, or an `S` is in it.
  session?: string
  // `-c CMD` / `--command CMD` right where the command would start hands CMD to a shell (`flock FILE -c CMD`).
  shellAfter?: boolean
  // The subcommands that run a command, each with the value options it adds (`perf stat`, `perf record`).
  subs?: Record<string, string[]>
  // The command follows the first of these words, and without one there is none (`gdb --args`).
  after?: string[]
}
export const WRAPPERS = new Map<string, WrapperSpec>([
  ...MEASURING,
  ...LAUNCHERS,
  [
    'uv',
    {
      sub: 'run',
      values: [
        '--with',
        '--with-editable',
        '--with-requirements',
        '--python',
        '-p',
        '--project',
        '--directory',
        '--env-file',
        '--extra',
        '--group',
        '--package',
        '--index',
        '--default-index',
        '--index-url',
        '-i',
        '--extra-index-url',
        '--find-links',
        '-f',
        '--no-install-package',
        '--reinstall-package',
        '--upgrade-package',
        '-P',
        '--cache-dir',
        '--config-file',
        '--exclude-newer',
        '--link-mode',
        '-w',
        '--no-extra',
        '--no-group',
        '--only-group',
        '--no-editable-package',
        '--python-platform',
        '--index-strategy',
        '--keyring-provider',
        '--upgrade-group',
        '--resolution',
        '--prerelease',
        '--prerelease-package',
        '--fork-strategy',
        '--exclude-newer-package',
        '--no-sources-package',
        '-C',
        '--config-setting',
        '--config-settings-package',
        '--no-build-isolation-package',
        '--no-build-package',
        '--no-binary-package',
        '--refresh-package',
        '--color',
        '--allow-insecure-host',
        ...['--preview-features', '--preview-feature', '--python-preference', '--python-fetch'],
        ...['--trusted-host', '--max-recursion-depth', '--config-settings'],
      ],
    },
  ],
  ['poetry', { sub: 'run', values: ['-C', '--directory', '-P', '--project'] }],
  [
    'pnpm',
    {
      sub: 'exec',
      values: [
        ...['-C', '--dir', '--filter', '-F', '--filter-prod', '--resume-from', '--env-file'],
        ...['--store-dir', '--state-dir', '--npmrc-auth-file', '--workspace-packages'],
        ...['--registry', '--https-proxy', '--http-proxy', '--no-proxy', '--reporter'],
        ...['--loglevel', '--test-pattern', '--changed-files-ignore-pattern'],
        '--workspace-concurrency',
        ...[
          '--prefix',
          '--store',
          '--userconfig',
          '--cache-dir',
          '--lockfile-dir',
          '--modules-dir',
        ],
        ...['--virtual-store-dir', '--hoist-pattern', '--public-hoist-pattern'],
        ...['--minimum-release-age-exclude', '--trust-policy-exclude'],
      ],
    },
  ],
  ['yarn', { sub: 'exec', values: ['--cwd'], workspace: true }],
  [
    'mise',
    {
      sub: 'exec',
      alias: 'x',
      shell: true,
      dashes: true,
      tools: true,
      values: ['-C', '--cd', '-j', '--jobs', '-E', '--env'],
    },
  ],
  ['direnv', { sub: 'exec', values: [], lead: 1 }],
  ['dotenv', { values: ['-e', '-v', '-c', '-p'] }],
  ['op', { sub: 'run', values: ['--env-file', '--account', '--session', '--cache'] }],
  ['chronic', { values: [] }],
  ['doas', { values: ['-u', '-C'] }],
  [
    'env',
    {
      loneDash: true,
      values: ['-u', '-C', '-S', '-a', '--unset', '--chdir', '--split-string', '--argv0'],
      longs: ENV_LONGS,
    },
  ],
  // fish's `and CMD`, `or CMD` and `not CMD`.
  ['and', { values: [] }],
  ['or', { values: [] }],
  ['not', { values: [] }],
  ['command', { values: [] }],
  ['builtin', { values: [] }],
  ['exec', { values: ['-a'] }],
  ['nohup', { values: [] }],
  ['setsid', { values: [] }],
  ['nice', { values: ['-n', '--adjustment'] }],
  ['ionice', { values: ['-c', '-n', '-p', '--class', '--classdata'] }],
  ['stdbuf', { values: ['-i', '-o', '-e', '--input', '--output', '--error'] }],
  ['time', { values: ['-f', '-o', '--format', '--output'] }],
  ['timeout', { values: ['-s', '-k', '--signal', '--kill-after'], lead: 1 }],
  [
    'xargs',
    {
      values: XARGS_VALUES,
      optional: 'eil',
    },
  ],
  ['watch', { values: ['-n', '--interval', '-q', '--equexit', '-s', '--shotsdir'] }],
  ['busybox', { values: [] }],
  ['unbuffer', { values: [] }],
  [
    'strace',
    {
      values: [
        ...['-o', '-e', '-p', '-s', '-u', '-E', '-P', '-b', '-I', '-a', '-X', '-O', '-S', '-U'],
        ...['--output', '--attach', '--user', '--env', '--trace-path', '--detach-on'],
        ...['--interruptible', '--columns', '--argv0', '--trace', '--signal', '--status'],
        ...['--trace-fds', '--abbrev', '--verbose', '--raw', '--read', '--write', '--kvm'],
        ...[
          '--color',
          '--decode-pids',
          '--inject',
          '--fault',
          '--string-limit',
          '--const-print-style',
        ],
        ...['--summary-syscall-overhead', '--summary-sort-by', '--summary-columns'],
        ...['--syscall-limit', '--stack-trace-frame-limit'],
      ],
    },
  ],
  [
    'ltrace',
    {
      values: [
        ...['-o', '-e', '-p', '-s', '-u', '-n', '-a', '-A', '-D', '-F', '-l', '-w', '-x'],
        ...['--output', '--align', '--indent', '--config', '--library', '--where', '--debug'],
      ],
    },
  ],
  ['valgrind', { values: [] }],
  [
    'unshare',
    {
      values: [
        ...[
          '-R',
          '--root',
          '-w',
          '--wd',
          '-S',
          '--setuid',
          '-G',
          '--setgid',
          '-l',
          '--load-interp',
        ],
        ...['--propagation', '--map-user', '--map-group', '--map-users', '--map-groups'],
        ...['--owner', '--setgroups', '--monotonic', '--boottime'],
      ],
    },
  ],
  ['pkexec', { values: ['--user'] }],
  [
    'setpriv',
    {
      values: [
        ...['--ambient-caps', '--inh-caps', '--bounding-set', '--ruid', '--euid', '--rgid'],
        ...['--egid', '--reuid', '--regid', '--groups', '--securebits', '--pdeathsig'],
        ...['--ptracer', '--selinux-label', '--apparmor-profile', '--landlock-access'],
        ...['--landlock-rule', '--seccomp-filter'],
      ],
    },
  ],
  ['chroot', { values: ['--userspec', '--groups'], lead: 1 }],
  ['taskset', { values: [], lead: 1, leadUnless: ['-p', '--pid'] }],
  [
    'nsenter',
    {
      values: ['-t', '--target', '-S', '--setuid', '-G', '--setgid', '-N', '--net-socket'],
      optional: 'muinpCUTrwW',
    },
  ],
  ['firejail', { values: [] }],
  [
    'bwrap',
    {
      values: [
        '--chdir',
        '--uid',
        '--gid',
        '--hostname',
        '--dev',
        '--proc',
        '--tmpfs',
        '--dir',
        '--mqueue',
        '--remount-ro',
        '--unsetenv',
        '--cap-add',
        '--cap-drop',
        '--seccomp',
        '--lock-file',
        '--sync-fd',
        '--userns',
        '--userns2',
        '--pidns',
        '--exec-label',
        '--file-label',
        '--block-fd',
        '--info-fd',
        '--json-status-fd',
        '--args',
        '--perms',
        '--size',
        '--argv0',
        '--add-seccomp-fd',
        '--userns-block-fd',
        '--overlay-src',
        '--tmp-overlay',
        '--ro-overlay',
      ],
      triples: ['--overlay'],
      pairs: [
        '--bind',
        '--bind-try',
        '--ro-bind',
        '--ro-bind-try',
        '--bind-fd',
        '--ro-bind-fd',
        '--dev-bind',
        '--dev-bind-try',
        '--symlink',
        '--setenv',
        '--file',
        '--bind-data',
        '--ro-bind-data',
        '--chmod',
        '--arg',
      ],
    },
  ],
  ['systemd-inhibit', { values: ['--what', '--who', '--why', '--mode'] }],
  ['toolbox', { sub: 'run', values: ['-c', '--container', '-d', '--distro', '-r', '--release'] }],
  [
    'distrobox',
    {
      sub: 'enter',
      dashes: true,
      lead: 1,
      leadUnless: ['-n', '--name'],
      values: ['-n', '--name', '-a', '--additional-flags'],
    },
  ],
  [
    'podman',
    {
      sub: 'unshare',
      values: [
        '--root',
        '--runroot',
        '--storage-driver',
        '--storage-opt',
        '--log-level',
        '-c',
        ...['--connection', '-H', '--host'],
        ...['--cdi-spec-dir', '--cgroup-manager', '--config', '--conmon', '--events-backend'],
        ...['--hooks-dir', '--imagestore', '--module', '--network-cmd-path', '--out'],
        ...['--network-config-dir', '--runtime', '--runtime-flag', '--ssh', '--tmpdir'],
        ...['--volumepath', '--identity', '--url', '--tls-ca', '--tls-cert', '--tls-key'],
        ...['--cpu-profile', '--memory-profile', '--default-mounts-file', '--registries-conf'],
        ...['--pull-option', '--namespace', '--max-workers', '--db-backend'],
        ...['--network-backend', '--cni-config-dir'],
      ],
    },
  ],
  ['screen', { values: ['-Logfile'], bundles: 'cep', each: 'SsTth', session: 'rRx' }],
  [
    'chrt',
    {
      values: ['-T', '-P', '-D', '--sched-runtime', '--sched-period', '--sched-deadline'],
      lead: 1,
      leadNumeric: true,
    },
  ],
  [
    'flock',
    {
      values: ['-w', '--wait', '--timeout', '-E', '--conflict-exit-code', '--start', '--length'],
      lead: 1,
      shellAfter: true,
    },
  ],
  [
    'systemd-run',
    {
      values: [
        '-p',
        '-u',
        '-E',
        '-M',
        '-H',
        '--property',
        '--unit',
        '--setenv',
        '--slice',
        '--machine',
        '--host',
        '--description',
        '--uid',
        '--gid',
        '--nice',
        '--working-directory',
        '--root-directory',
        '--job-mode',
        '--service-type',
        '--on-active',
        '--on-boot',
        '--on-startup',
        '--on-unit-active',
        '--on-unit-inactive',
        '--on-calendar',
        '--timer-property',
        '--path-property',
        '--socket-property',
        '--expand-environment',
        '--background',
        '--json',
      ],
    },
  ],
])
// Wrappers that read their options with getopt_long, which takes any unique prefix of a long option: `--sig` is
// `--signal`. Their long value options are what an abbreviation may spell. Tools with their own option parser
// (bwrap, the Go and Rust CLIs) take no abbreviation.
const GETOPT_LONG = [
  'sudo',
  'run0',
  'nice',
  'ionice',
  'stdbuf',
  'time',
  'timeout',
  'xargs',
  'unshare',
  'setpriv',
  'chroot',
  'chrt',
  'watch',
  'taskset',
  'nsenter',
  'flock',
  'strace',
  'ltrace',
  'systemd-run',
  'systemd-inhibit',
  'prlimit',
  'numactl',
  'systemd-cat',
  'xvfb-run',
]
const FULL_LONGS = new Map([
  ['strace', STRACE_LONGS],
  ['nsenter', NSENTER_LONGS],
])
for (const name of GETOPT_LONG) {
  const spec = WRAPPERS.get(name)
  if (spec) {
    spec.longs =
      FULL_LONGS.get(name) ??
      [...new Set([...spec.values, ...(spec.leadUnless ?? [])])].filter((v) => v.startsWith('--'))
  }
}
// The one-letter value options of a getopt wrapper end a short cluster that takes the next word (`strace -fo FILE`).
for (const name of [...GETOPT_LONG, 'env', 'doas', 'uv', 'exec', 'pnpm']) {
  const spec = WRAPPERS.get(name)
  if (spec && spec.bundles === undefined) {
    spec.bundles = spec.values
      .filter((v) => SHORT_VALUE.test(v))
      .map((v) => v[1])
      .join('')
  }
}
