import { describe, expect, it } from 'vitest'
import { nextSectionText, shortPath } from './format'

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
