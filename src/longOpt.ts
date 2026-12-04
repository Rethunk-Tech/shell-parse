// The full name of the long option `arg` spells among `names` (each with its `--`): the name itself, else the
// one name it abbreviates (getopt_long takes any unique prefix, `--c` for `--chdir`); `=value` is not part of it.
const LONG = /^--[a-zA-Z]/u
export const longOptName = (arg: string, names: readonly string[]) => {
  const given = arg.split('=')[0] ?? ''
  if (!LONG.test(given)) {
    return
  }
  if (names.includes(given)) {
    return given
  }
  const hits = names.filter((n) => n.startsWith(given))
  return hits.length === 1 ? hits[0] : undefined
}
