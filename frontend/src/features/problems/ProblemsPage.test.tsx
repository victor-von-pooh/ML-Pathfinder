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
  it('ML-Studio の下では 5 つの段階の流れを出す (チュートリアルは ML-Studio のバーから開くのでリンクを出さない)', async () => {
    renderEmpty(true)
    const flow = await screen.findByRole('list', { name: '5 つの段階の流れ' })
    expect(flow.querySelectorAll('li')).toHaveLength(5)
    expect(screen.queryByRole('link', { name: /チュートリアル/ })).toBeNull()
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
  const sections = Array.from({ length: 10 }, (_, i) => ({
    number: i + 1,
    title: `節 ${i + 1}`,
    answered: 0,
    required: 0,
  }))
  /** 一覧の 1 行 (id は 12 文字. answered は答えた必須の問いの数) */
  const itemOf = (id: string, name: string, through: number, left: number, answered: number) => ({
    id: id.repeat(12),
    name,
    updated_at: null,
    uses_ml: true,
    progress: { answered, required: 33, sections },
    ready: false,
    finished: false,
    errors: 0,
    parts: [],
    through,
    left,
  })

  it('進み具合を問いの数でなく, 止まる節とその節に残る問いの数で出す', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          Response.json([
            itemOf('a', '総菜を作る量', 4, 3, 20),
            itemOf('b', '傘を持っていくか', 0, 3, 0),
            itemOf('c', '解約の引き止め', 10, 0, 33),
            { ...itemOf('d', '写真から 3D を出す', 10, 0, 9), written: true },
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
    expect(await screen.findByText('次は 5 の節 (全体で残り 3 問)')).toBeInTheDocument()
    // 1 問も答えていない問題と, 全ての節を終えた問題
    expect(screen.getByText('これから答える')).toBeInTheDocument()
    expect(screen.getByText('全ての節に答えた')).toBeInTheDocument()
    expect(screen.queryByText(/答えた問い/)).toBeNull()
    // 合うテンプレートの無い課題は, 渡せるかでなく書き終えたことを出す
    expect(screen.getByText('課題の形を書き終えた')).toBeInTheDocument()
  })
})
