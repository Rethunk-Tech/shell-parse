import { expect, test } from 'bun:test'
import { DYN } from '../src/shellNodes.ts'
import { argWriteWords, writeTexts } from '../src/writes.ts'
import { calls } from './parse.ts'

const argv = (command: string) =>
  calls(command).map((c) => c.argv.map((w) => w.text.replaceAll(DYN, '?')).join(' '))

test('find -execdir and -okdir run in a directory no one can name', () => {
  const cwd = (c: string) => calls(c).find((x) => x.name === 'touch')?.cwd
  expect(cwd('find /a -execdir touch b \\;')).toBeUndefined()
  expect(cwd('find /a -okdir touch b \\;')).toBeUndefined()
  expect(cwd('find /a -exec touch b \\;')).toBe('/s')
})

test('find -delete writes under its starting points', () => {
  const written = (c: string) => calls(c).flatMap((x) => writeTexts(x))
  expect(written('find a /b -name x -delete')).toEqual(['a', '/b'])
  expect(written('find -delete')).toEqual(['.'])
  expect(written('find -H -L -P a -delete')).toEqual(['a'])
  expect(written('find -files0-from f -delete')).toEqual([DYN])
})

test('find -exec of a writer of {} writes under its starting points', () => {
  const written = (cmd: string) =>
    calls(cmd)
      .filter((c) => c.name === 'find')
      .flatMap((c) => argWriteWords(c).map((w) => w.text))
  expect(written('find a /b -name x -exec rm {} +')).toEqual(['a', '/b'])
  expect(written('find -execdir sed -i s/a/b/ {} \\;')).toEqual(['.'])
  expect(written('find -files0-from f -exec rm {} +')).toEqual([DYN])
  expect(written('find a -exec grep x {} +')).toEqual([])
  expect(written('find a -print')).toEqual([])
})

test('su and runuser read -c in a cluster, attached, and by long name', () => {
  for (const c of [
    "su -lc 'git push' root",
    "su -c'git push'",
    "su --session-com='git push' root",
    "runuser -lc 'git push' root",
    "runuser -c'git push' root",
    "runuser --session-command 'git push' root",
  ]) {
    expect([c, argv(c).includes('git push'), argv(c).length]).toEqual([c, true, 2])
  }
  // A letter that takes a value ends the cluster: the `c` after it is that value.
  expect(argv("su -sc 'x y'")).toHaveLength(1)
  expect(argv('runuser -lu bob git push')).toContain('git push')
})

test('env records the assignments after -- and runs the word past them', () => {
  const [call] = calls('env -- A=1 git push')
  expect([call?.name, call?.env.get('A')]).toEqual(['git', '1'])
})

test('script reads an attached -c command and the words after --', () => {
  expect(argv("script -qc'git push' /dev/null")).toContain('git push')
  expect(argv('script -q /dev/null -- git push')).toContain('git push')
  // `-O` takes the rest of its word.
  expect(argv("script -Oc 'git push'")).toHaveLength(1)
})

test('fd ends a cluster at a value letter and runs every -x group', () => {
  for (const c of ['fd -tx rm /usr', 'fd -ex rm /usr']) {
    expect([c, argv(c).length]).toEqual([c, 1])
  }
  expect(argv("fd a -x git push ';' -X git pull")).toEqual(
    expect.arrayContaining(['git push', 'git pull']),
  )
  expect(argv('fd a -Hxrm')).toContain('rm')
})

test('tmux reads each command of its line, with that command own flags', () => {
  for (const c of [
    "tmux ls \\; new-window 'git push'",
    "tmux send-keys -l 'git push' \\; kill-server",
    'tmux new-session -d git push',
    "tmux -L s display-popup -E -w 80% 'git push'",
    "tmux pipe-pane -t 1 -o 'git push'",
    'tmux if-shell true "new-window \'git push\'"',
    "tmux -c 'git push'",
    'tmux run-shell -C "new-window \'git push\'"',
  ]) {
    expect([c, argv(c).filter((a) => a === 'git push')]).toEqual([c, ['git push']])
  }
  expect(argv('tmux new -d git push -f origin main')).toContain('git push -f origin main')
})

test('npm, pnpm and bun exec forms run their command', () => {
  for (const c of [
    "npm -w a exec -c 'git push'",
    'npm --loglevel silent x -- git push',
    "pnpm -rc exec 'git push'",
    "pnpm -c exec 'git push'",
    "bun exec 'git push'",
    'bun x git push',
  ]) {
    expect([c, argv(c).includes('git push')]).toEqual([c, true])
  }
})

test('shell, ssh, fish, perf, git, hyperfine and gate options are read as the program reads them', () => {
  for (const c of [
    "bash -oc pipefail 'git push'",
    "bash -oo pipefail errexit -c 'git push'",
    "bash +c 'git push'",
    'ssh localhost -p 22 git push',
    'ssh localhost <<E\ngit push\nE',
    "fish -c'git push'",
    "fish -c 'true; and git push'",
    'perf record --switch-output git push',
    'git for-each-repo --config=x push',
    "hyperfine -p'git push' ls",
    "hyperfine -iw 3 'git push'",
  ]) {
    expect([c, argv(c).includes('git push')]).toEqual([c, true])
  }
  expect(argv('gate limits')).toEqual(['gate limits'])
})

test('sudo -l and -e run nothing, and -e writes its files', () => {
  expect(argv('sudo -l git push')).toEqual(['sudo -l git push'])
  expect(calls('sudo -e -u bob /etc/x').flatMap((c) => writeTexts(c))).toEqual(['/etc/x'])
  expect(argv('sudo -E git push')).toEqual(['git push'])
})

test('launchers hand on the command past their own options', () => {
  for (const c of [
    'setarch x86_64 -R git push',
    'setarch -R git push',
    'linux32 git push',
    'fakeroot -s f git push',
    'dbus-run-session --config-file f -- git push',
    'systemd-cat -t x git push',
    'gamemoderun git push',
    'mangohud --dlsym git push',
    'gosu bob git push',
    'xvfb-run -a -n 5 git push',
    'torsocks -u bob git push',
    'proxychains4 -q -f c git push',
    'tini -g -e 143 -- git push',
  ]) {
    expect([c, argv(c)]).toEqual([c, ['git push']])
  }
})

test('command -v among any of its options looks a command up and runs nothing', () => {
  for (const c of ['command -pv ls /tmp', 'command -p -v ls /tmp', 'command -V ls']) {
    expect([c, argv(c).some((a) => a.startsWith('ls'))]).toEqual([c, false])
  }
  expect(argv('command -p git push')).toContain('git push')
  expect(argv('command -- ls -v')).toContain('ls -v')
})

test('rg --pre and --hostname-bin and bat --pager run their value', () => {
  const names = (cmd: string) => calls(cmd).map((c) => c.name)
  expect(names('rg --pre ./x.sh foo')).toContain('x.sh')
  expect(names('rg --hostname-bin=./h foo')).toContain('h')
  expect(names('rg --pre-glob ./x foo')).toEqual(['rg'])
  // A pattern after -e is no option, even one spelled -e itself.
  expect(names("rg -e '--pre=./x.sh' --regexp --pre foo")).toEqual(['rg'])
  expect(names('rg -e -e --pre ./x.sh foo')).toContain('x.sh')
  expect(names('bat --pager "git push" f')).toContain('git')
})
