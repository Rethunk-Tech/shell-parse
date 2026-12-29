// The directories git checks files out into: a clone, a new worktree, and where its -C options move it.

import { operandWords, type Words } from './outputWords.ts'
import type { FileReader } from './readFiles.ts'
import { gitVerb } from './shellCall.ts'
import type { Call } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'

// The directory git's leading -C options move to, or ''.
export const gitDir = (c: Call) => {
  const end = c.name === 'git' ? (gitVerb(c)?.at ?? 0) : 0
  let dir = ''
  for (let i = 1; i < end; i++) {
    const next = c.argv[i + 1]
    if (c.argv[i]?.value === '-C' && next !== undefined) {
      dir = dir === '' || next.text.startsWith('/') ? next.text : `${dir}/${next.text}`
    }
  }
  return dir
}
const HOMED = /^[/~]/u
export const movedTo = (dir: string, path: string) =>
  dir === '' || HOMED.test(path) ? path : `${dir}/${path}`
const CLONE_VALUES = new Set(
  '-b --branch -c --config -j --jobs -o --origin -u --upload-pack --bundle-uri --depth --filter --reference --reference-if-able --ref-format --revision --separate-git-dir --server-option --shallow-exclude --shallow-since --template'.split(
    ' ',
  ),
)
const WORKTREE_VALUES = new Set(['-b', '-B', '--reason'])
const REPO_NAME = /([^/:]+?)(?:\.git)?\/*$/u
const clonedInto = (args: Words) => {
  const [repo, dir] = operandWords(args, CLONE_VALUES)
  return dir?.value ?? REPO_NAME.exec(repo?.value ?? '')?.[1]
}
// The directory git clone makes and fills.
export const clonedDir = (c: Call) => {
  const values = c.argv.map((a) => a.value)
  if (c.name === 'gh' && values[1] === 'repo' && values[2] === 'clone') {
    return clonedInto(c.argv.slice(3))
  }
  const found = gitVerb(c)
  const dir = found?.verb === 'clone' ? clonedInto(c.argv.slice(found.at + 1)) : undefined
  return dir === undefined ? undefined : movedTo(gitDir(c), dir)
}
// What the new worktree checks out, the first that exists: the commit named, else HEAD for a new or detached
// branch, else git takes the branch the directory is named for. None when only the run knows.
const checkedOut = (rest: Words, named: string, commit: Words[number] | undefined) => {
  if (commit !== undefined) {
    const value = commit.value === '-' ? '@{-1}' : commit.value
    return value === undefined ? [] : [value]
  }
  if (rest.some((a) => a.value === '--orphan')) {
    return []
  }
  const headed = rest.some((a) => ['-b', '-B', '-d', '--detach'].includes(a.value ?? ''))
  const branch = named.split('/').findLast(Boolean)
  return headed || branch === undefined ? ['HEAD'] : [branch, 'HEAD']
}
/** The worktree a `git worktree add` makes, the directory git runs in and what is checked out there. */
export const worktreeMade = (c: Call) => {
  const found = gitVerb(c)
  const [verb, ...rest] = c.argv.slice((found?.at ?? 0) + 1)
  if (found?.verb !== 'worktree' || verb?.value !== 'add') {
    return []
  }
  const [first, commit] = operandWords(rest, WORKTREE_VALUES)
  const named = first?.value
  const repo = joinPath(c.cwd, gitDir(c) || '.')
  const dir = named === undefined ? undefined : joinPath(repo, named)
  return named === undefined || dir === undefined || repo === undefined
    ? []
    : [{ dir, repo, revs: checkedOut(rest, named, commit) }]
}
// A file a `git worktree add` is about to check out reads as the commit it checks out has it, else as the copy
// in the checkout git runs from.
export const throughWorktrees = (
  reader: FileReader,
  worktrees: ReturnType<typeof worktreeMade>,
): FileReader => {
  if (worktrees.length === 0) {
    return reader
  }
  const at = async (path: string): Promise<{ path: string; text?: string; unread?: true }> => {
    const made = worktrees.find(({ dir }) => path === dir || path.startsWith(`${dir}/`))
    if (made === undefined || (await reader.exists(path))) {
      return { path }
    }
    const rest = path.slice(made.dir.length + 1)
    for (const rev of rest === '' ? [] : made.revs) {
      const text = await reader.show?.(made.repo, rev, rest)
      // Held but not shown: there, and no read of it succeeds. The checked-out copy would not be what runs.
      if (text === null) {
        return { path, unread: true }
      }
      if (text !== undefined) {
        return { path, text }
      }
    }
    return { path: `${made.repo}${path.slice(made.dir.length)}` }
  }
  const bytes = (text: string) => new TextEncoder().encode(text)
  const readable = async (path: string) => {
    const found = await at(path)
    if (found.unread) {
      throw new Error(`cannot show ${path}`)
    }
    return found
  }
  return {
    exists: async (path) => {
      const found = await at(path)
      return found.unread || found.text !== undefined || reader.exists(found.path)
    },
    stat: async (path) => {
      const found = await readable(path)
      return found.text === undefined
        ? reader.stat(found.path)
        : { kind: 'file', size: bytes(found.text).length }
    },
    read: async (path) => {
      const found = await readable(path)
      return found.text ?? reader.read(found.path)
    },
    readHead: async (path, length) => {
      const found = await readable(path)
      return found.text === undefined
        ? reader.readHead(found.path, length)
        : bytes(found.text).slice(0, length)
    },
    list: async (dir) => reader.list((await at(dir)).path),
    ...(reader.realpath && { realpath: reader.realpath }),
  }
}
