import { describe, expect, it } from 'vitest'

import type { Choice, Question } from '../api/types'
import { sameDraft } from './textDraft'
import {
  BLANK_USE,
  blankUse,
  currentRows,
  missingIn,
  receivedList,
  receivedOf,
  renamedRows,
  rowsText,
  textRows,
  usesText,
} from './uses'

const CHOICES: Choice[] = [
  { value: 'representation', label: '表現 (潜在ベクトル、埋め込み)' },
  { value: 'model', label: '学習済みのモデル (固定して使う)' },
]

const QUESTION = { id: 'ml.parts.2.uses', choices: CHOICES, parts: ['潜在空間', '教師'] }

describe('uses', () => {
  it('値 (英字) でなく言葉で出し, 使い方があれば括弧に入れる. 崩れた行は出さない', () => {
    expect(
      receivedList(CHOICES, [
        { part: '潜在空間', gives: 'representation', how: '固定して入力に' },
        { part: '教師', gives: '話し方の癖' },
        { part: '教師' },
        'model',
      ]),
    ).toEqual(['「潜在空間」の表現 (固定して入力に)', '「教師」の話し方の癖'])
    expect(receivedList(CHOICES, { part: '教師' })).toEqual([])
  })

  it('保存した答えは書きかけの文にして戻せる. 読めない書きかけは空にする', () => {
    const value = [{ part: '教師', gives: 'model' }]
    expect(textRows(usesText(value))).toEqual([
      { part: '教師', gives: 'model', how: '', own: false },
    ])
    expect(usesText(null)).toBe('')
    expect(textRows('壊れた文')).toEqual([])
  })

  it('空白と空の行だけの違いは, 同じ答えと見る', () => {
    const saved = usesText([{ part: '教師', gives: 'model', how: '固定' }])
    const typed = [{ part: '教師', gives: 'model', how: ' 固定 ', own: false }, BLANK_USE]
    expect(sameDraft('uses', rowsText(typed), saved)).toBe(true)
    expect(sameDraft('uses', rowsText([{ ...typed[0]!, how: '' }]), saved)).toBe(false)
  })

  it('選択肢の名前を自分の言葉で書いたら, その選択肢の値にする', () => {
    const row = { part: '教師', gives: ' 表現 ', how: ' ', own: true }
    expect(receivedOf(CHOICES, row)).toEqual({ part: '教師', gives: 'representation' })
  })

  it('選べる段が 1 つのときは, 選んである段だけの行を空と見る', () => {
    const row = { ...BLANK_USE, part: '教師' }
    expect(blankUse(row, ['教師'])).toBe(true)
    expect(blankUse(row, ['潜在空間', '教師'])).toBe(false)
    expect(blankUse({ ...row, own: true }, ['教師'])).toBe(false)
  })

  it('段か受け取るものが足りない最初の行と, 移る先の入力を返す', () => {
    const question = QUESTION as unknown as Question
    const full = { part: '教師', gives: 'model', how: '', own: false }
    expect(missingIn(question, [full, BLANK_USE])).toBeNull()
    expect(missingIn(question, [{ ...full, part: '' }])).toEqual({
      row: 0,
      field: 'part',
      target: 'q-ml.parts.2.uses',
    })
    expect(missingIn(question, [full, { ...full, gives: ' ', own: true }])).toEqual({
      row: 1,
      field: 'gives',
      target: 'q-ml.parts.2.uses-1-own',
    })
  })
  it('段の名前が変わったら, 書きかけの行も新しい名前にする. 段の数が違えば触らない', () => {
    const rows = [
      { part: '1 段目', gives: 'model', how: '', own: false },
      { part: '', gives: '', how: '', own: false },
    ]
    const renamed = renamedRows(rows, ['1 段目', '教師'], ['潜在空間', '教師'])
    expect(renamed.map((row) => row.part)).toEqual(['潜在空間', ''])
    expect(renamedRows(rows, ['1 段目', '教師'], ['教師'])).toEqual(rows)
    // 消した段の位置に後ろの段が詰めて来たときは, 名前の変更とみなさない
    expect(renamedRows(rows, ['1 段目', '教師'], ['教師', '生徒'])).toEqual(rows)
  })

  it('今は無い段を指す行は, 段だけを選んでいない形に戻す', () => {
    const rows = [
      { part: '教師', gives: 'model', how: '蒸留する', own: false },
      { part: '潜在空間', gives: 'model', how: '', own: false },
    ]
    expect(currentRows(rows, ['潜在空間'])).toEqual([{ ...rows[0]!, part: '' }, rows[1]])
  })
})
