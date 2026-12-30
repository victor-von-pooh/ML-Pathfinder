import { describe, expect, it } from 'vitest'

import type { Problem, ProblemPart } from '../api/types'

import { localOf, partKey, partProblem, partTitle } from './parts'

describe('段の場所の識別子', () => {
  it('段の問いを段の番号と段が 1 つの問題での識別子に分ける', () => {
    expect(localOf('ml.parts.2.task')).toEqual({ part: 2, local: 'ml.parts.0.task' })
    expect(localOf('ml.parts.1.data.source')).toEqual({ part: 1, local: 'data.source' })
    expect(localOf('ml.parts.1.information.known')).toEqual({
      part: 1,
      local: 'information.known',
    })
    // 課題に 1 つの問いと, 段が 1 つの問題の手元のデータはそのまま
    expect(localOf('issue.pain')).toEqual({ part: null, local: 'issue.pain' })
    expect(localOf('data.source')).toEqual({ part: null, local: 'data.source' })
  })

  it('段が 1 つの問題での識別子を段の場所にする', () => {
    expect(partKey(1, 'ml.parts.0.task')).toBe('ml.parts.1.task')
    expect(partKey(1, 'data.source')).toBe('ml.parts.1.data.source')
    expect(partKey(1, 'action.decision')).toBe('action.decision')
  })
})

describe('段の並びに出す段の題', () => {
  // 題に使う値だけを持つ段
  const part = (index: number, name: string | null) => ({ index, name }) as ProblemPart

  it('名前を「<段の順> 段目」の後に「」で囲んで付ける', () => {
    expect(partTitle(part(1, '傘'))).toBe('2 段目「傘」')
  })

  it('名前が既定の「<段の順> 段目」か無いときは, 番号が 2 つ並ばないよう名前を付けない', () => {
    expect(partTitle(part(0, '1 段目'))).toBe('1 段目')
    expect(partTitle(part(2, null))).toBe('3 段目')
  })

  it('既定の形でも, 順と違う番号の名前は名前として付ける', () => {
    expect(partTitle(part(0, '2 段目'))).toBe('1 段目「2 段目」')
  })
})

describe('1 つの段だけを見る問題', () => {
  it('元にする公開のモデルは, その段のもの', () => {
    const base = {
      text: 'a の最後の層',
      revision: null,
      kind_name: '画像',
      example: null,
      drafted: false,
    }
    const part = { index: 1, name: null, open_errors: [], base } as unknown as ProblemPart
    const problem = { name: '傘', questions: [], findings: [], base: null } as unknown as Problem
    expect(partProblem(problem, part).base).toBe(base)
  })
})
