import { expect, test } from 'bun:test'
import { isPush, subtreeTakesValue } from '../src/push.ts'
import { calls } from './parse.ts'

const pushes = (c: string) => calls(c).some(isPush)

test('isPush is true for every verb that sends commits', () => {
  for (const c of [
    'git push',
    'git -C /r push origin main',
    'rgit push',
    'rgit -C /r --json push',
    'git-push origin main',
    'git send-pack /r main',
    'git-send-pack /r main',
    'git subtree push --prefix p origin main',
    'git push -o ci.skip origin main',
    'git push -o -n origin main',
    'git push --no-dry-run origin',
    'git push -n --no-dry-run',
    'git push -- -n',
    'git push --dry-run --no-dry origin main',
    'git push -uo -n origin main',
    'git push --push-opt -n origin main',
    'git push --push-option -n origin main',
    'git push --receive-pack -n origin',
    'git push --exec -n origin',
    'git push --repo -n origin',
    'git push --message -n origin',
    'git push -m -n origin',
    'git subtree -q push p',
    'git subtree -P lib push origin main',
    'git subtree --prefix lib push origin main',
    'git subtree --pre lib push origin main',
    'git subtree -qP lib push origin main',
    'git subtree -Plib push origin main',
    'git subtree -qPweb push origin main',
    'git push -oci.skipo origin main',
    'git push --recurse-submodules check origin main',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('isPush is false for a dry run, help or a call that is no push', () => {
  for (const c of [
    'git push -n',
    'git push --dry-run origin main',
    'git push -fn origin main',
    'git push --no-dry-run --dry-run',
    'git push -h',
    'git push --help',
    'git push -fh',
    'git send-pack -n /r main',
    'git subtree push --dry-run p',
    'git-push -n',
    'rgit land',
    'rgit release v1.0.0',
    'rgit diff',
    'rgit push --dry-run',
    'git commit --push',
    'git pull',
    'echo git push',
    'git subtree pull p',
  ]) {
    expect([c, pushes(c)]).toEqual([c, false])
  }
})

test('subtreeTakesValue names the options of git subtree that take a value', () => {
  for (const [v, want] of [
    ['-P', true],
    ['-qP', true],
    ['--prefix', true],
    ['--pre', true],
    ['-Plib', false],
    ['--prefix=lib', false],
    ['-q', false],
    ['lib', false],
  ] as const) {
    expect([v, subtreeTakesValue(v)]).toEqual([v, want])
  }
})

test('pnpm takes a value letter at the end of a short cluster', () => {
  for (const c of [
    'pnpm exec -rC . git push',
    'pnpm -yC . exec git push',
    'pnpm -rF x exec git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('env -S text is read by env itself: its options, escapes and variables', () => {
  for (const c of [
    'env -S "-u" X git push',
    'env -S"-u" X git push',
    'env --split-string=-u X git push',
    'env -S "-C" / git push',
    'env -S "--unset" X git push',
    "env -S 'git\\_push'",
    'env -S \'"git"\\_push\'',
    `X=git env -S '\${X} push'`,
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(pushes('env -S echo git push --force')).toBe(false)
  expect(pushes("env -S 'echo a\\\\_git push'")).toBe(false)
})

test('chrt takes a -- after its priority', () => {
  for (const c of ['chrt -b 0 -- git push', 'chrt -o 0 -- git push', 'chrt -b -- 0 -- git push']) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('pnpm WORD and bun run WORD run WORD from PATH when no script has that name', () => {
  for (const c of [
    'pnpm git push --force origin main',
    'pnpm -s git push',
    'pnpm --filter x git push',
    'bun run git push --force origin main',
    'bun run --cwd /tmp git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(pushes('pnpm install git push')).toBe(false)
})

test('uv and pnpm options that take a value', () => {
  for (const c of [
    'uv run --preview-features x git push',
    'uv run --preview-feature x git push',
    'uv run --trusted-host x git push',
    'uv run --max-recursion-depth 1 git push',
    'uv run --config-settings k=v git push',
    'uv --python-preference system run git push',
    'uv --python-fetch manual run git push',
    ...[
      '--prefix',
      '--store',
      '--userconfig',
      '--cache-dir',
      '--lockfile-dir',
      '--modules-dir',
    ].map((o) => `pnpm exec ${o} x git push`),
    ...['--virtual-store-dir', '--hoist-pattern', '--public-hoist-pattern'].map(
      (o) => `pnpm exec ${o} x git push`,
    ),
    'pnpm exec --minimum-release-age-exclude x git push',
    'pnpm --trust-policy-exclude x exec git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('an optional-argument letter ends a short cluster and takes no word', () => {
  for (const c of [
    'xargs -eI git push',
    'xargs -iP git push',
    'nsenter -t 1 -uS git push',
    'nsenter -ut git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('screen takes a session name once, and R takes its operand as soon as it is read', () => {
  for (const c of [
    'screen -S a -R git push',
    'screen -S a -dR git push',
    'screen -S a -m -R git push',
    'screen -R a -S git push',
    'screen -R a -R git push',
    'screen -S a -S git push',
    'screen -dmS a -S git push',
    'screen -Dm -SS a git push',
    'screen -Rp 0 name git push',
    'screen -Re x name git push',
    'screen -Rpt name git push',
    'screen -RcS name git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('sudo skips NAME=value words and env reads a lone - as -i', () => {
  for (const c of [
    'sudo FOO=1 git push',
    'sudo -u root -- FOO=1 git push',
    'env - git push',
    'env - A=1 git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
})

test('git value options, and aliases from git config, GIT_CONFIG_* and --config-env', () => {
  for (const c of [
    'git --attr-source HEAD push',
    'git --shallow-file f push',
    'git config alias.p push; git p',
    'git config --global alias.P push && git p',
    'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=alias.p GIT_CONFIG_VALUE_0=push git p',
    'P=push git --config-env=alias.p=P p',
    'P=push git --config-env alias.p=P p',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(pushes('git config alias.p log; git p')).toBe(false)
})

test('parallel skips its value options, and runners hand a known variable on as its value', () => {
  for (const c of [
    'parallel --jobs 4 git push ::: x',
    'parallel -j 4 -a f git push',
    'v=push; find . -maxdepth 0 -exec git $v \\;',
    'v=push; git bisect run git $v',
    'v=push; npx git $v',
    'v=push; parallel git $v ::: x',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(pushes('parallel -j 4 ::: git push')).toBe(false)
})

test('more shell flags and wrappers hand their command on', () => {
  for (const c of [
    "fish --command 'git push'",
    "fish --command='git push'",
    "fish -C 'git push'",
    "fish --init-cmd 'git push'",
    "fish -C x -c 'git push'",
    "zsh --emulate sh -c 'git push'",
    "rbash -c 'git push'",
    "su --session-command 'git push'",
    'run0 -u bob --setenv=A=1 git push',
    'runuser -u bob -- git push',
    'ssh-agent -t 5 git push',
    'sshpass -p x git push',
    'nix develop -c git push',
    'nix shell nixpkgs#git --command git push',
    'flatpak-spawn --host --env=A=1 git push',
  ]) {
    expect([c, pushes(c)]).toEqual([c, true])
  }
  expect(pushes('nix build .')).toBe(false)
})
