// Reads a script's file under the size cap, and finds the copy a shell takes from PATH.

import type { FileReader } from './readFiles.ts'
import type { WalkOptions } from './shellNodes.ts'

const ELF = [0x7f, 0x45, 0x4c, 0x46]

export async function readCapped(
  reader: FileReader,
  path: string | undefined,
  cap: number,
): Promise<string | undefined> {
  // No path: a file whose text cannot be known.
  if (path === undefined) {
    return
  }
  const stat = await reader.stat(path).catch(() => undefined)
  // A missing path or a directory holds no script; an existing path whose stat fails is unread.
  if (stat?.kind === 'dir') {
    return ''
  }
  if (stat === undefined) {
    return (await reader.exists(path)) ? undefined : ''
  }
  // Reading a FIFO, socket or device can block for good.
  if (stat.kind !== 'file') {
    return
  }
  try {
    if (stat.size > cap) {
      // A compiled program past the cap holds no shell, as a small one does not.
      const head = await reader.readHead(path, 4)
      return ELF.every((b, i) => head[i] === b) ? '' : undefined
    }
    return await reader.read(path)
  } catch {
    return
  }
}
// Where a shell looks for a script when the walk is given no PATH.
const SYSTEM_PATH = '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin'
// The file a shell runs for a name the current directory does not hold: the first on PATH that is no directory.
async function onPath(
  reader: FileReader,
  path: string,
  vars: Partial<Record<string, string>> = {},
) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  for (const dir of (vars.PATH ?? SYSTEM_PATH).split(':').filter((d) => d.startsWith('/'))) {
    const copy = `${dir}/${name}`
    if (
      (await reader.exists(copy)) &&
      (await reader.stat(copy).catch(() => undefined))?.kind !== 'dir'
    ) {
      return copy
    }
  }
  return
}
// A shell refuses to run a binary it finds on PATH, so that holds no script.
async function readPathCopy(reader: FileReader, path: string, cap: number) {
  const text = await readCapped(reader, path, cap)
  return text?.startsWith('\u007fELF') ? '' : text
}
// The copy a shell takes from PATH for a script the current directory does not hold, unless the command may
// make the file there first. Its text is undefined when the copy cannot be read.
export async function takenFromPath(
  io: { reader: FileReader; cap: number },
  path: string,
  where: {
    lone: boolean
    writes: Set<string> | undefined
    searched: Set<string>
    vars: WalkOptions['vars']
  },
  inWritten: boolean,
) {
  const mayMake = !(where.lone || (where.writes !== undefined && !inWritten))
  if (mayMake || !where.searched.has(path)) {
    return
  }
  const copy = await onPath(io.reader, path, where.vars)
  return copy === undefined ? undefined : { text: await readPathCopy(io.reader, copy, io.cap) }
}
