import { expect, test } from 'bun:test'
import { calls } from './parse.ts'

// The words of each `probe` call, '?' for one only the run knows.
const probed = (command: string) =>
  calls(command)
    .filter((c) => c.name === 'probe')
    .map((c) => c.argv.slice(1).map((a) => (a.value === undefined ? '?' : a.value)))
const one = (command: string) => probed(command).at(-1)

test('arithmetic and := forget their target', () => {
  for (const command of [
    'A=1; ((A=2)); probe $A',
    'A=1; ((A+=2)); probe $A',
    'A=1; ((++A)); probe $A',
    'A=1; let "A=3"; probe $A',
    'A=1; let A--; probe $A',
    'A=1; : $((A=2)); probe $A',
    'A=1; for ((A=0;A<1;A++)); do :; done; probe $A',
    "A=1; e='A=4'; ((e)); probe $A",
    'A=1; [[ ${A:=v} ]]; probe $A',
    'A=1; : ${A:=v}; probe $A',
    'A=1; x[A++]=1; probe $A',
  ]) {
    expect(one(command), command).toEqual(['?'])
  }
  expect(one('A=1; ((A==2, A<=3)); [[ $A == A=2 ]]; probe $A')).toEqual(['1'])
})
