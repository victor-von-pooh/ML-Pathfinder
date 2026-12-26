import { describe, expect, it } from 'vitest'

import type { Choice } from '../api/types'
import { choiceWords, chosenName, orderedValues, searchChoices, typedValue } from './choices'

const CHOICES: Choice[] = [
  { value: 'image', label: '画像 (写真、レンダリング)' },
  { value: 'wave', label: '波形 (音声、振動)' },
  { value: 'three_d', label: '3D の形 (点群、メッシュ、Gaussian)' },
]

describe('choices', () => {
  it('選択肢の言葉を名前と説明に分け, 括弧で終わらない言葉は分けない', () => {
    expect(choiceWords('画像 (写真、レンダリング)')).toEqual({
      name: '画像',
      hint: '写真、レンダリング',
    })
    expect(choiceWords('クラス')).toEqual({ name: 'クラス', hint: '' })
    expect(choiceWords('列 (表) の値')).toEqual({ name: '列 (表) の値', hint: '' })
  })

  it('答えの値は選択肢の名前で, 自分の言葉はそのまま出す', () => {
    expect(chosenName(CHOICES, 'three_d')).toBe('3D の形')
    expect(chosenName(CHOICES, 'カメラの位置')).toBe('カメラの位置')
  })

  it('選択肢の名前か言葉の全体と同じ文を書いたら, その選択肢の値にする', () => {
    expect(typedValue(CHOICES, ' 画像 ')).toBe('image')
    expect(typedValue(CHOICES, '波形 (音声、振動)')).toBe('wave')
    expect(typedValue(CHOICES, 'におい')).toBe('におい')
    expect(typedValue(CHOICES, '  ')).toBe('')
  })

  it('選択肢の順に並べ, 自分の言葉は書いた順に後ろへ置く', () => {
    expect(orderedValues(CHOICES, ['におい', 'three_d', '味', 'image'])).toEqual([
      'image',
      'three_d',
      'におい',
      '味',
    ])
  })

  it('名前と説明から探し, 大文字と小文字, 全角と半角の違いを見ない', () => {
    const found = (text: string) => searchChoices(CHOICES, text).map((choice) => choice.value)
    expect(found('')).toEqual(['image', 'wave', 'three_d'])
    expect(found('3d')).toEqual(['three_d'])
    expect(found('３Ｄ　メッシュ')).toEqual(['three_d'])
    expect(found('gaussian')).toEqual(['three_d'])
    expect(found('音声')).toEqual(['wave'])
    expect(found('表')).toEqual([])
  })
})
