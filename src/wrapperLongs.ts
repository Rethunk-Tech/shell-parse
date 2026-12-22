// Every long option of su, runuser, and of the wrappers where a boolean one is an exact prefix of a valued one, so the valued
// options alone would resolve it to the longer name (`strace --stack-trace` vs `--stack-trace-frame-limit`).
import type { WrapperSpec } from './wrappers.ts'

export const STRACE_LONGS = [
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
export const NSENTER_LONGS = [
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
// xargs's options that take a value.
export const XARGS_VALUES = [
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
]
const words = (list: string) => list.split(' ')
// sudo's list and edit modes, alone or after switches.
export const SUDO_IDLE = /^(?:-[ABEHKNPSbiknsv]*[le][A-Za-z]*|--list|--edit)$/u
// su's and runuser's long options.
export const SU_LONGS = words(
  '--command --session-command --fast --group --supp-group --login --preserve-environment --pty --no-pty --shell --user --whitelist-environment --help --version',
)
// The measuring and limiting tools that run the command after their own words.
export const MEASURING: [string, WrapperSpec][] = [
  [
    'perf',
    {
      values: ['--debug', '--buildid-dir', '--debugfs-dir'],
      // Takes its value attached only, and prefixes a valued option.
      longs: ['--switch-output'],
      subs: {
        stat: words(
          '-b --bpf-prog -C --cpu -D --delay -e --event -G --cgroup -I --interval-print -M --metrics -o --output -p --pid -r --repeat -t --tid -x --field-separator --bpf-attr-map --control --cputype --filter --for-each-cgroup --interval-count --log-fd --pfm-events --pmu-filter --post --pre --td-level --timeout --tpebs-mode',
        ),
        record: words(
          '-c --count -C --cpu -D --delay -e --event -F --freq -G --cgroup -j --branch-filter -k --clockid -m --mmap-pages -o --output -p --pid -r --realtime -t --tid -u --uid --affinity --call-graph --control --filter --max-size --mmap-flush --num-thread-synthesize --off-cpu-thresh --pfm-events --proc-map-timeout --setup-filter --switch-max-files --switch-output-event --synth --vmlinux',
        ),
      },
    },
  ],
  // A resource option takes its limit attached (`--as=N`, `-vN`), never as the next word.
  ['prlimit', { values: ['-p', '--pid', '-o', '--output'], optional: 'cdefilmnqrstuvxy' }],
  [
    'numactl',
    {
      values: words(
        '-i --interleave -w --weighted-interleave -p --preferred -P --preferred-many -C --physcpubind -N --cpunodebind -c --cpubind -m --membind -S --shm -f --file -o --offset -L --length -M --shmmode -I --shmid',
      ),
    },
  ],
  ['gdb', { values: [], after: ['--args', '-args', '--no-escape-args', '-no-escape-args'] }],
  ['faketime', { values: ['-p', '--date-prog'], lead: 1 }],
  ['eatmydata', { values: [] }],
]

const ARCH =
  /^(?:x86_64|i[3-6]86|athlon|uname26|linux(?:32|64)|(?:arm|aarch64|ppc|sparc|mips|s390|parisc|ia64|alpha|riscv|loongarch)\w*)$/u
// Programs that start a command as another user, in another environment or under an agent.
export const LAUNCHERS: [string, WrapperSpec][] = [
  ['setarch', { values: ['-p', '--pid'], arch: ARCH }],
  ['linux32', { values: ['-p', '--pid'] }],
  ['linux64', { values: ['-p', '--pid'] }],
  ['i386', { values: ['-p', '--pid'] }],
  ['fakeroot', { values: ['-l', '--lib', '--faked', '-s', '-i', '-b'] }],
  ['dbus-run-session', { values: ['--config-file', '--dbus-daemon'] }],
  [
    'systemd-cat',
    {
      values: words('-t --identifier -p --priority --stderr-priority --level-prefix --namespace'),
    },
  ],
  ['gamemoderun', { values: [] }],
  ['mangohud', { values: [] }],
  // `gosu USER CMD` takes no options.
  ['gosu', { values: [], lead: 1 }],
  [
    'xvfb-run',
    {
      values: words(
        '-e --error-file -f --auth-file -n --server-num -p --xauth-protocol -s --server-args -w --wait',
      ),
    },
  ],
  ['torsocks', { values: words('-u --user -p --pass -a --address -P --port') }],
  ['proxychains', { values: ['-f'] }],
  ['proxychains4', { values: ['-f'] }],
  ['tini', { values: ['-e', '-p'] }],
  [
    'run0',
    {
      values: [
        ...['-u', '-g', '-D', '--user', '--group', '--chdir', '--machine', '--unit', '--property'],
        ...['--description', '--slice', '--nice', '--setenv', '--background', '--area'],
        ...['--shell-prompt-prefix', '--lightweight'],
      ],
    },
  ],
  [
    'runuser',
    {
      shell: true,
      su: true,
      values: [
        ...['-u', '-g', '-G', '-w', '-s', '-c', '--user', '--group', '--supp-group', '--shell'],
        ...['--command', '--session-command', '--whitelist-environment'],
      ],
      bundles: 'ugGwsc',
      longs: SU_LONGS,
    },
  ],
  ['ssh-agent', { values: ['-a', '-E', '-O', '-P', '-t'] }],
  ['sshpass', { values: ['-f', '-d', '-p', '-P'] }],
  // `nix develop -c CMD` and `nix shell -c CMD` run CMD.
  ['nix', { values: [], after: ['-c', '--command'] }],
  ['flatpak-spawn', { values: ['--env', '--unset-env', '--directory', '--forward-fd'] }],
  [
    'sudo',
    {
      assigns: true,
      // -l lists and -e edits files: neither runs its words.
      idle: SUDO_IDLE,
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
]
