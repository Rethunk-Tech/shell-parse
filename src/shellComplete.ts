// Completes a parsed command: parses every script it runs that the first parse did not reach.

import type { Node, Script } from './shellNodes.ts'

const MAX_PASSES = 6

// The loop yields each script text it needs parsed and takes its parse back, so one loop serves a sync and an
// async parser. `missingOf` is the walk that reports the texts not parsed yet, and whether it was cut at the
// call cap: a cut walk's result is final, so the texts it found are parsed and no walk follows.
export function* completing(
  script: Script,
  missingOf: (script: Script) => { missing: Set<string>; cut: boolean },
): Generator<string, Script, Node | undefined> {
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const { missing, cut } = missingOf(script)
    // A text already asked for stays as its parse left it (undefined when it did not parse).
    const fresh = [...missing].filter((t) => !script.nested.has(t))
    for (const t of fresh) {
      script.nested.set(t, yield t)
    }
    if (cut) {
      return script
    }
    if (fresh.length === 0) {
      break
    }
  }
  // What the walk still wants is unreadable (it did not parse, or the walk cut it at its depth cap), which a
  // consumer should treat as unparsed rather than clean.
  for (const t of missingOf(script).missing) {
    script.nested.set(t, undefined)
  }
  return script
}

// shfmt's tree for a text of plain words (`bun run test`), built without running it. A reserved word first
// (`if`, `time`) or any other syntax is left to the parser.
const PLAIN = /^[\w./-]+(?: [\w./-]+)*$/u
const RESERVED_FIRST = new Set(
  'if then else elif fi case esac for select while until do done function time coproc'.split(' '),
)
const at = (Offset: number) => ({ Offset })
export const plainTree = (text: string): Node | undefined => {
  if (!PLAIN.test(text) || RESERVED_FIRST.has(text.split(' ')[0] ?? '')) {
    return
  }
  let from = 0
  const Args = text.split(' ').map((word) => {
    const start = from
    from += word.length + 1
    const span = { Pos: at(start), End: at(start + word.length) }
    return {
      ...span,
      Parts: [{ Type: 'Lit', ...span, ValuePos: span.Pos, ValueEnd: span.End, Value: word }],
    }
  })
  const span = { Pos: at(0), End: at(text.length) }
  return {
    Type: 'File',
    ...span,
    Stmts: [{ ...span, Cmd: { Type: 'CallExpr', ...span, Args }, Position: at(0) }],
  }
}
