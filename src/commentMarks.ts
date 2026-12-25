// A mark that keeps text from running. An edit that takes one away can run a line the text read still shows as a
// comment, so what it builds is not read. The `//` of a URL is none.
const MARK = /#|\\x23|(?<!:)\/\/|\/\{2\}|\/\*|\*\//gu
export const marksIn = (text: string) => text.match(MARK)?.length ?? 0
const ESCAPED_MARK = /\\([/#*])/gu
const plain = (pattern: string) => pattern.replace(ESCAPED_MARK, '$1')
// `s/#.*//` takes the comment along with its mark.
const TO_LINE_END = /(?:#|\/\/)\.\*\$?$/u
export const cutsMark = (pattern: string, insert: string) =>
  marksIn(plain(pattern).replace(TO_LINE_END, '')) > marksIn(plain(insert))
// A pattern whose first atom may match a mark that opens the line.
const LINE_START = /^(?:\^(?:\\?\()*(?:\.|\[\^|\[[^\]]*[#/]|\[\[:punct:\]|\\[WS])|\.+$)/u
export const cutsAtLineStart = (pattern: string) => LINE_START.test(pattern)
