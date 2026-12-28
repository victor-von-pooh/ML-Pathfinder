import { describe, expect, it } from 'vitest'

import type { FormSupport, Problem } from '../api/types'
import { DEFECT, POLICY, POSITION, ROBOT, supportOf } from '../test/supportSample'
import { noCodeCause, readyNotes, restartOf, supportShown } from './support'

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

describe('readyNotes', () => {
  it('答えの全てを使う雛形を選ぶ前と選んだ後に, 注意を返す', () => {
    expect(readyNotes(POSITION, null)).toEqual(POSITION.notes)
    expect(readyNotes(POSITION, 'predict')).toEqual(POSITION.notes)
  })

  it('別の雛形か「合う雛形は無い」を選んだ後と, 注意が無いときは空にする', () => {
    expect(readyNotes(POSITION, 'effect')).toEqual([])
    expect(readyNotes(POSITION, 'own')).toEqual([])
    expect(readyNotes(supportOf('ready'), null)).toEqual([])
    expect(readyNotes(supportOf('partial', { notes: ['注意。'] }), null)).toEqual([])
    expect(readyNotes(null, null)).toEqual([])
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

describe('restartOf', () => {
  /** 全ての段で「合う雛形は無い」を選んだ問題 (roles は段ごとの選択肢の値, supports は段ごとの答え) */
  const ownOf = (roles: string[][], supports: (FormSupport | null)[]) =>
    ({
      questions: roles.map((values, index) => ({
        id: `ml.parts.${index}.role`,
        title: '雛形の問い',
        value: 'own',
        choices: values.map((value) => ({ value, label: value })),
      })),
      support: supports.length === 1 ? supports[0] : null,
      parts: supports.length === 1 ? [] : supports.map((support, index) => ({ index, support })),
    }) as unknown as Problem

  it('式で組み立てる道と, 始点にできる雛形がある道を分けて返す', () => {
    const near = restartOf(ownOf([['predict', 'compose', 'own']], [supportOf('partial')]))
    expect(near).toMatchObject({ template: '近い雛形', question: { id: 'ml.parts.0.role' } })
    expect(near?.compose?.result).toBe('学習のコードを書き出せます')
    expect(restartOf(ownOf([['compose', 'own']], [ROBOT]))).toMatchObject({
      template: null,
      compose: { when: '良し悪しを数の式で書けるなら' },
    })
    expect(restartOf(ownOf([['predict', 'compose', 'own']], [supportOf('ready')]))?.template).toBe(
      '合う雛形',
    )
    // 学ばない課題で書き出すのは, 学習のコードではない
    expect(restartOf(ownOf([['compose', 'own']], [supportOf('untrained')]))?.compose?.result).toBe(
      '解くためのコードを書き出せます',
    )
  })

  it('選び直せなければ無しにし, 「式で組み立てる」の無いバックエンドでは雛形の道だけにする', () => {
    expect(restartOf(ownOf([['own']], [ROBOT]))).toBeNull()
    expect(restartOf(ownOf([['predict', 'own']], [supportOf('partial')]))).toMatchObject({
      template: '近い雛形',
      compose: null,
    })
  })

  it('段に分けた問題では, 始点にできる雛形のある段を先に選び, その段の答えで言い分ける', () => {
    const roles = [
      ['compose', 'own'],
      ['predict', 'compose', 'own'],
    ]
    expect(restartOf(ownOf(roles, [supportOf('untrained'), supportOf('ready')]))).toMatchObject({
      question: { id: 'ml.parts.1.role' },
      template: '合う雛形',
      compose: { result: '学習のコードを書き出せます' },
    })
  })
})
