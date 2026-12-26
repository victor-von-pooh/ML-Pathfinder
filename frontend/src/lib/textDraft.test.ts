import { afterEach, describe, expect, it } from 'vitest'

import { draftKey, dropDraft, forgetDrafts, loadDraft, sameDraft, saveDraft } from './textDraft'

afterEach(() => localStorage.clear())

describe('textDraft', () => {
  it('書きかけを残して読み, 消す', () => {
    const key = draftKey('aaaaaaaaaaaa', 'issue.pain')
    expect(key).toBe('pathfinder-draft:aaaaaaaaaaaa:issue.pain')
    expect(loadDraft(key)).toBeNull()
    saveDraft(key, { text: '書きかけ', base: '前の答え' })
    expect(loadDraft(key)).toEqual({ text: '書きかけ', base: '前の答え' })
    dropDraft(key)
    expect(loadDraft(key)).toBeNull()
  })

  it('壊れた値と形の違う値は読まない', () => {
    localStorage.setItem('pathfinder-draft:a:q', '{壊れた')
    expect(loadDraft('pathfinder-draft:a:q')).toBeNull()
    localStorage.setItem('pathfinder-draft:a:q', JSON.stringify({ text: 1, base: '' }))
    expect(loadDraft('pathfinder-draft:a:q')).toBeNull()
    localStorage.setItem('pathfinder-draft:a:q', JSON.stringify('文'))
    expect(loadDraft('pathfinder-draft:a:q')).toBeNull()
  })

  it('問題を消すと, その問題の書きかけだけを消す (識別子の前方が同じ別の問題は残す)', () => {
    saveDraft(draftKey('1', 'issue.pain'), { text: 'a', base: '' })
    saveDraft(draftKey('1', 'issue.owner'), { text: 'b', base: '' })
    saveDraft(draftKey('12', 'issue.pain'), { text: 'c', base: '' })
    saveDraft(draftKey('2', 'issue.pain'), { text: 'd', base: '' })
    localStorage.setItem('pathfinder-declined:1', '[]')
    forgetDrafts('1')
    expect(loadDraft(draftKey('1', 'issue.pain'))).toBeNull()
    expect(loadDraft(draftKey('1', 'issue.owner'))).toBeNull()
    expect(loadDraft(draftKey('12', 'issue.pain'))?.text).toBe('c')
    expect(loadDraft(draftKey('2', 'issue.pain'))?.text).toBe('d')
    expect(localStorage.getItem('pathfinder-declined:1')).toBe('[]')
  })
})

describe('sameDraft', () => {
  it('数の並びは, 区切りの前後の空白だけが違えば同じと見る', () => {
    expect(sameDraft('numbers', '0.1, 0.5', '0.1,0.5')).toBe(true)
    expect(sameDraft('numbers', ' 0.1 ,0.5 ', '0.1, 0.5')).toBe(true)
    expect(sameDraft('numbers', '0.1, 0.5', '0.1, 0.9')).toBe(false)
  })

  it('文は, 前後の空白だけが違えば同じと見る', () => {
    expect(sameDraft('text', '  廃棄が多い\n', '廃棄が多い')).toBe(true)
    expect(sameDraft('text', '廃棄が多い', '廃棄が少ない')).toBe(false)
    // 数の並びでない欄は, 区切りの空白の違いを同じと見ない
    expect(sameDraft('list', 'a,b', 'a, b')).toBe(false)
  })

  it('複数選ぶ問いは, 選んだものが同じなら順が違っても同じと見る', () => {
    expect(sameDraft('choices', 'image\nwave', 'wave\nimage')).toBe(true)
    expect(sameDraft('choices', 'image', 'image\nwave')).toBe(false)
  })
})
