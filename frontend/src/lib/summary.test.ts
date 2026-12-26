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

  it('ほかの段から受け取るものは, 段の名前と選択肢の短い名前, 使い方を出す', () => {
    const choices = [{ value: 'representation', label: '表現 (潜在ベクトル、埋め込み)' }]
    const value = [
      { part: '潜在空間', gives: 'representation', how: '固定して入力に' },
      { part: '教師', gives: '出力の分布' },
    ]
    expect(answerSummary({ ...BASE, kind: 'uses', choices, value })).toBe(
      '「潜在空間」の表現 (固定して入力に)、「教師」の出力の分布',
    )
    expect(answerSummary({ ...BASE, kind: 'uses', choices, value: 'x' })).toBe('回答済み')
  })

  it('複数選ぶ問いは, 値 (英字) でなく選択肢の短い名前を「、」でつなぎ, 自分の言葉はそのまま出す', () => {
    const choices = [
      { value: 'scene', label: '観測の元になった状態 (場面の 3D、元の信号)' },
      { value: 'model', label: 'モデル (基盤モデルなど)' },
    ]
    const value = ['scene', 'model', '図鑑']
    expect(answerSummary({ ...BASE, kind: 'choices', choices, value })).toBe(
      '観測の元になった状態、モデル、図鑑',
    )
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

  it('空の文と空の並びは「回答済み」にし, 長い選択肢の名前はそのまま返す (切り詰めは画面で行う)', () => {
    expect(answerSummary({ ...BASE, value: '  ' })).toBe('回答済み')
    expect(answerSummary({ ...BASE, kind: 'columns', value: [] })).toBe('回答済み')
    const label = '予測する (正解が 1 つに決まるものを当てる。値、クラス、領域、3D の形、異常も)'
    const choices = [{ value: 'predict', label }]
    expect(answerSummary({ ...BASE, kind: 'choice', choices, value: 'predict' })).toBe(label)
  })
})
