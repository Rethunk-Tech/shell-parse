// The command `docker run`, `docker exec` and their like hand a container, and what of this host it sees.

import { type Call, DYN, type Mount, type Piece, type Remote, type Word } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'

const PROGRAMS = new Set(['docker', 'docker-compose', 'nerdctl', 'podman', 'podman-remote'])
// The options that take no value, as each program's help lists them; any other takes the next word.
const FLAGS = new Set(
  '--all-resources --build --compatibility --debug --detach --disable-content-trust --dry-run --env-host --help --http-proxy --init --interactive --latest --no-deps --no-healthcheck --no-hostname --no-hosts --no-recreate --no-session --no-tty --oom-kill-disable --passwd --privileged --publish-all --quiet --quiet-build --quiet-pull --read-only --read-only-tmpfs --remote --remove-orphans --replace --rm --rmi --rootfs --service-ports --sig-proxy --syslog --tls --tls-verify --tlsverify --transient-store --tty --unsetenv-all --use-aliases --use-api-socket --version'.split(
    ' ',
  ),
)
const GLOBAL_LETTERS = 'Drv'
const RUN_LETTERS = 'diPqTt'
type Option = { name: string; value: string }
// The options before the first operand, and where that operand is.
const optionsAt = (args: Word[], from: number, letters: string) => {
  const options: Option[] = []
  let i = from
  const next = () => {
    i += 1
    return args[i]?.text ?? ''
  }
  for (; i < args.length; i += 1) {
    const { text, value } = args[i] as Word
    // `"${OPTS[@]}"` and `$OPTS` before the image stand for more options.
    if (value === undefined && !text.startsWith('-') && args[i + 1] !== undefined) {
      continue
    }
    if (text === '--') {
      return { options, at: i + 1 }
    }
    if (!text.startsWith('-') || text === '-') {
      break
    }
    if (text.startsWith('--')) {
      const eq = text.indexOf('=')
      if (eq > 0) {
        options.push({ name: text.slice(0, eq), value: text.slice(eq + 1) })
      } else {
        options.push({ name: text, value: FLAGS.has(text) ? '' : next() })
      }
      continue
    }
    const at = [...text].findIndex((c, k) => k > 0 && !letters.includes(c))
    if (at > 0) {
      const rest = text.slice(at + 1)
      const attached = rest.startsWith('=') ? rest.slice(1) : rest
      options.push({ name: `-${text[at]}`, value: attached === '' ? next() : attached })
    }
  }
  return { options, at: i }
}
const HOST_PATH = /^[/.~]/u
const mounted = (cwd: string | undefined, host: string, path: string): Mount[] =>
  HOST_PATH.test(host) || host.startsWith(DYN)
    ? [{ host: host.startsWith(DYN) ? host : (joinPath(cwd, host) ?? DYN + host), path }]
    : []
const bindMount = (cwd: string | undefined, spec: string) => {
  const field = (names: string[]) =>
    spec
      .split(',')
      .map((f) => f.split('='))
      .find(([k]) => names.includes(k ?? ''))?.[1]
  const host = field(['source', 'src'])
  const path = field(['target', 'destination', 'dst'])
  return field(['type']) === 'bind' && host && path ? mounted(cwd, host, path) : []
}
// The bind mounts a `run` writes out; undefined when another container or a file names more.
const mountsOf = (cwd: string | undefined, options: Option[]): Mount[] | undefined =>
  options.some((o) => o.name === '--volumes-from' || o.name === '--rootfs')
    ? undefined
    : options.flatMap(({ name, value }) => {
        if (name === '--mount') {
          return bindMount(cwd, value)
        }
        const [host = '', path] = name === '-v' || name === '--volume' ? value.split(':') : []
        return path === undefined ? [] : mounted(cwd, host, path)
      })
const PLAIN = /^[\w./:@%+=,-]+$/u
const quoted = (text: string) => (PLAIN.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`)
const pieceOf = (words: string[]): Piece => ({ text: words.map(quoted).join(' '), base: undefined })

export type ContainerRun = { piece: Piece; remote: Remote; cwd: string | null }
const kubectlRun = (args: Word[]): ContainerRun | undefined => {
  const at = args.findIndex((a) => a.value === '--')
  const words = args.slice(at + 1).map((a) => a.text)
  return at < 0 || words.length === 0 || !args.slice(0, at).some((a) => a.value === 'exec')
    ? undefined
    : { piece: pieceOf(words), remote: {}, cwd: null }
}
/** The command a call runs in a container, or undefined when it writes none out (the image's own runs). */
export const containerRun = (call: Call): ContainerRun | undefined => {
  const args = call.argv.slice(1)
  if (call.name === 'kubectl') {
    return kubectlRun(args)
  }
  if (!PROGRAMS.has(call.name)) {
    return
  }
  let composed = call.name === 'docker-compose'
  let { at } = optionsAt(args, 0, GLOBAL_LETTERS)
  while (args[at]?.value === 'container' || args[at]?.value === 'compose') {
    composed ||= args[at]?.value === 'compose'
    at = optionsAt(args, at + 1, '').at
  }
  const verb = args[at]?.value
  if (verb !== 'run' && verb !== 'exec') {
    return
  }
  const inner = optionsAt(args, at + 1, verb === 'exec' ? `${RUN_LETTERS}l` : RUN_LETTERS)
  const given = (...names: string[]) => inner.options.findLast((o) => names.includes(o.name))?.value
  // podman's `exec --latest` names no container.
  const latest = verb === 'exec' && args.slice(at + 1, inner.at).some((a) => LATEST.test(a.text))
  const entry = given('--entrypoint')
  const words = [
    ...(entry ? [entry] : []),
    ...args.slice(inner.at + (latest ? 0 : 1)).map((a) => a.text),
  ]
  const mounts = verb === 'run' && !composed ? mountsOf(call.cwd, inner.options) : undefined
  return words.length === 0
    ? undefined
    : {
        piece: pieceOf(words),
        remote: mounts === undefined ? {} : { mounts },
        cwd: given('-w', '--workdir') ?? null,
      }
}
const LATEST = /^(?:--latest|-[a-z]*l[a-z]*)$/u
