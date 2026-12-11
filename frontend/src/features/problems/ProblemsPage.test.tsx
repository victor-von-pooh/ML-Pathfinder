import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { StageContext } from '../../lib/stage'
import { ProblemsPage } from './ProblemsPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 問題が 1 つも無い一覧を出す (embedded は ML-Studio の下か) */
function renderEmpty(embedded: boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json([]))),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StageContext.Provider
        value={{
          project: null,
          onProjectChange: () => undefined,
          onProjectsChange: () => undefined,
          embedded,
          onProgressChange: () => undefined,
        }}
      >
        <MemoryRouter>
          <ProblemsPage />
        </MemoryRouter>
      </StageContext.Provider>
    </QueryClientProvider>,
  )
}

describe('ProblemsPage の空の一覧', () => {
  it('ML-Studio の下では 5 つの段階の流れと, チュートリアルへの案内を出す', async () => {
    renderEmpty(true)
    const flow = await screen.findByRole('list', { name: '5 つの段階の流れ' })
    expect(flow.querySelectorAll('li')).toHaveLength(5)
    expect(screen.getByRole('link', { name: 'ML-Studio のチュートリアル' })).toHaveAttribute(
      'href',
      'https://github.com/victor-von-pooh/ML-Studio/blob/main/docs/TUTORIAL.md',
    )
    expect(flow.querySelector('li')).toHaveTextContent(
      '問題の設定: 問題を作り、手元のデータを入れて問いに答える。答えがそろったら「書き出す」を押す',
    )
  })

  it('単独では段階の流れを出さない', async () => {
    renderEmpty(false)
    expect(await screen.findByText('まだ問題がありません')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '5 つの段階の流れ' })).toBeNull()
  })

  it('問題を一覧から選ぶ欄は, 作る欄と取り込む欄だけで, 決まった問題の一覧を出さない', async () => {
    renderEmpty(true)
    expect(await screen.findByRole('button', { name: '作る' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /problem.yaml を選ぶ/ })).toBeInTheDocument()
    expect(screen.queryByText(/見本/)).toBeNull()
  })
})
