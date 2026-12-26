import { afterEach, describe, expect, it } from 'vitest'

import {
  draftKey,
  dropDraft,
  dropPartDrafts,
  forgetDrafts,
  loadDraft,
  sameDraft,
  saveDraft,
  typedKey,
} from './textDraft'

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

describe('dropPartDrafts', () => {
  const save = (question: string, text: string) =>
    saveDraft(draftKey('1', question), { text, base: '' })
  const read = (question: string) => loadDraft(draftKey('1', question))?.text

  it('消した段の書きかけを消し, 後ろの段の書きかけの番号を詰める', () => {
    save('issue.pain', '課題')
    save('ml.parts.0.what', '1 段目')
    save('ml.parts.1.what', '2 段目')
    save('ml.parts.2.what', '3 段目')
    save('ml.parts.10.what', '11 段目')
    saveDraft(typedKey(draftKey('1', 'ml.parts.2.keeps')), { text: '足していない文', base: '' })
    saveDraft(draftKey('2', 'ml.parts.1.what'), { text: '別の問題', base: '' })
    dropPartDrafts('1', 1)
    expect(read('issue.pain')).toBe('課題')
    expect(read('ml.parts.0.what')).toBe('1 段目')
    expect(read('ml.parts.1.what')).toBe('3 段目')
    expect(read('ml.parts.2.what')).toBeUndefined()
    expect(read('ml.parts.9.what')).toBe('11 段目')
    expect(read('ml.parts.10.what')).toBeUndefined()
    expect(loadDraft(typedKey(draftKey('1', 'ml.parts.1.keeps')))?.text).toBe('足していない文')
    expect(loadDraft(draftKey('2', 'ml.parts.1.what'))?.text).toBe('別の問題')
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
