import { expect, test } from 'bun:test'
import { opaqueWriter, unknownWrite, writeTexts } from '../src/writes.ts'
import { calls } from './parse.ts'

const texts = (cmd: string) => calls(cmd).flatMap((c) => writeTexts(c))
// Each row: a command, the paths it must name, and the words it must not.
type Row = [string, string[], string[]?]
// The rows that fail, each with the paths it lacks and the words it should not have.
const wrong = (rows: Row[]) =>
  rows.flatMap(([cmd, want, never = []]) => {
    const got = texts(cmd)
    const lacks = want.filter((w) => !got.includes(w))
    const extra = never.filter((w) => got.includes(w))
    return lacks.length + extra.length === 0 ? [] : [{ cmd, lacks, extra }]
  })

test('an output flag value is read attached, clustered and shortened', () => {
  const rows: Row[] = [
    ['sort -oF a', ['F']],
    ['sort -uoF a', ['F']],
    ['sort --out=F a', ['F']],
    ['sort --o F a', ['F']],
    ['sort -to a', [], ['a']],
    ['shuf -n1 -oF a', ['F']],
    ['gpg -aoF a', ['F']],
    ['curl -sSLoF http://h/x', ['F']],
    ['curl -sD F -o a http://h/x', ['F']],
    ['curl -o /dev/null -sDF http://h/x', ['F']],
    ['curl -#LO http://h/x.sh', ['x.sh']],
    ['wget -qOF http://h/y', ['F'], ['y']],
    ['wget -qPD http://h/y', ['D/y']],
    ['cp --target=D a', ['D']],
    ['cp --t=D a', ['D']],
    ['cp -Sbkt a F', ['F']],
    ['mv -tD a', ['D']],
    ['mv --target=D a', ['D']],
    ['patch -oF a p', ['F']],
    ['patch -dD -p1', ['D/x']],
    ['git archive -oF HEAD', ['F']],
    ['git archive --outp=F HEAD', ['F']],
    ['git format-patch -oD -1', ['D/x']],
    ['gh release download v1 -OF', ['F']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('a copier writes its last operand', () => {
  const rows: Row[] = [
    ['cp a F -v', ['F'], ['-v']],
    ['rsync -a a/ F --delete', ['F'], ['--delete']],
    ['rsync -a a/ F --exclude x', ['F'], ['x']],
    ['rsync -aT /tmp a F', ['F'], ['/tmp']],
    ['install a F -m 644', ['F'], ['644']],
    ['scp -i ident h:a F', ['F']],
    ['install -d D E', ['D', 'E']],
    ['ln -s ../x/F', ['F'], ['../x/F']],
    ['ln -sfn a F', ['F']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('an in-place editor writes its files, and a cluster stops at a value letter', () => {
  const rows: Row[] = [
    ['sed -i -es/a/b/ F', ['F']],
    ['sed -Ei.bak -e p F', ['F']],
    ['sed -i -E s/a/b/ F', ['F'], ['s/a/b/']],
    ['perl -i.bak -pe s/a/b/ F', ['F']],
    ['awk -vline=3 p F', [], ['F']],
    ['awk -i inplace p F', ['F']],
    ['yq -pini .a F', [], ['F']],
    ['perl -Mstrict=vars s.pl F', [], ['F']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('inline code is found after an option with a separate value', () => {
  const rows: Row[] = [
    ['python3 -W ignore -c F', ['F']],
    ['python3 -IBc F', ['F']],
    ['perl -I lib -e F', ['F']],
    ['ruby -I lib -e F', ['F']],
    ['node --import tsx -e F', ['F']],
    ['node --eval=F', ['--eval=F']],
    ['deno --quiet eval F', ['F']],
    ['node --require ./x s.js F', [], ['F']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('git -C moves its outputs, and a dry run or check writes nothing', () => {
  const rows: Row[] = [
    ['git -C d archive -o a HEAD', ['d/a'], ['a']],
    ['git -C d -C e diff --output=a', ['d/e/a']],
    ['git -C d apply p', ['/s/d/x']],
    ['patch --dry-run F p', [], ['F']],
    ['rsync -an a F', [], ['F']],
    ['git apply --check --directory=r p', [], ['r/x']],
    ['git config --file F get a.b', [], ['F']],
    ['perl -c F', [], ['F']],
    ['node --check F', [], ['F']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('archivers and other output programs name what they write', () => {
  const rows: Row[] = [
    ['tar -cf F a', ['F']],
    ['tar czf F a', ['F']],
    ['tar --create --file=F a', ['F']],
    ['tar -xf a -C D', ['D/x']],
    ['tar -tf a', [], ['a', './x']],
    ['unzip a -d D', ['D/x']],
    ['unzip -l a', [], ['./x']],
    ['gzip F', ['F', 'F.gz']],
    ['gzip -c F', [], ['F']],
    ['zip a.zip --out F', ['F'], ['a.zip']],
    ['tree -oF', ['F']],
    ['xxd -ps a F', ['F']],
    ['magick mogrify -resize 5 F G', ['F', 'G']],
    ['magick identify F', [], ['F']],
    ["sqlite3 F 'create table t(a)'", ['F']],
    ['sqlite3 a ".backup main F"', ['F']],
    ['sqlite3 a "vacuum into \'F\'"', ['F']],
    ['sqlite3 a "select 1"', [], ['a']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('a read-only program writes through its writing option or operand', () => {
  const rows: Row[] = [
    ['uniq -cw 5 a F', ['F'], ['5']],
    ['uniq -cw 5 a', [], ['a']],
    ['file -C -m d/F', ['F.mgc']],
    ['file -C', ['magic.mgc']],
    ['file -c a', [], ['magic.mgc']],
  ]
  expect(wrong(rows)).toEqual([])
})

test('sed and awk program text names the files it writes, not the text it matches', () => {
  const rows: Row[] = [
    ["sed -n 'wF' a", ['F']],
    ["sed -n '/x/,$w F' a", ['F']],
    ["sed 's|a|b|gwF' a", ['F']],
    ["sed -ne'1w F' a", ['F']],
    ["sed 's/a/ w /' a", [], ['/']],
    ["sed '/w x/d' a", [], ['x/d']],
    ['awk \'{print $1 >> "F"}\' a', ['F']],
    ['awk \'$1 > "abc"\' a', [], ['abc']],
    ['awk \'{print ($1 > "abc")}\' a', [], ['abc']],
    ["grep -e 'w F' a", [], ['F']],
  ]
  expect(wrong(rows)).toEqual([])
  const computed = ["awk -v o=F '{print > o}' a", 'awk \'{print > "a"}\' a']
  expect(computed.map((cmd) => calls(cmd).some(opaqueWriter))).toEqual([true, false])
})

test('code an interpreter reads on stdin names its writes, and a computed path is opaque', () => {
  const py = (code: string) => `python3 <<'X'\n${code}\nX`
  const rows: Row[] = [
    [py('Path(p).open("w")\nPath("/h/F").open("w")'), ['/h/F']],
    ['echo \'open("/h/F","w")\' | python3', ['/h/F']],
    [py('from os import remove\nremove("/h/F")'), ['/h/F']],
    [py('import shutil as s\ns.copy("a","/h/F")'), ['/h/F']],
    ['echo \'open("/h/F","w")\' | python3 s.py', [], ['/h/F']],
  ]
  expect(wrong(rows)).toEqual([])
  const opaque: [string, boolean][] = [
    ['p="/h/F"\nopen(p,"w")', true],
    ['open(os.path.join(b,"F"),"w")', true],
    ['shutil.copy("a", dst)', true],
    ['p.write_text("x")', true],
    ['open("/h/F","w")', false],
    ['Path("/h/F").write_text("x")', false],
    ['open(p).read()', false],
  ]
  expect(opaque.map(([code]) => [code, calls(py(code)).some(opaqueWriter)])).toEqual(opaque)
})

test('a writer fed its paths by xargs or find writes an unknown file', () => {
  const rows: [string, boolean][] = [
    ['rg -l x | xargs sed -i s/a/b/', true],
    ['echo F | xargs rm -f', true],
    ['echo F | xargs --replace=% touch %', true],
    ['echo F | xargs -i% touch %', true],
    ['echo F | xargs -rI% touch %', true],
    ['find . -exec rm {} +', true],
    ['echo F | xargs -I% cp % out', false],
    ['echo F | xargs cp -t dir', false],
    ['echo F | xargs sed -n p', false],
    ['find . -exec touch F ;', false],
    ['find . -exec grep x {} +', false],
  ]
  const got = rows.map(([cmd]) => [cmd, calls(cmd.replace(/;$/u, '\\;')).some(unknownWrite)])
  expect(got).toEqual(rows)
})
