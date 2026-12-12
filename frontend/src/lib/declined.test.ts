import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { forgetDeclined, useDeclined } from './declined'

afterEach(() => localStorage.clear())

describe('useDeclined', () => {
  it('問題が替わったら, 前の問題の組を使わずに替わった先の組を読む', () => {
    localStorage.setItem('pathfinder-declined:aaaaaaaaaaaa', JSON.stringify(['positive']))
    localStorage.setItem('pathfinder-declined:bbbbbbbbbbbb', JSON.stringify(['extra']))
    const { result, rerender } = renderHook(({ id }) => useDeclined(id), {
      initialProps: { id: 'aaaaaaaaaaaa' },
    })
    expect([...result.current[0]]).toEqual(['positive'])
    rerender({ id: 'bbbbbbbbbbbb' })
    expect([...result.current[0]]).toEqual(['extra'])
    // 替わった先で選んだ問いは, 替わった先の問題にだけ記録する
    act(() => result.current[1]('group_column'))
    expect([...result.current[0]]).toEqual(['extra', 'group_column'])
    expect(JSON.parse(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')!)).toEqual([
      'positive',
    ])
    expect(JSON.parse(localStorage.getItem('pathfinder-declined:bbbbbbbbbbbb')!)).toEqual([
      'extra',
      'group_column',
    ])
  })

  it('記録の無い問題では空の組から始める', () => {
    localStorage.setItem('pathfinder-declined:aaaaaaaaaaaa', JSON.stringify(['positive']))
    const { result, rerender } = renderHook(({ id }) => useDeclined(id), {
      initialProps: { id: 'aaaaaaaaaaaa' },
    })
    rerender({ id: 'cccccccccccc' })
    expect(result.current[0].size).toBe(0)
  })
})

describe('useDeclined の外す関数', () => {
  it('記録できた問いだけを外し, null で全て外して localStorage からも消す', () => {
    localStorage.setItem('pathfinder-declined:aaaaaaaaaaaa', JSON.stringify(['a', 'b', 'c']))
    const { result } = renderHook(() => useDeclined('aaaaaaaaaaaa'))
    act(() => result.current[2](['b']))
    expect([...result.current[0]]).toEqual(['a', 'c'])
    expect(JSON.parse(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')!)).toEqual([
      'a',
      'c',
    ])
    act(() => result.current[2](null))
    expect(result.current[0].size).toBe(0)
    expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull()
  })
})

describe('forgetDeclined', () => {
  it('消した問題の記録だけを消す', () => {
    localStorage.setItem('pathfinder-declined:aaaaaaaaaaaa', JSON.stringify(['positive']))
    localStorage.setItem('pathfinder-declined:bbbbbbbbbbbb', JSON.stringify(['extra']))
    forgetDeclined('aaaaaaaaaaaa')
    expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull()
    expect(localStorage.getItem('pathfinder-declined:bbbbbbbbbbbb')).not.toBeNull()
  })
})
