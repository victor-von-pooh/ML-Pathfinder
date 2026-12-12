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

describe('ProblemsPage の一覧の行', () => {
  it('進み具合を問いの数でなく, 止まった節とその節に残る問いの数で出す', async () => {
    const sections = Array.from({ length: 10 }, (_, i) => ({
      number: i + 1,
      title: `節 ${i + 1}`,
      answered: 0,
      required: 0,
    }))
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json([
            {
              id: 'aaaaaaaaaaaa',
              name: '総菜を作る量',
              updated_at: null,
              uses_ml: true,
              progress: { answered: 20, required: 33, sections },
              ready: false,
              finished: false,
              errors: 0,
              parts: [],
              through: 4,
              left: 3,
            },
          ]),
        ),
      ),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>
          <ProblemsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByText('次は 5 の節 (残り 3 問)')).toBeInTheDocument()
    expect(screen.queryByText(/答えた問い/)).toBeNull()
  })
})
