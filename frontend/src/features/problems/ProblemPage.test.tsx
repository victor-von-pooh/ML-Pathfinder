import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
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

/** 問題の設定の画面の API を答える */
function stubApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
      if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
      return Promise.resolve(Response.json(PROBLEM))
    }),
  )
}

/** 画面の外から節の引数を替えるボタン (殻の「次の 1 手」の代わり) */
function GoSection() {
  const navigate = useNavigate()
  return (
    <button type="button" onClick={() => void navigate('/problems/aaaaaaaaaaaa?section=1')}>
      1 の節へ
    </button>
  )
}

function renderAt(entry: string | { pathname: string; search?: string; state?: unknown }) {
  stubApi()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <GoSection />
        <Routes>
          <Route path="/problems/:id" element={<ProblemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('ProblemPage の経路', () => {
  it('検索の引数 section の節を開き, 替われば移る', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=2')
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
    screen.getByRole('button', { name: '1 の節へ' }).click()
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })

  it('section が無いか範囲の外なら 1 の節を開く', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=11')
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })

  it('見本のデータを入れられなかった理由を出す', async () => {
    renderAt({
      pathname: '/problems/aaaaaaaaaaaa',
      state: { sampleDataError: 'データを読めません' },
    })
    expect(
      await screen.findByText(/見本のデータを入れられませんでした: データを読めません/),
    ).toBeInTheDocument()
  })
})
