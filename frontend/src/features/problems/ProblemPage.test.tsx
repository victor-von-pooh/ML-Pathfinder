import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Info, Problem, Question } from '../../api/types'
import { ProblemPage } from './ProblemPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 節の問い (文で答える, 要る問い) */
function questionOf(id: string, section: number, title: string): Question {
  return {
    id,
    section,
    kind: 'text',
    title,
    help: '',
    required: true,
    choices: [],
    value: null,
    answered: false,
    applies: true,
    multiline: false,
  }
}

/** 1 と 2 の節に問いを持つ問題の設定 */
const PROBLEM: Problem = {
  id: 'aaaaaaaaaaaa',
  name: '総菜を作る量',
  created_at: null,
  updated_at: null,
  uses_ml: null,
  questions: [
    questionOf('issue.pain', 1, '何に困っていますか'),
    questionOf('issue.kpi.name', 2, '指標の名前は何ですか'),
  ],
  progress: {
    answered: 0,
    required: 2,
    sections: [
      { number: 1, title: '課題', answered: 0, required: 1 },
      { number: 2, title: '解けたと言える指標', answered: 0, required: 1 },
    ],
  },
  findings: [],
  summary: [],
  handoff: null,
  handoff_error: null,
  requires: [],
  ready: false,
  exportable: false,
  export_error: null,
  skeleton_type: null,
  data_table: false,
  open_errors: [],
  finished: false,
  file_version: 2,
  version: 'v1',
}

const INFO: Info = {
  format_version: 2,
  sections: [
    { number: 1, title: '課題' },
    { number: 2, title: '解けたと言える指標' },
  ],
  examples: [],
  splits: [],
  sensitivity_fields: {},
}

/** 手元のデータの問い (5 の節. source は入れたデータの場所) */
function dataQuestion(source: string | null): Question {
  return {
    ...questionOf('data.source', 5, '手元のデータはどこにありますか'),
    kind: 'source',
    required: false,
    value: source,
    answered: source !== null,
  }
}

/** 識別子ごとの問題の設定 (5 の節に手元のデータの問いを持つ) */
function problemOf(id: string, source: string | null = null): Problem {
  return {
    ...PROBLEM,
    id,
    name: id === 'aaaaaaaaaaaa' ? '総菜を作る量' : '解約の引き止め',
    questions: [...PROBLEM.questions, dataQuestion(source)],
    progress: {
      ...PROBLEM.progress,
      sections: [
        ...PROBLEM.progress.sections,
        { number: 5, title: '機械学習の受け持ち', answered: 0, required: 0 },
      ],
    },
  }
}

/** 問題の設定の画面の API を答える (source は入れたデータの場所) */
function stubApi(source: { value: string | null } = { value: null }) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
      if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
      if (url.endsWith('/insight'))
        return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
      const id = /problems\/(\w+)/.exec(url)?.[1] ?? 'aaaaaaaaaaaa'
      return Promise.resolve(Response.json(problemOf(id, source.value)))
    }),
  )
}

/** 画面の外から経路を替えるボタン (殻の「次の 1 手」の代わり) と, 今の移動の state */
function Outside() {
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <>
      <button type="button" onClick={() => void navigate('/problems/aaaaaaaaaaaa?section=1')}>
        1 の節へ
      </button>
      <button type="button" onClick={() => void navigate('/problems/bbbbbbbbbbbb?section=5')}>
        別の問題の 5 の節へ
      </button>
      <p data-testid="state">{JSON.stringify(location.state)}</p>
      <p data-testid="search">{location.search}</p>
    </>
  )
}

function renderAt(
  entry: string | { pathname: string; search?: string; state?: unknown },
  source: { value: string | null } = { value: null },
) {
  stubApi(source)
  const client = new QueryClient()
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Outside />
        <Routes>
          <Route path="/problems/:id" element={<ProblemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

describe('ProblemPage の経路', () => {
  it('検索の引数 section の節を開き, 替われば移る', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=2')
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '1 の節へ' }))
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })

  it('問題をまたいで同じ節の引数へ移っても, その節を開く', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=5')
    expect(
      await screen.findByRole('heading', { name: '5. 機械学習の受け持ち' }),
    ).toBeInTheDocument()
    // 画面の中で別の節を選んでから, 殻が同じ節の引数で別の問題へ移す
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(await screen.findByRole('heading', { name: /^4\./ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '別の問題の 5 の節へ' }))
    expect(await screen.findByRole('heading', { name: '解約の引き止め' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '5. 機械学習の受け持ち' })).toBeInTheDocument()
  })

  it('節を選ぶと引数 section を置き換える', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=1&project=aaaaaaaaaaaa')
    fireEvent.click(await screen.findByRole('button', { name: '次の節' }))
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('search')).toHaveTextContent('?section=2&project=aaaaaaaaaaaa')
  })

  it('section が無いか範囲の外なら 1 の節を開く', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=11')
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })

  it('見本のデータを入れられなかった理由を読み上げて出し, state を消し, データが入れば消す', async () => {
    const source = { value: null as string | null }
    const client = renderAt(
      { pathname: '/problems/aaaaaaaaaaaa', state: { sampleDataError: 'データを読めません' } },
      source,
    )
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(/見本のデータを入れられませんでした: データを読めません/)
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('null'))
    source.value = '/data/churn.csv'
    await act(() => client.invalidateQueries({ queryKey: ['problem', 'aaaaaaaaaaaa'] }))
    await waitFor(() => expect(screen.queryByText(/見本のデータを入れられませんでした/)).toBeNull())
  })
})
