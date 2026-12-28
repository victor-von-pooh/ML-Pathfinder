import { describe, expect, it } from 'vitest'

import type { DataCheck } from '../api/types'
import { atLeastText, checkDuration, durationText, pickedCheck } from './dataCheck'

const BASE: DataCheck = {
  readable: true,
  reason: null,
  notes: [],
  bytes: 1000,
  files: 1,
  truncated: false,
  seconds: [0.1, 0.5],
  memory: [2000, 4000],
}

describe('pickedCheck', () => {
  it('読めない場所は理由だけを出して止める', () => {
    const result = pickedCheck({ ...BASE, readable: false, reason: '読めません。', seconds: null })
    expect(result).toEqual({ blocked: true, messages: [{ tone: 'error', text: '読めません。' }] })
  })

  it('列を選べば読めるかもしれないフォルダは止めずに, 列を選ぶ画面が開くことを伝える', () => {
    const result = pickedCheck({
      ...BASE,
      readable: false,
      reason: '読めません。',
      choosable: true,
    })
    expect(result.blocked).toBe(false)
    expect(result.messages[0]?.text).toContain('辺の両端の列を選ぶ画面')
  })

  it('小さいデータは何も出さない', () => {
    expect(pickedCheck(BASE)).toEqual({ blocked: false, messages: [] })
  })

  it('使わないものの通知を出す', () => {
    const note = '表のファイル 1 個 (labels.csv) は使っていません。'
    expect(pickedCheck({ ...BASE, notes: [note] }).messages).toEqual([
      { tone: 'warning', text: note },
    ])
  })

  it('大きい表は時間とメモリの目安を出す', () => {
    const gib = 1024 ** 3
    const result = pickedCheck({
      ...BASE,
      bytes: gib,
      seconds: [100, 500],
      memory: [2 * gib, 4 * gib],
    })
    expect(result.blocked).toBe(false)
    expect(result.messages.map((message) => message.text)).toEqual([
      '読むのに PC のメモリを 2.0 GB〜4.0 GB ほど使います。ほかのアプリを閉じてから入れてください。',
      'このデータは 1.0 GB あり、入れるのに 2〜9 分ほどかかります。保存先にコピーしてから、全体を読むためです。',
    ])
  })

  it('ファイルの多いフォルダは, ファイルの数で言う', () => {
    const result = pickedCheck({
      ...BASE,
      files: 2500,
      seconds: [400, 1000],
      memory: null,
    })
    expect(result.messages[0]?.text).toBe(
      'このフォルダにはファイルが 2,500 個あり、入れるのに 7〜17 分ほどかかります。保存先にコピーしてから、全体を読むためです。',
    )
  })

  it('数えきらなかったフォルダは, 件数を万の単位で「以上」, 時間を「〜分以上」で言う', () => {
    const result = pickedCheck({
      ...BASE,
      files: 100001,
      truncated: true,
      seconds: [400, 1000],
      memory: null,
    })
    expect(result.messages[0]?.text).toBe(
      'このフォルダにはファイルが 10 万個以上あり、入れるのに 6 分以上かかります。保存先にコピーしてから、全体を読むためです。',
    )
  })

  it('数えきらなかったフォルダで 1 万個に満たなければ, 件数をそのまま「以上」で言う', () => {
    const result = pickedCheck({
      ...BASE,
      files: 5000,
      truncated: true,
      seconds: [400, 1000],
      memory: null,
    })
    expect(result.messages[0]?.text).toBe(
      'このフォルダにはファイルが 5,000 個以上あり、入れるのに 6 分以上かかります。保存先にコピーしてから、全体を読むためです。',
    )
  })
})

describe('durationText', () => {
  it('1 分に満たなければ 1 分ほど, それ以上は分の幅', () => {
    expect(durationText([10, 40])).toBe('1 分ほど')
    expect(durationText([30, 90])).toBe('1〜2 分ほど')
  })

  it('120 分までは分, 120 分を超えると時間の単位で言う', () => {
    expect(durationText([3600, 7200])).toBe('60〜120 分ほど')
    expect(durationText([1800, 18000])).toBe('30 分〜5 時間ほど')
    expect(durationText([9000, 18000])).toBe('3〜5 時間ほど')
    expect(durationText([7300, 7400])).toBe('2〜3 時間ほど')
  })
})

describe('atLeastText', () => {
  it('短い方の時間を切り捨てて「以上」で言い, 120 分を超えると時間で言う', () => {
    expect(atLeastText(30)).toBe('1 分以上')
    expect(atLeastText(400)).toBe('6 分以上')
    expect(atLeastText(10000)).toBe('2 時間以上')
  })
})

describe('checkDuration', () => {
  it('数えきったかで, 幅か「以上」かを選ぶ', () => {
    expect(checkDuration({ ...BASE, seconds: [400, 1000] })).toBe('7〜17 分ほど')
    expect(checkDuration({ ...BASE, seconds: [400, 1000], truncated: true })).toBe('6 分以上')
    expect(checkDuration({ ...BASE, seconds: null })).toBe('')
  })
})
