import { describe, expect, it } from 'vitest'

import type { Finding, Question } from '../api/types'
import { isTodo, nextTodo, splitTodo } from './findings'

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

  it('分けた後の最初の問いを, 問いの並びの順で返す', () => {
    const questions = [question('x', false), ...QUESTIONS]
    const { todo, rest } = splitTodo(questions, [error('a'), error('b'), error('x')])
    expect(rest.map((f) => f.id)).toEqual(['b'])
    // 1 つの問いに付いた 2 つのエラーは 1 問と数える
    expect(splitTodo(questions, [error('a'), error('a')]).todo).toHaveLength(1)
    expect(nextTodo(questions, todo)?.id).toBe('x')
    expect(nextTodo(questions, [])).toBeUndefined()
  })
})
