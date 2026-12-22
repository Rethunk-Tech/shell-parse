import { expect, test } from 'bun:test'
import { calls } from './parse.ts'

const argv = (command: string) => calls(command).map((c) => c.argv.map((w) => w.text).join(' '))

const RUNNERS: [string, string][] = [
  ['cross-env A=rm B=1 git push', 'git push'],
  ['dotenvx run -f rm -- git push', 'git push'],
  ['dotenvx run -e A=1 -- git push', 'git push'],
  ['doppler run -p rm -c prd -- git push', 'git push'],
  ["doppler run --config rm --command 'git push'", 'git push'],
  ["infisical run --env rm --command 'git push'", 'git push'],
  ['infisical run -e rm -- git push', 'git push'],
  ['aws-vault exec -d rm prod -- git push', 'git push'],
  ['aws-vault exec prod --region rm -- git push', 'git push'],
  ['aws-vault exec prod git push', 'git push'],
  ['pyenv exec -N git push', 'git push'],
  ['rbenv exec git push', 'git push'],
  ['asdf exec git push', 'git push'],
  ['volta run --node rm --env A=rm git push', 'git push'],
  ['fnm exec --using rm -- git push', 'git push'],
  ['corepack pnpm git push', 'pnpm git push'],
  ['conda run -n rm --cwd rm git push', 'git push'],
  ['micromamba run -p rm -e A=rm git push', 'git push'],
  ['pixi run -e rm --manifest-path rm git push', 'git push'],
  ['pixi run lint', 'lint'],
  ['pipenv --python rm run git push', 'git push'],
  ['pdm run -p rm --env-file rm git push', 'git push'],
  ['hatch -e rm run git push', 'git push'],
  ['hatch run default:git push', 'git push'],
  ['bundle exec --gemfile=rm git push', 'git push'],
  ['uvx --from rm -p rm git push', 'git push'],
  ['uv tool run --with rm --from rm git push', 'git push'],
  ['cpulimit -l 50 -e rm git push', 'git push'],
  ['cpulimit -il rm git push', 'git push'],
  ['cpulimit --lim rm git push', 'git push'],
  ["sg rm -c 'git push'", 'git push'],
  ["sg - rm 'git push'", 'git push'],
  ['caffeinate -i -t rm git push', 'git push'],
  ['arch -arch rm -e A=1 git push', 'git push'],
  ["capsh --user=rm -- -c 'git push'", 'git push'],
  ['watchexec -w rm --signal rm -- git push', 'git push'],
  ["watchexec -e rm 'git push; true'", 'git push'],
  ['watchexec -n -w rm git push', 'git push'],
  ['entr git push', 'git push'],
  ["entr -rs 'git push'", 'git push'],
  ['perf trace -o rm -p 1 -- git push', 'git push'],
  ['dotenv -f rm run --override git push', 'git push'],
  ['dotenv -f rm run -- git push', 'git push'],
  ["pnpm -C rm dlx --package rm -c 'git push'", 'git push'],
  ['yarn workspaces foreach -j rm --from rm exec git push', 'git push'],
]

test('each launcher runs the command past its own options', () => {
  for (const [command, inner] of RUNNERS) {
    const found = argv(command)
    expect([command, found.includes(inner), found.some((a) => a.split(' ')[0] === 'rm')]).toEqual([
      command,
      true,
      false,
    ])
  }
})

const STRINGS: [string, string][] = [
  ["csh -f -c 'git push' rm", 'git push'],
  ["tcsh -fc 'git push'", 'git push'],
  ["nu -I rm -c 'git push'", 'git push'],
  ["nu --commands='git push'", 'git push'],
  ['pwsh -WorkingDirectory rm -c git push', 'git push'],
  ["pwsh -NoProfile -Command 'git push'", 'git push'],
  ["pwsh -cwa 'git push' rm", 'git push'],
  ["concurrently -n rm --kill-signal rm 'git pull' 'git push'", 'git push'],
  ["concurrently -k 'git push' -p rm", 'git push'],
  ["concurrently -P 'git push' -- rm", 'git push'],
]

test('a shell or tool given a command string runs it', () => {
  for (const [command, inner] of STRINGS) {
    const found = argv(command)
    expect([command, found.includes(inner), found.some((a) => a.split(' ')[0] === 'rm')]).toEqual([
      command,
      true,
      false,
    ])
  }
})

test('a tmux word ending in an escaped ; ends that tmux command', () => {
  for (const c of [
    'tmux new -d git push\\; kill-server',
    "tmux new 'git push;' send-keys x",
    'tmux ls\\; new-window git push',
  ]) {
    expect([c, argv(c).filter((a) => a === 'git push')]).toEqual([c, ['git push']])
  }
  // `\\\\;` reaches tmux as `\;`, a literal semicolon.
  expect(argv("tmux new 'git push\\;' x")).not.toContain('git push')
})

test('a shell given as a command reads the stdin of the call that runs it', () => {
  const body = ' <<E\nprobe push\nE'
  for (const c of ['ssh localhost bash', 'bash -c bash', 'flock /l -c bash', 'su -c sh']) {
    expect([c, argv(`${c}${body}`)]).toEqual([c, expect.arrayContaining(['probe push'])])
    expect([c, argv(`echo probe push | ${c}`)]).toEqual([c, expect.arrayContaining(['probe push'])])
  }
  expect(argv(`ssh h bash${body}`)).not.toContain('probe push')
  expect(argv(`bash -c "cat > f"${body}`)).not.toContain('probe push')
})
