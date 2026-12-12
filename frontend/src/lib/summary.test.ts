import { describe, expect, it } from 'vitest'
import type { Question } from '../api/types'
import { answerSummary } from './summary'

// 答えた問い (テスト用に一部)
const BASE: Question = {
  id: 'issue.pain',
  section: 1,
  kind: 'text',
  title: '何に困っていますか',
  help: '',
  required: true,
  choices: [],
  value: null,
  answered: true,
  applies: true,
  multiline: true,
}

describe('answerSummary', () => {
  it('文は改行を空白にして 1 行にする', () => {
    expect(answerSummary({ ...BASE, value: '廃棄が多い\n夕方に品切れ' })).toBe(
      '廃棄が多い 夕方に品切れ',
    )
  })

  it('選択肢は名前, はいかいいえはその言葉, 意思決定は型の名前で出す', () => {
    const choices = [{ value: 'predict', label: '予測する' }]
    expect(answerSummary({ ...BASE, kind: 'choice', choices, value: 'predict' })).toBe('予測する')
    expect(answerSummary({ ...BASE, kind: 'boolean', value: false })).toBe('いいえ')
    const types = [{ value: 'none', label: '意思決定しない' }]
    expect(
      answerSummary({ ...BASE, kind: 'decision', choices: types, value: { type: 'none' } }),
    ).toBe('意思決定しない')
  })

  it('列と打ち手の並びは「、」でつなぎ, 形の決まらない答えは「回答済み」にする', () => {
    expect(answerSummary({ ...BASE, kind: 'columns', value: ['store', 'item'] })).toBe(
      'store、item',
    )
    const levers = [
      { cause: '勘', lever: '予測から決める', ml: true },
      { cause: '遅い', lever: '時刻を決める', ml: false },
    ]
    expect(answerSummary({ ...BASE, kind: 'levers', value: levers })).toBe(
      '予測から決める、時刻を決める',
    )
    expect(answerSummary({ ...BASE, kind: 'links', value: [{ part: 'a' }] })).toBe('回答済み')
    expect(answerSummary({ ...BASE, kind: 'number', value: 3 })).toBe('3')
  })
})
