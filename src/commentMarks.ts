// A mark that keeps text from running. An edit that takes one away can run a line the text read still shows as a
// comment, so what it builds is not read. The `//` of a URL is none.
const MARK = /#|\\x23|(?<!:)\/\/|\/\{2\}|\/\*|\*\//gu
export const marksIn = (text: string) => text.match(MARK)?.length ?? 0
const ESCAPED_MARK = /\\([/#*])/gu
const plain = (pattern: string) => pattern.replace(ESCAPED_MARK, '$1')
// `s/# TODO.*//` takes the comment along with its mark.
const TO_LINE_END = /(?:#|\/\/)[\w :-]*\.\*\$?$/u
export const cutsMark = (pattern: string, insert: string) =>
  marksIn(plain(pattern).replace(TO_LINE_END, '')) > marksIn(plain(insert))
// A pattern whose first atom, past any blanks, may match a mark that opens the line.
const LINE_START =
  /^(?:\^(?:(?:[ \t]|\\s|\[\[:space:\]\])[*+?]?|\\?\()*(?:\.|\[\^|\[[^\]]*[#/]|\[\[:punct:\]|\\[WS])|\.+$)/u
// A first group the replacement starts with stays where it was.
const KEPT_GROUP = /^\^\\?\((?:[^()\\]|\\[^()])*\\?\)/u
export const cutsAtLineStart = (pattern: string, insert = '') =>
  LINE_START.test(insert.startsWith('\\1') ? pattern.replace(KEPT_GROUP, '^') : pattern)
