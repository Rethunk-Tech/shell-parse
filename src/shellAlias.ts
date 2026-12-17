// What an alias stands for: the names `alias` and `hash -p` bind, and the words an expansion hands on.

import { gitVerb } from './shellCall.ts'
import type { Call } from './shellNodes.ts'
import { DYN, type Word } from './shellNodes.ts'
import type { Ctx, Scope, W } from './shellWords.ts'

// `alias name=value` words bind the name for the calls after it, as `hash -p path name` does; a value only
// the run knows binds DYN.
export const defineAliases = (scope: Scope, call: Call) => {
  const args = call.argv.slice(1)
  if (call.name === 'git') {
    defineGitAlias(scope, call)
    return
  }
  if (call.name === 'hash') {
    const at = args.findIndex((a) => a.value === '-p')
    const [path, name] = args.slice(at + 1)
    if (at >= 0 && name?.value !== undefined) {
      scope.aliases.set(name.value, path?.value ?? DYN)
    }
    return
  }
  for (const a of call.name === 'alias' ? args : []) {
    const eq = a.text.indexOf('=')
    if (eq > 0) {
      scope.aliases.set(a.text.slice(0, eq), a.text.slice(eq + 1))
    }
  }
}
const BLANK_END = /\s$/u
// An alias whose value only the run knows stands for a program no one can name: a brace list is a word that splits.
const UNKNOWN_ALIAS = '{alias,value}'
// An alias that ends in a blank hands the next word to alias expansion too.
export const aliasText = (w: W, ctx: Ctx, alias: string, args: Word[]) => {
  const seen = new Set<string>()
  const words: string[] = []
  let value = alias
  let i = 0
  while (words.length === i) {
    words.push(value.includes(DYN) ? UNKNOWN_ALIAS : value)
    const name = args[i]?.value
    const next =
      name === undefined || seen.has(name) || args[i]?.raw !== name || !BLANK_END.test(value)
        ? undefined
        : (ctx.scope.aliases.get(name) ?? w.script.env?.aliases.get(name))
    if (name !== undefined && next !== undefined) {
      seen.add(name)
      value = next
      i += 1
    }
  }
  return [...words, ...args.slice(i).map((a) => a.raw)].join(' ')
}

// `git config alias.NAME VALUE` binds a git alias for the calls after it, kept in the alias table under `git alias.NAME`.
const GIT_ALIAS_KEY = /^alias\.(?<name>.+)$/isu
const defineGitAlias = (scope: Scope, call: Call) => {
  const verb = gitVerb(call)
  if (verb?.verb !== 'config') {
    return
  }
  const plain = call.argv.slice(verb.at + 1).filter((a) => !a.text.startsWith('-'))
  const at = plain.findIndex((a) => GIT_ALIAS_KEY.test(a.value ?? ''))
  const name = GIT_ALIAS_KEY.exec(plain[at]?.value ?? '')?.groups?.name
  const value = plain[at + 1]?.value
  if (name !== undefined && value !== undefined) {
    scope.aliases.set(`git alias.${name.toLowerCase()}`, value)
  }
}
const CONFIG_ENV = /^--config-env=(?<spec>.*)$/su
const KEYED_ALIAS = /^alias\.(?<name>[^=]+)=(?<rest>.*)$/isu
// The value a call's own configuration gives git alias `name`: `--config-env=alias.NAME=VAR` and the
// `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_n` and `GIT_CONFIG_VALUE_n` variables; the last one set wins, as in git.
export const gitConfigAlias = (call: Call, globals: Word[], name: string) => {
  let found: string | undefined
  for (const [i, g] of globals.entries()) {
    const spec =
      g.value === '--config-env'
        ? globals[i + 1]?.value
        : CONFIG_ENV.exec(g.value ?? '')?.groups?.spec
    const m = KEYED_ALIAS.exec(spec ?? '')?.groups
    if (m?.name?.toLowerCase() === name) {
      found = call.env.get(m.rest ?? '') ?? found
    }
  }
  const count = Number(call.env.get('GIT_CONFIG_COUNT'))
  for (let n = 0; n < count && n < 1000; n++) {
    const key = call.env.get(`GIT_CONFIG_KEY_${n}`)
    if (key?.toLowerCase() === `alias.${name}`) {
      found = call.env.get(`GIT_CONFIG_VALUE_${n}`) ?? found
    }
  }
  return found
}
