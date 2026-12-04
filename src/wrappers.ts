// The commands that run another command after their own options (sudo, env, timeout, uv run, ...). No engine imports.
export const SHELL_FLAGS = new Set(['-c', '--command'])
// Whether a `-c CMD` / `--command=CMD` comes before any `--`.
export const hasShellFlag = (words: { value?: string }[], from: number) => {
  const dashes = words.findIndex((w, k) => k >= from && w.value === '--')
  return words
    .slice(from, dashes < 0 ? undefined : dashes)
    .some((w) => SHELL_FLAGS.has(w.value ?? '') || (w.value ?? '').startsWith('--command='))
}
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
export interface WrapperSpec {
  values: string[]
  // Every long option of the command, when it takes abbreviations (`env --chd`).
  longs?: string[]
  lead?: number
  sub?: string
  // A second spelling of `sub` (`mise x`).
  alias?: string
  // `-c CMD` / `--command CMD` runs CMD in a shell, so the wrapper has no command words.
  shell?: boolean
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
  // Letters whose cluster takes the next word as an operand unless it starts with `-`.
  session?: string
  // `-c CMD` / `--command CMD` right where the command would start hands CMD to a shell (`flock FILE -c CMD`).
  shellAfter?: boolean
}
export const WRAPPERS = new Map<string, WrapperSpec>([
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
        '--script',
      ],
    },
  ],
  ['poetry', { sub: 'run', values: ['-C', '--directory', '-P', '--project'] }],
  ['pnpm', { sub: 'exec', values: ['-C', '--dir', '--filter', '-F'] }],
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
  [
    'sudo',
    {
      values: [
        '-R',
        '--chroot',
        '-u',
        '-g',
        '-h',
        '-p',
        '-C',
        '-D',
        '-r',
        '-t',
        '-U',
        '-T',
        '--user',
        '--group',
        '--host',
        '--prompt',
        '--close-from',
        '--chdir',
        '--role',
        '--type',
        '--other-user',
        '--command-timeout',
      ],
    },
  ],
  ['doas', { values: ['-u', '-C'] }],
  [
    'env',
    {
      values: ['-u', '-C', '-S', '--unset', '--chdir', '--split-string'],
      longs: ENV_LONGS,
    },
  ],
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
      values: [
        '-I',
        '-n',
        '-P',
        '-d',
        '-L',
        '-s',
        '-a',
        '-E',
        '--delimiter',
        '--max-args',
        '--max-procs',
        '--max-chars',
        '--arg-file',
        '--process-slot-var',
      ],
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
  ['unshare', { values: [] }],
  ['pkexec', { values: ['--user'] }],
  ['setpriv', { values: [] }],
  ['chroot', { values: [], lead: 1 }],
  ['taskset', { values: [], lead: 1, leadUnless: ['-p', '--pid'] }],
  [
    'nsenter',
    {
      values: [
        '-t',
        '--target',
        '-S',
        '--setuid',
        '-G',
        '--setgid',
        '-W',
        '--wdns',
        '-N',
        '--net-socket',
      ],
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
        ...['--pull-option', '--namespace'],
      ],
    },
  ],
  ['screen', { values: ['-Logfile'], bundles: 'ScehpstT', session: 'rRx' }],
  ['chrt', { values: [], lead: 1 }],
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
const STRACE_LONGS = [
  '--abbrev',
  '--absolute-timestamps',
  '--always-show-pid',
  '--arg-names',
  '--argv0',
  '--attach',
  '--color',
  '--columns',
  '--const-print-style',
  '--daemonize',
  '--debug',
  '--decode-fds',
  '--decode-pids',
  '--detach-on',
  '--env',
  '--failed-only',
  '--fault',
  '--follow-forks',
  '--help',
  '--inject',
  '--instruction-pointer',
  '--interruptible',
  '--kill-on-exit',
  '--kvm',
  '--namespace',
  '--no-abbrev',
  '--output',
  '--output-append-mode',
  '--output-separately',
  '--quiet',
  '--raw',
  '--read',
  '--relative-timestamps',
  '--seccomp-bpf',
  '--secontext',
  '--signal',
  '--stack-trace',
  '--stack-trace-frame-limit',
  '--status',
  '--string-limit',
  '--strings-in-hex',
  '--successful-only',
  '--summary',
  '--summary-columns',
  '--summary-only',
  '--summary-sort-by',
  '--summary-syscall-overhead',
  '--summary-wall-clock',
  '--syscall-limit',
  '--syscall-number',
  '--syscall-times',
  '--tips',
  '--trace',
  '--trace-fds',
  '--trace-path',
  '--user',
  '--verbose',
  '--version',
  '--write',
]
const NSENTER_LONGS = [
  '--all',
  '--cgroup',
  '--env',
  '--help',
  '--ipc',
  '--join-cgroup',
  '--keep-caps',
  '--mount',
  '--net',
  '--net-socket',
  '--no-fork',
  '--pid',
  '--preserve-credentials',
  '--root',
  '--setgid',
  '--setuid',
  '--target',
  '--time',
  '--user',
  '--user-parent',
  '--uts',
  '--version',
  '--wd',
  '--wdns',
]
const GETOPT_LONG = [
  'sudo',
  'nice',
  'ionice',
  'stdbuf',
  'time',
  'timeout',
  'xargs',
  'watch',
  'taskset',
  'nsenter',
  'flock',
  'strace',
  'ltrace',
  'systemd-run',
  'systemd-inhibit',
]
// Every long option of a wrapper where a boolean one is an exact prefix of a valued one (`--stack-trace` and
// `--stack-trace-frame-limit`), so the valued options alone would resolve it to the longer name.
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
for (const name of [...GETOPT_LONG, 'env', 'doas']) {
  const spec = WRAPPERS.get(name)
  if (spec && spec.bundles === undefined) {
    spec.bundles = spec.values.filter((v) => /^-[A-Za-z]$/u.test(v)).map((v) => v[1]).join('')
  }
}
