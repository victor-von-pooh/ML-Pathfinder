import { describe, expect, it } from 'vitest'
import { shortPath } from './format'

describe('shortPath', () => {
  it('ホームの下を ~ にする', () => {
    expect(shortPath('/Users/alice/ml-projects/churn')).toBe('~/ml-projects/churn')
    expect(shortPath('/home/runner/work/x')).toBe('~/work/x')
    expect(shortPath('/Users/alice')).toBe('~')
    expect(shortPath('/Users/John Doe/x')).toBe('~/x')
  })

  it('/Users/Shared は縮めない', () => {
    expect(shortPath('/Users/Shared/data')).toBe('/Users/Shared/data')
  })

  it('名前の形で決めるので, ホームでない /home/datasets も ~ に縮む (限界)', () => {
    expect(shortPath('/home/datasets/x')).toBe('~/x')
  })

  it('ホームの外と相対パスはそのまま返す', () => {
    expect(shortPath('/private/tmp/x')).toBe('/private/tmp/x')
    expect(shortPath('outputs/dataset')).toBe('outputs/dataset')
    expect(shortPath('/Users')).toBe('/Users')
  })
})
