// Where a path leads once its directory links are followed, which joining it as text cannot tell.
import type { editedRuns } from './editedRuns.ts'
import type { FileReader } from './readFiles.ts'
import { SHELLS, scriptNameOf } from './shellCall.ts'
import type { Call } from './shellNodes.ts'
import { dirName, joinPath } from './shellPath.ts'

type Realpath = (path: string) => Promise<string>

/** The file a name opens: unlike `joinPath`, each `..` leaves the directory the links before it lead to. */
const opened = async (realpath: Realpath, cwd: string, name: string) => {
  let at = '/'
  for (const part of (name.startsWith('/') ? name : `${cwd}/${name}`).split('/')) {
    if (part === '..') {
      at = dirName(await realpath(at).catch(() => at))
    } else {
      at = joinPath(at, part) ?? at
    }
  }
  return at
}
/** A file's path with every link followed; a file not there yet keeps its name in the followed directory. */
export const canonical = async (realpath: Realpath, path: string) =>
  (await realpath(path).catch(() => undefined)) ??
  joinPath(
    await realpath(dirName(path)).catch(() => dirName(path)),
    path.slice(path.lastIndexOf('/') + 1),
  ) ??
  path
const scriptNames = (c: Call) => {
  const head = c.argv[0]?.value
  return [scriptNameOf(c)?.name, SHELLS.has(c.name) ? undefined : head].filter(
    (n): n is string => n?.includes('/') === true && n.includes('..'),
  )
}
/** Adds to `moved` each script path a call names whose `..` opens another file than the path spells. */
export const notePhysical = async (
  realpath: Realpath,
  calls: Call[],
  moved: Map<string, string>,
) => {
  for (const c of calls) {
    for (const name of c.cwd?.startsWith('/') ? scriptNames(c) : []) {
      const spelled = joinPath(c.cwd, name)
      const to = await opened(realpath, c.cwd as string, name)
      if (spelled !== undefined && to !== spelled) {
        moved.set(spelled, to)
      }
    }
  }
}
export type Run = [path: string, call: number, shell: boolean]
// A run is stale when an earlier call wrote its file, under this path or another one a directory link gives it.
export async function noteStale(
  stale: Set<string>,
  runs: Run[],
  firstWrite: Map<string, number>,
  { edits, realpath }: { edits: ReturnType<typeof editedRuns>; realpath: FileReader['realpath'] },
) {
  const followed = new Map(firstWrite)
  for (const [p, i] of realpath && runs.length > 0 ? firstWrite : []) {
    const to = await canonical(realpath as NonNullable<typeof realpath>, p)
    followed.set(to, Math.min(i, followed.get(to) ?? i))
  }
  for (const [p, call, shell] of runs) {
    const to = realpath && firstWrite.size > 0 ? await canonical(realpath, p) : p
    const written = Math.min(firstWrite.get(p) ?? call, followed.get(to) ?? call)
    if ((shell && edits.rewrote(p, call)) || written < call) {
      stale.add(p)
    }
  }
}
/** A reader that opens each moved path where the kernel would. */
export const throughLinks = (reader: FileReader, moved: Map<string, string>): FileReader => {
  if (moved.size === 0) {
    return reader
  }
  const at = (path: string) => moved.get(path) ?? path
  return {
    exists: (path) => reader.exists(at(path)),
    stat: (path) => reader.stat(at(path)),
    read: (path) => reader.read(at(path)),
    readHead: (path, length) => reader.readHead(at(path), length),
    list: (dir) => reader.list(at(dir)),
    ...(reader.realpath && { realpath: reader.realpath }),
  }
}
