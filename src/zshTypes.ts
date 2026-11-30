import { type Dialect, type Node, walkNodes } from './shellNodes.ts'

// Node types a zsh tree may hold: those the walker follows, so a zsh-only node (shfmt's FlagsArithm, ...)
// refuses rather than being walked as if it were bash.
const ZSH_TYPES = new Set([
  'File',
  'CallExpr',
  'BinaryCmd',
  'Subshell',
  'Block',
  'IfClause',
  'WhileClause',
  'ForClause',
  'CaseClause',
  'FuncDecl',
  'TimeClause',
  'CoprocClause',
  'DeclClause',
  'Word',
  'Lit',
  'SglQuoted',
  'DblQuoted',
  'ParamExp',
  'CmdSubst',
  'ProcSubst',
  'ArithmExp',
  'ArithmCmd',
  'BinaryArithm',
  'UnaryArithm',
  'ParenArithm',
  'TestClause',
  'BinaryTest',
  'UnaryTest',
  'ParenTest',
  'WordIter',
  'CStyleLoop',
  'ArrayExpr',
])
export const known = (tree: Node | undefined, dialect: Dialect) => {
  let ok = tree !== undefined
  if (tree !== undefined && dialect === 'zsh') {
    walkNodes(tree, (n) => {
      ok &&= n.Type === undefined || (typeof n.Type === 'string' && ZSH_TYPES.has(n.Type))
      return !ok
    })
  }
  return ok ? tree : undefined
}
