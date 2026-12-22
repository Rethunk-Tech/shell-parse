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
        trace: words(
          '-e --expr --event --filter -D --delay -o --output -p --pid -t --tid -u --uid -G --cgroup --filter-pids -m --mmap-pages -C --cpu --duration -i --input --summary-mode --call-graph --max-events --switch-on --switch-off --max-stack --min-stack --proc-map-timeout --max-summary',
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
  ['rtk', { values: [] }],
  ['mutter', { values: [], after: ['--'] }],
  ['gamescope', { values: [], after: ['--'] }],
  ['cage', { values: ['-m'] }],
  [
    'ip',
    {
      sub: 'exec',
      via: ['netns'],
      values: ['-n', '-netns', '--netns', '-f', '-family', '--family', '-rc', '-rcvbuf'],
      lead: 1,
      leadUnless: ['-a', '-all', '--all'],
    },
  ],
  [
    'pasta',
    {
      values: [
        ...['-l', '-c', '-I', '-F', '-p', '-P', '-m', '-a', '-n', '-M', '-g', '-i', '-o', '-D'],
        ...['-S', '-H', '-t', '-u', '-T', '-U', '--stats', '--log-file', '--log-size', '--runas'],
        ...['--conf-path', '--ns-ifname', '--fd', '--pcap', '--pid', '--mtu', '--address'],
        ...['--netmask', '--mac-addr', '--gateway', '--interface', '--outbound', '--outbound-if4'],
        ...['--outbound-if6', '--dns', '--search', '--hostname', '--fqdn', '--dhcp-opt'],
        ...['--dhcp-boot', '--dhcpv6-opt', '--map-host-loopback', '--map-guest-addr'],
        ...['--dns-forward', '--dns-host', '--tcp-ports', '--udp-ports', '--tcp-ns', '--udp-ns'],
        ...['--userns', '--netns', '--ns-mac-addr'],
      ],
    },
  ],
]

// The options of `uv run` and `uv tool run` (`uvx`) that take a value.
export const UV_VALUES = [
  ...words('--with --with-editable --with-requirements --python -p --project --directory'),
  ...words('--env-file --extra --group --package --index --default-index --index-url -i'),
  ...words('--extra-index-url --find-links -f --no-install-package --reinstall-package'),
  ...words('--upgrade-package -P --cache-dir --config-file --exclude-newer --link-mode -w'),
  ...words('--no-extra --no-group --only-group --no-editable-package --python-platform'),
  ...words('--index-strategy --keyring-provider --upgrade-group --resolution --prerelease'),
  ...words('--prerelease-package --fork-strategy --exclude-newer-package --no-sources-package'),
  ...words('-C --config-setting --config-settings-package --no-build-isolation-package'),
  ...words('--no-build-package --no-binary-package --refresh-package --color'),
  ...words('--allow-insecure-host --preview-features --preview-feature --python-preference'),
  ...words('--python-fetch --trusted-host --max-recursion-depth --config-settings'),
  // `uv tool run` only.
  ...words('--from -c --constraints --overrides -b --build-constraints --torch-backend'),
  '--tls-ca-store',
]
// Programs that run the command after their own words, in a project's or a tool manager's environment.
const RUNNERS: [string, WrapperSpec][] = [
  ['cross-env', { values: [], assigns: true }],
  [
    'dotenvx',
    {
      sub: 'run',
      // `--` closes the variadic `-f` and `--ignore`.
      dashes: true,
      values: words(
        '-f --file --env-file -fk --keys-file --env-keys-file -e --env --convention --token -l --log-level',
      ),
    },
  ],
  [
    'doppler',
    {
      sub: 'run',
      values: words(
        '-p --project -c --config --command --preserve-env --name-transformer --dynamic-ttl --fallback --passphrase --mount --format --mount-format --mount-template --mount-max-reads --only-secrets',
      ),
    },
  ],
  [
    'infisical',
    {
      sub: 'run',
      values: words(
        '--token --projectId -e --env --watch-interval -c --command -t --tags --path --project-config-dir -l --log-level',
      ),
    },
  ],
  [
    'aws-vault',
    { sub: 'exec', lead: 1, again: true, values: words('-d --duration --region -t --mfa-token') },
  ],
  ['pyenv', { sub: 'exec', values: [] }],
  ['rbenv', { sub: 'exec', values: [] }],
  ['asdf', { sub: 'exec', values: [] }],
  ['volta', { sub: 'run', values: words('--node --npm --yarn --env') }],
  [
    'fnm',
    {
      sub: 'exec',
      values: words(
        '--using --node-dist-mirror --fnm-dir --log-level --arch --version-file-strategy',
      ),
    },
  ],
  ['corepack', { values: [] }],
  ['conda', { sub: 'run', values: words('-n --name -p --prefix --cwd') }],
  [
    'micromamba',
    {
      sub: 'run',
      values: words('-n --name -p --prefix -r --root-prefix --cwd -a --attach -e --env --label'),
    },
  ],
  [
    'pixi',
    {
      sub: 'run',
      values: words(
        '-e --environment -p --platform -m --manifest-path -w --workspace -s --script --config-file --auth-file --concurrent-downloads --concurrent-solves --pinning-strategy --pypi-keyring-provider --tls-root-certs',
      ),
    },
  ],
  ['pipenv', { sub: 'run', values: words('--python --pypi-mirror') }],
  [
    'pdm',
    {
      sub: 'run',
      values: words(
        '-c --config --pep582 -p --project -k --skip --venv --env --env-file --working-dir',
      ),
    },
  ],
  ['hatch', { sub: 'run', values: words('-e --env -p --project --data-dir --cache-dir --config') }],
  ['bundle', { sub: 'exec', values: [] }],
  ['uvx', { values: UV_VALUES }],
  ['cpulimit', { values: words('-p --pid -e --exe -l --limit') }],
  ['caffeinate', { values: ['-t', '-w'] }],
  ['arch', { values: ['-arch', '-d', '-e'] }],
  [
    'watchexec',
    {
      values: words(
        '--completions --delay-run -E --env --socket --shell --stop-signal --stop-timeout --timeout --workdir --wrap-process -d --debounce --emit-events-to --initial-events --map-signal -o --on-busy-update -s --signal -e --exts -f --filter --filter-file -j --filter-prog --fs-events -i --ignore --ignore-file --project-origin -w --watch -W --watch-non-recursive -F --watch-file --color',
      ),
    },
  ],
  ['entr', { values: [] }],
]

const ARCH =
  /^(?:x86_64|i[3-6]86|athlon|uname26|linux(?:32|64)|(?:arm|aarch64|ppc|sparc|mips|s390|parisc|ia64|alpha|riscv|loongarch)\w*)$/u
// Programs that start a command as another user, in another environment or under an agent.
export const LAUNCHERS: [string, WrapperSpec][] = [
  ...RUNNERS,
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
