import { describe, expect, it } from 'vitest'

import type { Finding, Problem, Question } from '../api/types'
import {
  isTodo,
  laterUse,
  nextInPart,
  nextInSection,
  pendingSummary,
  sourceFirst,
  splitTodo,
} from './findings'

function question(id: string, answered: boolean, applies = true, required = true): Question {
  return {
    id,
    section: 1,
    kind: 'text',
    title: id,
    help: '',
    required,
    choices: [],
    value: answered ? 'x' : null,
    answered,
    applies,
    multiline: false,
  }
}

const QUESTIONS = [
  question('a', false),
  question('b', true),
  question('c', false, false),
  question('d', false, true, false),
]
const error = (id: string): Finding => ({ level: 'error', id, message: 'm' })

describe('isTodo', () => {
  it('答えていない問いのエラーだけを, まだ答えていない問いとする', () => {
    expect(isTodo(QUESTIONS, error('a'))).toBe(true)
    // 答えた問いのエラー, 今は問わない問いのエラー, 問いでない場所のエラーは直すところ
    expect(isTodo(QUESTIONS, error('b'))).toBe(false)
    expect(isTodo(QUESTIONS, error('c'))).toBe(false)
    expect(isTodo(QUESTIONS, error('data'))).toBe(false)
    // 任意の問いに条件付きで付くエラーは, 理由を出すために直すところ
    expect(isTodo(QUESTIONS, error('d'))).toBe(false)
    // エラーでない確認は数えない
    expect(isTodo(QUESTIONS, { level: 'warning', id: 'a', message: 'm' })).toBe(false)
  })

  it('答えていない問いのエラーは, 同じ問いなら 1 件と数える', () => {
    const questions = [question('x', false), ...QUESTIONS]
    const { todo, rest } = splitTodo(questions, [error('a'), error('b'), error('x')])
    expect(todo.map((f) => f.id)).toEqual(['a', 'x'])
    expect(rest.map((f) => f.id)).toEqual(['b'])
    // 1 つの問いに付いた 2 つのエラーは 1 問と数える
    expect(splitTodo(questions, [error('a'), error('a')]).todo).toHaveLength(1)
  })
})

describe('pendingSummary', () => {
  const at = (q: Question, section: number): Question => ({ ...q, section })
  const isSource = (id: string) => id.endsWith('data.source')
  // 6 の節に流れで問う任意の問い (unknown) が残り, 7 の節に必須の問い (cost) が残る
  const questions = [
    at(question('known', true), 6),
    at(question('unknown', false, true, false), 6),
    at(question('cost', false), 7),
    at(question('hidden', false, false), 7),
  ]
  const nextIn =
    (pending: Set<string>, part: number | null = null) =>
    (section: number) =>
      nextInPart(questions, pending, section, isSource, part).next

  it('前の節に流れで問う任意の問いが残っていても, 必須の問いが残る最初の節の問いを指す', () => {
    const pending = new Set(['unknown', 'cost'])
    const { count, next } = pendingSummary(questions, pending, nextIn(pending))
    expect(count).toBe(2)
    expect(next?.id).toBe('cost')
  })

  it('必須の問いが残らなければ, 流れで問う任意の問いを指す', () => {
    const answered = questions.map((q) => (q.id === 'cost' ? { ...q, answered: true } : q))
    const pending = new Set(['unknown'])
    const pick = (section: number) => nextInPart(answered, pending, section, isSource, null).next
    expect(pendingSummary(answered, pending, pick).next?.id).toBe('unknown')
  })

  it('「答えない」を選んで候補から外れた問いは, 数えずに次の節を指す', () => {
    const pending = new Set(['cost'])
    const { count, next } = pendingSummary(questions, pending, nextIn(pending))
    expect(count).toBe(1)
    expect(next?.id).toBe('cost')
  })

  it('今は問わない問いと, 候補が空のときは数えない', () => {
    const hidden = new Set(['hidden'])
    expect(pendingSummary(questions, hidden, nextIn(hidden)).count).toBe(0)
    expect(pendingSummary(questions, new Set(), nextIn(new Set())).next).toBeUndefined()
  })

  it('段に分けた問題で段を選んで開いたときは, 数は全ての段の合計で, 開いた段の問いを指す', () => {
    const parts = [
      at(question('ml.parts.0.baseline', false), 5),
      at(question('ml.parts.1.baseline', false), 5),
      at(question('ml.parts.1.metric', false), 8),
    ]
    const pending = new Set(parts.map((q) => q.id))
    const pick = (part: number | null) => (section: number) =>
      nextInPart(parts, pending, section, isSource, part).next
    expect(pendingSummary(parts, pending, pick(1))).toMatchObject({
      count: 3,
      next: { id: 'ml.parts.1.baseline' },
    })
    expect(pendingSummary(parts, pending, pick(0)).next?.id).toBe('ml.parts.0.baseline')
    // 開いた段の問いが節に残っていなければ, 他の段の問いを指す
    const rest = new Set(['ml.parts.0.baseline', 'ml.parts.1.metric'])
    const other = (section: number) => nextInPart(parts, rest, section, isSource, 1).next
    expect(pendingSummary(parts, rest, other).next?.id).toBe('ml.parts.0.baseline')
  })

  it('最初の必須の問いより前に入れていない手元のデータの欄があれば, データの欄を指す', () => {
    const withSource = [
      at(question('data.source', false, true, false), 5),
      at(question('target', false), 5),
    ]
    const pending = new Set(['target'])
    const pick = (section: number) => nextInPart(withSource, pending, section, isSource, null).next
    expect(pendingSummary(withSource, pending, pick)).toMatchObject({
      count: 1,
      next: { id: 'data.source' },
    })
  })
})

describe('nextInSection', () => {
  const isSource = (id: string) => id === 'source'
  const source = question('source', false, true, false)

  it('手元のデータの欄が必須の問いより前なら, 先に答える問いにする', () => {
    const questions = [source, question('a', false), question('b', false)]
    const { first, next } = nextInSection(questions, new Set(['a', 'b']), 1, isSource)
    expect(first?.id).toBe('a')
    expect(next?.id).toBe('source')
  })

  it('必須の問いが残っていなければ, 手元のデータの欄も次に答える問いにしない', () => {
    const questions = [question('a', true), source]
    const { first, next } = nextInSection(questions, new Set(), 1, isSource)
    expect(first).toBeUndefined()
    expect(next).toBeUndefined()
  })

  it('手元のデータの欄が必須の問いより後なら, 必須の問いを先にする', () => {
    const questions = [question('a', false), source]
    expect(nextInSection(questions, new Set(['a']), 1, isSource).next?.id).toBe('a')
  })

  it('ほかの節の問いは見ない', () => {
    const other = { ...question('z', false), section: 2 }
    expect(nextInSection([other], new Set(['z']), 1, isSource).next).toBeUndefined()
  })
})

describe('sourceFirst', () => {
  const part = (data_needed?: boolean) => ({ data_needed }) as Problem['parts'][number]

  it('データの分析が要らない問題では, 手元のデータの欄を先にしない', () => {
    const isFirst = sourceFirst({ data_needed: false, parts: [] })
    const questions = [question('data.source', false, true, false), question('baseline', false)]
    const { first, next } = nextInSection(questions, new Set(['baseline']), 1, isFirst)
    expect(first?.id).toBe('baseline')
    expect(next?.id).toBe('baseline')
  })

  it('データの分析が要る問題と値の無い古いバックエンドでは, 手元のデータの欄を先にする', () => {
    expect(sourceFirst({ data_needed: true, parts: [] })('data.source')).toBe(true)
    expect(sourceFirst({ parts: [] })('data.source')).toBe(true)
    expect(sourceFirst({ data_needed: true, parts: [] })('baseline')).toBe(false)
  })

  it('段に分けた問題では, その段の値で決める', () => {
    const isFirst = sourceFirst({ data_needed: true, parts: [part(true), part(false)] })
    expect(isFirst('ml.parts.0.data.source')).toBe(true)
    expect(isFirst('ml.parts.1.data.source')).toBe(false)
  })
})

describe('laterUse', () => {
  it('結論の文に使う問題の言葉の問いだけに, 使い道を返す', () => {
    expect(laterUse('action.terms.action')).toContain('誰に何をするか')
    expect(laterUse('action.terms.unit')).toContain('数え方')
    expect(laterUse('action.terms.loss_unit')).toContain('単位が付きます')
    expect(laterUse('action.basis')).toBeNull()
    expect(laterUse('verification.success')).toBeNull()
  })
})
