import { describe, expect, it } from 'vitest'

import { DEFECT, formState, formValue, ROBOT, supportOf } from '../test/supportSample'
import { noCodeCause, supportShown, valuesIn, valuesText } from './support'

describe('valuesText', () => {
  it('答えた所ごとにまとめ, 答えを「」で囲んで並べる', () => {
    expect(valuesText(valuesIn(ROBOT, 'apart'))).toBe(
      '手元に残したいものの「動き方」、材料の「画像」「テキスト」',
    )
    expect(valuesText([])).toBe('')
  })
})

describe('noCodeCause', () => {
  it('使える雛形がまだ無い答えと, 組み合わせて使えないことを言い分ける', () => {
    expect(noCodeCause(ROBOT)).toBe('手がかりの「人の実演や好み」に合う雛形がまだ無いので')
    expect(
      noCodeCause(supportOf('missing', { values: [formState('materials', '画像', 'apart')] })),
    ).toBe('今の答えの組み合わせに合う雛形がまだ無いので')
    // 自分の言葉の答えは判定できないので, まだ無いとは言わない
    expect(
      noCodeCause(supportOf('partial', { values: [formState('shapes', 'におい', 'own_words')] })),
    ).toBe('答えの全てに合う雛形が無いので')
  })

  it('段に分ける課題, 学習しない課題, 合う雛形を選ばなかった課題では, そのことを言う', () => {
    expect(noCodeCause(DEFECT)).toBe('出すものの全てを 1 つの段で学べる雛形が無いので')
    expect(noCodeCause(supportOf('some_stages'))).toBe(
      '出すものの全てを 1 つの段で学べる雛形が無いので',
    )
    expect(noCodeCause(supportOf('untrained'))).toBe('学習をしないので')
    expect(noCodeCause(supportOf('ready'))).toBe('「合う雛形は無い」を選んだので')
  })

  it('課題の形を書いていなければ, 合う雛形が無いことだけを言う', () => {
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

  it('雛形が要るものが答えに無ければ, 雛形が決まっていても出す', () => {
    const needs = [formValue('materials', '環境やシミュレータ')]
    expect(supportShown(supportOf('ready', { needs }), true)).toBe(true)
  })
})
