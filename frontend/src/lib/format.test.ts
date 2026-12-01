import { describe, expect, it } from 'vitest'
import { shortPath } from './format'

describe('shortPath', () => {
  it('ホームの下を ~ にする', () => {
    expect(shortPath('/Users/alice/ml-projects/churn')).toBe('~/ml-projects/churn')
    expect(shortPath('/home/runner/work/x')).toBe('~/work/x')
    expect(shortPath('/Users/alice')).toBe('~')
  })

  it('ホームの外と相対パスはそのまま返す', () => {
    expect(shortPath('/private/tmp/x')).toBe('/private/tmp/x')
    expect(shortPath('outputs/dataset')).toBe('outputs/dataset')
    expect(shortPath('/Users')).toBe('/Users')
  })
})
