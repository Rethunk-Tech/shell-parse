// The path a call asks to have its symlinks followed.

import { type Call, DYN } from './shellNodes.ts'
import { joinPath } from './shellPath.ts'

const LINK_FLAGS = new Map([
  ['pwd', /^-P$/u],
  ['readlink', /^(?:-f|-e|--canonicalize(?:-existing)?)$/u],
  ['realpath', /^(?:-e|--canonicalize-existing)$/u],
])
/** The path whose symlinks `realpath X`, `readlink -f X` or `pwd -P` follows, or undefined for another call. */
export const realPathAsked = (call: Call) => {
  const flag = LINK_FLAGS.get(call.argv[0]?.raw ?? '')
  const args = call.argv.slice(1).map((a) => a.value)
  if (
    flag === undefined ||
    call.remote ||
    call.cwd?.startsWith('/') !== true ||
    call.cwd.includes(DYN)
  ) {
    return
  }
  const flagged = flag.test(args[0] ?? '')
  if (call.name !== 'realpath' && !flagged) {
    return
  }
  const rest = flagged ? args.slice(1) : args
  if (call.name === 'pwd') {
    return rest.length === 0 ? call.cwd : undefined
  }
  const operands = rest[0] === '--' ? rest.slice(1) : rest
  const [path] = operands
  const plain = path !== undefined && path !== '' && (rest[0] === '--' || !path.startsWith('-'))
  return plain && operands.length === 1 && !path.includes(DYN)
    ? joinPath(call.cwd, path)
    : undefined
}
