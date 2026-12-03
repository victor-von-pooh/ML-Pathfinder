import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { StageContext } from '../../lib/stage'
import { ProblemsPage } from './ProblemsPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 問題が 1 つも無い一覧を出す (embedded は ML-Studio の下か. prepare は ML-Studio の見本のデータの関数) */
function renderEmpty(embedded: boolean, prepare?: (exampleId: string) => Promise<string | null>) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) =>
      Promise.resolve(
        Response.json(
          String(input).endsWith('/info')
            ? { examples: ['見本', '問い合わせの振り分け (機械学習なし)'] }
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
          prepareSampleData: prepare,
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
    expect(flow.querySelector('li')).toHaveTextContent(
      '問題の設定: 見本を開き, 手元のデータを入れて「書き出して次の段階へ」を押す',
    )
  })

  it('殻が見本のデータを用意するなら, make samples の代わりにデータも入ると出す', async () => {
    renderEmpty(true, () => Promise.resolve(null))
    expect(await screen.findByText(/見本を開くとデータも入ります/)).toBeInTheDocument()
    expect(screen.queryByText(/make samples/)).toBeNull()
    // データは見本と共に入るので, 最初の段階は書き出すだけ
    const flow = screen.getByRole('list', { name: '5 つの段階の流れ' })
    expect(flow.querySelector('li')).toHaveTextContent(
      '問題の設定: 見本を開き, 「書き出して次の段階へ」を押す',
    )
  })

  it('単独では段階の流れを出さない', async () => {
    renderEmpty(false)
    expect(await screen.findByText('まだ問題がありません')).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '5 つの段階の流れ' })).toBeNull()
  })

  it('見本のボタンは, 名前が折れても高さを中身に合わせ, 左に寄せる', async () => {
    renderEmpty(true)
    const button = await screen.findByRole('button', {
      name: '問い合わせの振り分け (機械学習なし)',
    })
    expect(button).toHaveClass('h-auto', 'py-1.5', 'justify-start', 'text-left')
  })
})

/** 開いた問題の設定の画面の代わりに, 経路と移動の state を出す */
function Opened() {
  const location = useLocation()
  return (
    <p data-testid="opened">
      {location.pathname} {JSON.stringify(location.state)}
    </p>
  )
}

/** 見本を開く API (作る, データを入れる) を答え, 呼ばれた順を返す */
function stubExampleApi(attachStatus = 200) {
  const calls: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push(`${method} ${url} ${typeof init?.body === 'string' ? init.body : ''}`.trim())
      if (url.endsWith('/info')) return Promise.resolve(Response.json({ examples: ['見本'] }))
      if (url.endsWith('/data') && attachStatus !== 200)
        return Promise.resolve(
          Response.json({ detail: 'データを読めません' }, { status: attachStatus }),
        )
      if (method === 'POST') return Promise.resolve(Response.json({ id: 'abcabcabcabc' }))
      return Promise.resolve(Response.json([]))
    }),
  )
  return calls
}

/** 一覧と, 開いた先を描く */
function renderOpening(prepare?: (exampleId: string) => Promise<string | null>) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StageContext.Provider
        value={{
          project: null,
          onProjectChange: () => undefined,
          onProjectsChange: () => undefined,
          embedded: true,
          onProgressChange: () => undefined,
          prepareSampleData: prepare,
        }}
      >
        <MemoryRouter>
          <Routes>
            <Route path="/" element={<ProblemsPage />} />
            <Route path="/problems/:id" element={<Opened />} />
          </Routes>
        </MemoryRouter>
      </StageContext.Provider>
    </QueryClientProvider>,
  )
}

describe('ProblemsPage の見本を開く', () => {
  it('殻の関数が返した場所を, 作った問題の手元のデータとして入れてから開く', async () => {
    const calls = stubExampleApi()
    const prepare = vi.fn(() => Promise.resolve('/samples/churn.csv'))
    renderOpening(prepare)
    fireEvent.click(await screen.findByRole('button', { name: '見本' }))
    expect(await screen.findByTestId('opened')).toHaveTextContent('/problems/abcabcabcabc')
    expect(prepare).toHaveBeenCalledWith('見本')
    const posts = calls.filter((call) => call.startsWith('POST'))
    expect(posts).toEqual([
      'POST /api/problems {"example":"見本"}',
      'POST /api/problems/abcabcabcabc/data {"path":"/samples/churn.csv"}',
    ])
  })

  it('用意する間は文を出し, 見本と「作る」のボタンを止める', async () => {
    stubExampleApi()
    let finish: (path: string | null) => void = () => undefined
    renderOpening(
      () =>
        new Promise<string | null>((resolve) => {
          finish = resolve
        }),
    )
    fireEvent.click(await screen.findByRole('button', { name: '見本' }))
    expect(await screen.findByText('見本のデータを用意しています…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '見本' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/問題の名前/), { target: { value: '新しい' } })
    expect(screen.getByRole('button', { name: '作る' })).toBeDisabled()
    finish(null)
    expect(await screen.findByTestId('opened')).toHaveTextContent('/problems/abcabcabcabc')
  })

  it('関数が null を返すか無ければ, データを入れずに開く', async () => {
    for (const prepare of [() => Promise.resolve(null), undefined]) {
      const calls = stubExampleApi()
      renderOpening(prepare)
      fireEvent.click(await screen.findByRole('button', { name: '見本' }))
      expect(await screen.findByTestId('opened')).toHaveTextContent('/problems/abcabcabcabc null')
      expect(calls.filter((call) => call.includes('/data'))).toEqual([])
      cleanup()
    }
  })

  it('用意か入れるのに失敗しても作った問題を開き, 理由を渡す', async () => {
    stubExampleApi(400)
    renderOpening(() => Promise.resolve('/samples/broken.csv'))
    fireEvent.click(await screen.findByRole('button', { name: '見本' }))
    expect(await screen.findByTestId('opened')).toHaveTextContent(
      '{"sampleDataError":"データを読めません"}',
    )
    cleanup()
    stubExampleApi()
    renderOpening(() => Promise.reject(new Error('見本のデータを作れません')))
    fireEvent.click(await screen.findByRole('button', { name: '見本' }))
    await waitFor(() =>
      expect(screen.getByTestId('opened')).toHaveTextContent('見本のデータを作れません'),
    )
  })
})
