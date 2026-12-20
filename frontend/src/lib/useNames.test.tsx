import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

import { ApiContext, createApi } from '../api/client'
import type { Names } from '../api/types'
import { useDecisionFieldName, useKindName, useNameOf, useQuotedStep } from './useNames'

/** 空の名前の表 (テストごとに使う表だけを入れる) */
const EMPTY: Names = {
  steps: {},
  kinds: {},
  options: {},
  params: {},
  decision_fields: {},
  decision_type_fields: {},
  effect_units: {},
  decision_types: {},
  metrics: {},
}

/** /api/names の応答を差し替えた API の下で描く */
function wrapperWith(names: () => Promise<Names>) {
  const api = { ...createApi('/api'), names }
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ApiContext.Provider value={api}>{children}</ApiContext.Provider>
      </QueryClientProvider>
    )
  }
}

it('手順の名前を読むまではキーのまま, 読んだらバックエンドの名前を「」で囲む', async () => {
  const wrapper = wrapperWith(() => Promise.resolve({ ...EMPTY, steps: { lag: 'ラグと移動平均' } }))
  const { result } = renderHook(() => useQuotedStep(), { wrapper })
  expect(result.current('lag')).toBe('「lag」')
  await waitFor(() => expect(result.current('lag')).toBe('「ラグと移動平均」'))
  // 表に無い手順と, `toString` のような Object の組み込みの名前は, キーのまま
  expect(result.current('toString')).toBe('「toString」')
})

it('名前を読めなければキーのまま', async () => {
  const names = vi.fn(() => Promise.reject(new Error('失敗')))
  const { result } = renderHook(() => useQuotedStep(), { wrapper: wrapperWith(names) })
  await waitFor(() => expect(names).toHaveBeenCalled())
  expect(result.current('one_hot')).toBe('「one_hot」')
})

it('データの種類の名前を読むまではキーのまま, 読んだらバックエンドの名前を出す', async () => {
  const wrapper = wrapperWith(() =>
    Promise.resolve({ ...EMPTY, kinds: { pointcloud: '点群', capture: '多視点の撮影' } }),
  )
  const { result } = renderHook(() => useKindName(), { wrapper })
  expect(result.current('pointcloud')).toBe('pointcloud')
  await waitFor(() => expect(result.current('pointcloud')).toBe('点群'))
  expect(result.current('capture')).toBe('多視点の撮影')
  expect(result.current('toString')).toBe('toString')
})

it('表を選んで名前を引き, 読むまでと表に無いキーはキーのまま', async () => {
  const wrapper = wrapperWith(() =>
    Promise.resolve({
      ...EMPTY,
      options: { header: '列の名前の行' },
      params: { time: '時刻の列' },
    }),
  )
  const { result } = renderHook(() => [useNameOf('options'), useNameOf('params')] as const, {
    wrapper,
  })
  expect(result.current[0]('header')).toBe('header')
  await waitFor(() => expect(result.current[0]('header')).toBe('列の名前の行'))
  expect(result.current[1]('time')).toBe('時刻の列')
  expect(result.current[1]('toString')).toBe('toString')
})

it('意思決定の型の名前を読むまではキーのまま, 読んだら ML-Quest の名前を出す', async () => {
  const wrapper = wrapperWith(() =>
    Promise.resolve({ ...EMPTY, decision_types: { triage: '振り分ける' } }),
  )
  const { result } = renderHook(() => useNameOf('decision_types'), { wrapper })
  expect(result.current('triage')).toBe('triage')
  await waitFor(() => expect(result.current('triage')).toBe('振り分ける'))
})

it('意思決定の欄の名前は, 型ごとの名前を先に引き, 無ければ欄の名前を引く', async () => {
  const wrapper = wrapperWith(() =>
    Promise.resolve({
      ...EMPTY,
      decision_fields: { budget: '行動する件数の上限', positive: '当たりのクラス' },
      decision_type_fields: { treat: { budget: '配る数の上限' } },
    }),
  )
  const { result } = renderHook(() => useDecisionFieldName(), { wrapper })
  expect(result.current('budget', 'treat')).toBe('budget')
  await waitFor(() => expect(result.current('budget', 'treat')).toBe('配る数の上限'))
  expect(result.current('budget')).toBe('行動する件数の上限')
  expect(result.current('positive', 'treat')).toBe('当たりのクラス')
  expect(result.current('toString', 'toString')).toBe('toString')
})
