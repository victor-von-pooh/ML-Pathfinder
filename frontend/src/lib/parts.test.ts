import { describe, expect, it } from 'vitest'

import { localOf, partKey } from './parts'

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
