import { describe, expect, it } from 'vitest'

import names from '../test/names.json'
import { JMA_SHAPE } from '../test/shapeSample'
import {
  draftOptions,
  draftProblems,
  initialDraft,
  noteText,
  sampleValues,
  withHeaderRow,
} from './shape'

/** 作る列の欄の名前を引く関数 (画面と同じく /api/names の params から. 表に無いキーはキーのまま) */
const paramName = (key: string): string => (names.params as Record<string, string>)[key] ?? key

describe('initialDraft', () => {
  it('案の読み方から始め, 使わない列にも列の名前の行の名前を入れる', () => {
    const draft = initialDraft(JMA_SHAPE, null)
    expect(draft.headerRow).toBe(2)
    expect(draft.dataStart).toBe(4)
    expect(draft.used).toEqual([true, true, false, false])
    expect(draft.names).toEqual([
      '年月日',
      '降水量の合計(mm)',
      '降水量の合計(mm).1',
      '降水量の合計(mm).2',
    ])
    expect(draft.derive).toEqual([])
  })

  it('今の読み方があれば, 名前と作る列をそこから戻す', () => {
    const draft = initialDraft(JMA_SHAPE, {
      header_row: 2,
      data_start: '4',
      columns: [0, 1],
      names: ['date', 'rain'],
      derive: { name: 'umbrella', column: 'rain', compare: '>=', value: 1 },
    })
    expect(draft.dataStart).toBe(4)
    expect(draft.names.slice(0, 2)).toEqual(['date', 'rain'])
    expect(draft.derive).toEqual([{ name: 'umbrella', position: 1, compare: '>=', value: '1' }])
  })
})

describe('列ごとの見本', () => {
  it('補足の行と値の見本を, 選んだ行から作る', () => {
    expect(noteText(JMA_SHAPE, 2, 4, 2)).toBe('現象なし情報')
    expect(sampleValues(JMA_SHAPE, 4, 1)).toEqual(['0', '3.5'])
  })
})

describe('withHeaderRow', () => {
  it('列の名前の行を変えると名前を作り直し, データの始まる行を後ろにずらす', () => {
    const draft = withHeaderRow(JMA_SHAPE, initialDraft(JMA_SHAPE, null), 4)
    expect(draft.dataStart).toBe(5)
    expect(draft.names[0]).toBe('2016/1/1')
  })

  it('変えた名前は, 列の名前の行を選び直しても残す', () => {
    const draft = initialDraft(JMA_SHAPE, null)
    draft.names[1] = 'rain'
    const moved = withHeaderRow(JMA_SHAPE, draft, 4)
    expect(moved.names[0]).toBe('2016/1/1')
    expect(moved.names[1]).toBe('rain')
  })
})

describe('draftProblems と draftOptions', () => {
  it('名前の重なりと, 作る列の足りない所を画面の文で返す', () => {
    const draft = initialDraft(JMA_SHAPE, null)
    draft.names[1] = '年月日'
    draft.derive = [{ name: '', position: null, compare: '>=', value: '' }]
    expect(draftProblems(draft, paramName)).toEqual([
      '同じ名前の列があります: 年月日。',
      '1 番目の作る列に名前を付けてください。',
      '1 番目の作る列の元の列を、使う列から選んでください。',
      '1 番目の作る列の比べる値を書いてください。',
    ])
  })

  it('作る列の名前の重なりも, 欄の名前を名前の表から引いて返す', () => {
    const draft = initialDraft(JMA_SHAPE, null)
    draft.names[0] = 'date'
    draft.names[1] = 'rain'
    draft.derive = [{ name: 'rain', position: 1, compare: '>=', value: '1' }]
    expect(draftProblems(draft, paramName)).toEqual(['作る列の名前「rain」は、他の列と同じです。'])
  })

  it('名前の表を読めなかったときは, 欄の名前をキーのまま出す', () => {
    const draft = initialDraft(JMA_SHAPE, null)
    draft.names[0] = 'date'
    draft.names[1] = 'rain'
    draft.derive = [{ name: 'rain', position: 1, compare: '>=', value: '' }]
    expect(draftProblems(draft, (key) => key)).toEqual([
      'name「rain」は、他の列と同じです。',
      '1 番目の作る列のvalueを書いてください。',
    ])
  })

  it('使う列の位置, 名前, 列の名前の行の文字, 作る列を ML-EDA の設定にする', () => {
    const draft = initialDraft(JMA_SHAPE, null)
    draft.names[0] = 'date'
    draft.names[1] = ' rain '
    draft.derive = [{ name: 'umbrella', position: 1, compare: '>=', value: '1' }]
    expect(draftProblems(draft, paramName)).toEqual([])
    expect(draftOptions(JMA_SHAPE, draft)).toEqual({
      header_row: 2,
      data_start: 4,
      columns: [0, 1],
      names: ['date', 'rain'],
      headers: ['年月日', '降水量の合計(mm)'],
      derive: [{ name: 'umbrella', column: 'rain', compare: '>=', value: '1' }],
    })
  })

  it('列の名前の行が無ければ, header_row と headers を送らない', () => {
    const draft = withHeaderRow(JMA_SHAPE, initialDraft(JMA_SHAPE, null), null)
    const options = draftOptions(JMA_SHAPE, draft)
    expect(options).not.toHaveProperty('header_row')
    expect(options).not.toHaveProperty('headers')
    expect(options.names).toEqual(['列1', '列2'])
  })
})
