import { expect, test } from 'bun:test'
import { type FileReader, scriptOfFiles, unreadScripts } from '../src/readFiles.ts'
import { commandsOf, scriptOf } from '../src/shell.ts'
import { DYN } from '../src/shellNodes.ts'
import { parse } from './parse.ts'

const WALK = { cwd: '/w', home: '/h', vars: { A: 'host' } }
const calls = (command: string) => {
  const script = scriptOf(command, parse, undefined, { cwd: '/w', walk: WALK })
  if (!script) {
    throw new Error('refused')
  }
  return commandsOf(script, WALK)
}
const remote = (command: string) => calls(command).filter((c) => c.remote)
const text = (command: string) =>
  remote(command).map((c) => c.argv.map((a) => a.value ?? '?').join(' '))

test.each<[string, string[]]>([
  ['docker exec web rm -rf /app', ['rm -rf /app']],
  ['docker exec -it -u root -e X=1 --detach-keys x web ls -l', ['ls -l']],
  ['docker -H tcp://h container exec -uroot web ls', ['ls']],
  ['podman exec -l ls /', ['ls /']],
  ['docker run --rm -it -v /a:/b --name n -p 1:2 -eX alpine:3 git push -f', ['git push -f']],
  ['docker run --rm=true --network host alpine git status', ['git status']],
  [
    'docker run --rm --entrypoint sh alpine -c "echo a; pwd"',
    ['sh -c echo a; pwd', 'echo a', 'pwd'],
  ],
  ['docker run "${OPTS[@]}" alpine ls', ['ls']],
  ['docker run --rm alpine', []],
  ['docker compose -f a.yml exec -T db psql -c x', ['psql -c x']],
  ['docker-compose -p x run --rm --no-deps web npm test', ['npm test']],
  ['kubectl -n x exec pod -c main -- sh -c "rm x"', ['sh -c rm x', 'rm x']],
  ['kubectl get pods', []],
  ['docker build -t run .', []],
  ['sudo docker exec web kill 1', ['kill 1']],
  // Words are the host shell's; the script is the container's.
  ['docker exec web echo "$A" "$HOME"', ['echo host /h']],
  ['docker exec web sh -c \'echo "$A" ~/x\'', ['sh -c echo "$A" ~/x', 'echo ? ?']],
  ['docker exec web echo "$(date)"', ['echo ?']],
  ['docker exec -i web bash <<E\ngit push\nE', ['bash', 'git push']],
])('a container runs %s', (command, expected) => {
  expect(text(command)).toEqual(expected)
})

test('a container call says where it runs and what of the host it sees', () => {
  const at = (command: string) => {
    const [call] = remote(command)
    return [call?.cwd, call?.remote]
  }
  expect(at('docker exec web ls')).toEqual([undefined, {}])
  expect(at('docker exec -w /app web ls')).toEqual(['/app', {}])
  expect(at('docker compose run web ls')).toEqual([undefined, {}])
  expect(at('docker run --volumes-from db alpine ls')).toEqual([undefined, {}])
  expect(at('docker run -v data:/d alpine ls')).toEqual([undefined, { mounts: [] }])
  expect(
    at(
      'docker run -v "$PWD:/a:ro" -v ./b:/b --mount type=bind,src=/c,dst=/d -v "$X:/e" -w /a alpine ls',
    ),
  ).toEqual([
    '/a',
    {
      mounts: [
        { host: '/w', path: '/a' },
        { host: '/w/b', path: '/b' },
        { host: '/c', path: '/d' },
        { host: DYN, path: '/e' },
      ],
    },
  ])
  expect(remote("docker exec web sh -c 'cd /srv && ls'").at(-1)?.cwd).toBe('/srv')
})

test('calls of this host stay unmarked, and a container leaves its state alone', () => {
  const after = calls('docker exec web sh -c \'cd /x; A=1\' && echo "$A"').at(-1)
  expect([after?.cwd, after?.remote, after?.argv[1]?.value]).toEqual(['/w', undefined, 'host'])
  expect(remote('ssh h docker ps; docker ps')).toEqual([])
  const defined = calls('f(){ ls; }; docker exec web sh -c "f(){ ls; }; f"; f')
  expect(defined.at(-1)?.remote).toBeUndefined()
})

test("a container's script files are not read from this host", async () => {
  const asked: string[] = []
  const reader: FileReader = {
    exists: async (p) => asked.push(p) > 0,
    stat: async () => ({ kind: 'file', size: 9 }),
    read: async () => 'git push',
    readHead: async () => new Uint8Array(),
    list: async () => [],
    realpath: async (p) => {
      asked.push(p)
      return p
    },
  }
  const command = 'docker exec web sh -c \'cat x > /s.sh; bash /s.sh; echo "$(realpath /l)"\''
  const script = await scriptOfFiles(command, async (t) => parse(t), reader, undefined, {
    cwd: '/w',
    walk: WALK,
  })
  expect(asked).toEqual([])
  expect(script && unreadScripts(script)).toEqual([])
})
