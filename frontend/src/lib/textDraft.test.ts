import { afterEach, describe, expect, it } from 'vitest'

import { draftKey, dropDraft, forgetDrafts, loadDraft, saveDraft } from './textDraft'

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
