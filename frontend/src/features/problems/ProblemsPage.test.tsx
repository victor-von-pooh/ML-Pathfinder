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

/** 問題が 1 つも無い一覧を出す (embedded は殻の下か) */
function renderEmpty(embedded: boolean) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(
        Response.json(
          String(input).endsWith('/info')
            ? { examples: ['見本', '問い合わせの振り分け (機械学習を使わない)'] }
            : [],
        ),
      ),
    ),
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
  it('殻の下では 5 つの段階の流れと, 見本から試す案内を出す', async () => {
    renderEmpty(true)
    const flow = await screen.findByRole('list', { name: '5 つの段階の流れ' })
    expect(flow.querySelectorAll('li')).toHaveLength(5)
    expect(screen.getByText(/まず「見本を開く」から試してください/)).toBeInTheDocument()
    expect(screen.getByText(/make samples/)).toBeInTheDocument()
  })

  it('単独では段階の流れを出さない', async () => {
    renderEmpty(false)
    expect(await screen.findByText('まだ問題がありません')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '5 つの段階の流れ' })).toBeNull()
  })

  it('見本のボタンは, 名前が折れても高さを中身に合わせ, 左に寄せる', async () => {
    renderEmpty(true)
    const button = await screen.findByRole('button', {
      name: '問い合わせの振り分け (機械学習を使わない)',
    })
    expect(button).toHaveClass('h-auto', 'py-1.5', 'justify-start', 'text-left')
  })
})
