import { describe, expect, it } from 'vitest'
import type { Problem, Question } from '../api/types'
import { fileName, nextSectionText, shortPath, typeCause } from './format'

describe('fileName', () => {
  it('最後の名前を返す. 末尾の区切りは外し, \\ の区切りも分ける', () => {
    expect(fileName('/data/sales.csv')).toBe('sales.csv')
    expect(fileName('/data/images/')).toBe('images')
    expect(fileName('C:\\data\\sales.csv')).toBe('sales.csv')
    expect(fileName('sales.csv')).toBe('sales.csv')
  })

  it('空の文字と区切りだけのパスは, そのまま返す', () => {
    expect(fileName('')).toBe('')
    expect(fileName('/')).toBe('/')
  })
})

describe('shortPath', () => {
  it('ホームの下を ~ にする', () => {
    expect(shortPath('/Users/alice/ml-projects/churn', '/Users/alice')).toBe('~/ml-projects/churn')
    expect(shortPath('/home/runner/work/x', '/home/runner')).toBe('~/work/x')
    expect(shortPath('/Users/alice', '/Users/alice')).toBe('~')
    expect(shortPath('/Users/John Doe/x', '/Users/John Doe')).toBe('~/x')
    expect(shortPath('/Users/alice/x', '/Users/alice/')).toBe('~/x')
  })

  it('ホームでない場所は, 名前の形が似ていても縮めない', () => {
    expect(shortPath('/home/datasets/x', '/home/runner')).toBe('/home/datasets/x')
    expect(shortPath('/Users/Shared/data', '/Users/alice')).toBe('/Users/Shared/data')
    expect(shortPath('/Users/alice2/x', '/Users/alice')).toBe('/Users/alice2/x')
  })

  it('ホームを受け取るまでと受け取れないときは, 全体のパスのまま返す', () => {
    expect(shortPath('/Users/alice/x')).toBe('/Users/alice/x')
    expect(shortPath('/Users/alice/x', null)).toBe('/Users/alice/x')
    expect(shortPath('/Users/alice/x', '')).toBe('/Users/alice/x')
    expect(shortPath('/Users/alice/x', '/')).toBe('/Users/alice/x')
  })

  it('ホームの外と相対パスはそのまま返す', () => {
    expect(shortPath('/private/tmp/x', '/Users/alice')).toBe('/private/tmp/x')
    expect(shortPath('outputs/dataset', '/Users/alice')).toBe('outputs/dataset')
  })
})

describe('nextSectionText', () => {
  it('止まった節と, その節に残る問いの数を書く', () => {
    expect(nextSectionText(0, 3, 10, false)).toBe('これから答える')
    expect(nextSectionText(0, 2, 10, true)).toBe('次は 1 の節 (全体で残り 2 問)')
    expect(nextSectionText(1, 1, 10, true)).toBe('次は 2 の節 (全体で残り 1 問)')
    expect(nextSectionText(10, 0, 10, true)).toBe('全ての節に答えた')
  })

  it('読めない問題 (節の数が 0) は, これから答えるとする', () => {
    expect(nextSectionText(0, 0, 0, false)).toBe('これから答える')
  })
})

describe('typeCause', () => {
  /** 問いだけを持つ問題 (typeCause は問いだけを見る) */
  const problemOf = (questions: Partial<Question>[]) => ({ questions }) as unknown as Problem
  const question = (id: string, answered: boolean, applies = true): Partial<Question> => ({
    id,
    answered,
    applies,
  })

  it('型で答えが入った問いの数を書き, 後ろに増えた数の文が続く形にする', () => {
    const before = problemOf([question('a', false), question('b', false), question('c', true)])
    const after = problemOf([
      question('a', true),
      question('b', true),
      question('c', true),
      question('d', false),
    ])
    expect(typeCause(before, after)).toBe('型を選んで 2 問に答えが入りました。この答えによって、')
  })

  it('型の答えから決まっただけの問いは数えない', () => {
    const before = problemOf([question('role', false), question('keeps', false)])
    const after = problemOf([question('role', true), { ...question('keeps', true), derived: true }])
    expect(typeCause(before, after)).toBe('型を選んで 1 問に答えが入りました。この答えによって、')
  })

  it('型を外したときは, 外したことを書く', () => {
    const typed = (value: string | null) =>
      ({ questions: [], part_types: [{ types: [], state: { value } }] }) as unknown as Problem
    expect(typeCause(typed('forecasting'), typed(null))).toBe('型を外したので、')
  })

  it('答えが入った問いが無ければ, 型を選んだことだけを書く', () => {
    const same = problemOf([question('a', true)])
    expect(typeCause(same, same)).toBe('型を選んだので、')
  })
})
