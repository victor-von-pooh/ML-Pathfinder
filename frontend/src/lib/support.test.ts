import { describe, expect, it } from 'vitest'

import { DEFECT, POLICY, ROBOT, supportOf } from '../test/supportSample'
import { noCodeCause, supportShown } from './support'

describe('noCodeCause', () => {
  it('近い雛形があるか, 学ばないか, 選ばなかったかを言い分ける', () => {
    expect(noCodeCause(ROBOT)).toBe('合う雛形が無いので')
    for (const support of [supportOf('partial'), DEFECT, supportOf('some_stages')])
      expect(noCodeCause(support)).toBe('答えの全てに合う雛形が無いので')
    expect(noCodeCause(supportOf('untrained'))).toBe('学ばない課題なので')
    expect(noCodeCause(supportOf('ready'))).toBe('「合う雛形は無い」を選んだので')
  })

  it('課題の形を書いていなければ, 合う雛形が無いとだけ言う', () => {
    expect(noCodeCause(null)).toBe('合う雛形が無いので')
    expect(noCodeCause(undefined)).toBe('合う雛形が無いので')
  })
})

describe('supportShown', () => {
  it('課題の形を答え終えるまでと, 答えの全てを使う雛形がある課題では出さない', () => {
    expect(supportShown(null, false)).toBe(false)
    expect(supportShown(undefined, false)).toBe(false)
    expect(supportShown(supportOf('ready'), false)).toBe(false)
  })

  it('近い雛形を選んだ後は出さず, 段に分けられる課題では出し続ける', () => {
    expect(supportShown(supportOf('partial'), false)).toBe(true)
    expect(supportShown(supportOf('partial'), true)).toBe(false)
    expect(supportShown(DEFECT, true)).toBe(true)
  })

  it('雛形に要るものが答えに無ければ, 雛形が決まっていても出す', () => {
    expect(supportShown(POLICY, false)).toBe(true)
    expect(supportShown(POLICY, true)).toBe(true)
  })
})
