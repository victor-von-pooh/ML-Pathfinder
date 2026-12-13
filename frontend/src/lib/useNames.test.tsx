import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

import { ApiContext, createApi } from '../api/client'
import type { Names } from '../api/types'
import { useQuotedStep } from './useNames'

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
  const wrapper = wrapperWith(() => Promise.resolve({ steps: { lag: 'ラグと移動平均' } }))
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
