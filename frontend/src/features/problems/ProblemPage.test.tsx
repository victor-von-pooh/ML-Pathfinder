import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Finding, Info, Problem, Question } from '../../api/types'
import { StageContext, type StageValue } from '../../lib/stage'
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
  home: '/Users/alice',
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
        { number: 5, title: '機械学習の役割', answered: 0, required: 0 },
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

/** 画面の外から経路を替えるボタン (ML-Studio の「次にすること」の代わり) と, 今の移動の state */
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
    expect(await screen.findByRole('heading', { name: '5. 機械学習の役割' })).toBeInTheDocument()
    // 画面の中で別の節を選んでから, ML-Studio が同じ節の引数で別の問題へ移す
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(await screen.findByRole('heading', { name: /^4\./ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '別の問題の 5 の節へ' }))
    expect(await screen.findByRole('heading', { name: '解約の引き止め' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '5. 機械学習の役割' })).toBeInTheDocument()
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

describe('ML-Studio の下で書き出して次の段階へ', () => {
  beforeAll(() => {
    // jsdom の dialog は showModal を持たない
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
  })

  /** 進捗を読み終えて押せるようになったボタン */
  async function enabled(name: string) {
    const button = await screen.findByRole('button', { name })
    await waitFor(() => expect(button).toBeEnabled())
    return button
  }
  /** 答えがそろって雛形を組める問題 */
  const READY: Problem = { ...PROBLEM, exportable: true, skeleton_type: 'column' }

  /** 進捗の状態と書き出しの応答を答える API (呼んだ要求を返す) */
  function stubExport(
    state: string | { value: string },
    opts: { errors?: Finding[] | { value: Finding[] }; fail?: boolean | 409 } = {},
  ) {
    const holder = typeof state === 'string' ? { value: state } : state
    const errors = Array.isArray(opts.errors)
      ? { value: opts.errors }
      : (opts.errors ?? { value: [] })
    const calls: { url: string; method: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.includes('/progress'))
          return Promise.resolve(
            holder.value === 'error'
              ? Response.json({ detail: '読めません' }, { status: 500 })
              : Response.json({ state: holder.value, summary: '', back: null, next: null }),
          )
        if (url.endsWith('/project')) {
          if (opts.fail === 409) {
            // 書き出す前に読み直した一覧に, 直すところが見つかった
            errors.value = [{ level: 'error', id: 'issue.pain', message: '書いてください' }]
            return Promise.resolve(
              Response.json(
                { detail: { message: '直すところが 1 件残っています', open_errors: errors.value } },
                { status: 409 },
              ),
            )
          }
          if (opts.fail)
            return Promise.resolve(
              Response.json({ detail: '既にあるファイルは上書きしません' }, { status: 400 }),
            )
          return Promise.resolve(
            Response.json({ path: '/home/me/ml-projects/x', files: [], project: { path: '/x' } }),
          )
        }
        return Promise.resolve(Response.json({ ...READY, open_errors: errors.value }))
      }),
    )
    return calls
  }

  function renderWith(value: Partial<StageValue>) {
    const stage: StageValue = {
      project: null,
      onProjectChange: () => undefined,
      onProjectsChange: () => undefined,
      embedded: true,
      onProgressChange: vi.fn(),
      ...value,
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StageContext.Provider value={stage}>
          <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
            <Routes>
              <Route path="/problems/:id" element={<ProblemPage />} />
            </Routes>
          </MemoryRouter>
        </StageContext.Provider>
      </QueryClientProvider>,
    )
    return stage
  }

  it('書き出していなければ, 1 回押すと既定の場所に書き出して次の段階へ移る', async () => {
    const calls = stubExport('none')
    const onStageChange = vi.fn()
    const stage = renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出して次の段階へ'))
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith('data'))
    const post = calls.find((call) => call.url.endsWith('/project'))
    expect(post?.method).toBe('POST')
    expect(post?.body).toEqual({ path: '~/ml-projects/総菜を作る量' })
    expect(stage.onProgressChange).toHaveBeenCalled()
    // 押す前に書き出す場所を出す
    expect(screen.getByText(/データの分析の段階へ移ります/)).toHaveTextContent(
      '~/ml-projects/総菜を作る量 に書き出し',
    )
  })

  it('書き出し済みで新しければ, 書き出さずに次の段階へ移る', async () => {
    const calls = stubExport('done')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('データの分析の段階へ'))
    expect(onStageChange).toHaveBeenCalledWith('data')
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
  })

  it('答えが変わった後 (stale) は, 書き出し直すダイアログを開く', async () => {
    const calls = stubExport('stale')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出し直す'))
    expect(screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '場所を選んで書き出す' })).toBeNull()
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
    expect(onStageChange).not.toHaveBeenCalled()
  })

  it('直すところが残れば, 書き出さずに確認のダイアログを開く', async () => {
    const calls = stubExport('none', {
      errors: [{ level: 'error', id: 'issue.pain', message: '書いてください' }],
    })
    renderWith({ onStageChange: vi.fn(), nextStage: 'data' })
    fireEvent.click(await enabled('書き出して次の段階へ'))
    expect(screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeInTheDocument()
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
  })

  it('書き出せなければ理由を出して移らず, 場所を選ぶダイアログで続けられる', async () => {
    stubExport('none', { fail: true })
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出して次の段階へ'))
    expect(await screen.findByText('既にあるファイルは上書きしません')).toBeInTheDocument()
    expect(onStageChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '場所を選んで書き出す' }))
    expect(screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeInTheDocument()
  })

  it('単独 (onStageChange が無い) では今まで通り「学習のプロジェクトを書き出す」だけ', async () => {
    const calls = stubExport('none')
    renderWith({})
    expect(
      await screen.findByRole('button', { name: '学習のプロジェクトを書き出す' }),
    ).toBeEnabled()
    expect(screen.queryByRole('button', { name: '書き出して次の段階へ' })).toBeNull()
    expect(calls.some((call) => call.url.includes('/progress'))).toBe(false)
  })

  it('stale からダイアログで同じ場所に書き出し直すと, 進捗を読み直して次の段階へのボタンになる', async () => {
    const state = { value: 'stale' }
    stubExport(state)
    renderWith({ onStageChange: vi.fn(), nextStage: 'data' })
    fireEvent.click(await enabled('書き出し直す'))
    // 同じ場所に書き出すので問題の目印 (version) は変わらない
    state.value = 'done'
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    await screen.findByRole('button', { name: '書き出し済み' })
    fireEvent.click(screen.getAllByRole('button', { name: '閉じる' })[0]!)
    expect(await enabled('データの分析の段階へ')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '書き出し直す' })).toBeNull()
  })

  it('none でダイアログから既定の場所に書き出すと, 主なボタンは書き出さずに移る', async () => {
    const state = { value: 'none' }
    const calls = stubExport(state)
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    await enabled('書き出して次の段階へ')
    fireEvent.click(screen.getByRole('button', { name: '場所を選んで書き出す' }))
    state.value = 'done'
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    await screen.findByRole('button', { name: '書き出し済み' })
    fireEvent.click(screen.getAllByRole('button', { name: '閉じる' })[0]!)
    fireEvent.click(await enabled('データの分析の段階へ'))
    expect(onStageChange).toHaveBeenCalledWith('data')
    expect(calls.filter((call) => call.url.endsWith('/project'))).toHaveLength(1)
  })

  it('進捗を読めないときは書き出していないものとして書き出して移る', async () => {
    const calls = stubExport('error')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出して次の段階へ'))
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith('data'))
    expect(calls.find((call) => call.url.endsWith('/project'))?.body).toEqual({
      path: '~/ml-projects/総菜を作る量',
    })
  })

  it('409 の後は問題を読み直し, 次に押すとエラーを消して確認のダイアログを開く', async () => {
    const calls = stubExport('none', { fail: 409 })
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出して次の段階へ'))
    expect(await screen.findByText('直すところが 1 件残っています')).toBeInTheDocument()
    expect(onStageChange).not.toHaveBeenCalled()
    // 読み直した一覧で, ボタンの下の文が直すところの数に替わる
    expect(
      await screen.findByText(/直すところが 1 件残っています. 書き出すときに/),
    ).toBeInTheDocument()
    fireEvent.click(await enabled('書き出して次の段階へ'))
    expect(screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeInTheDocument()
    // 押して出たエラー (alert) は消え, 一覧はダイアログの見出しにだけ出る
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.filter((call) => call.url.endsWith('/project'))).toHaveLength(1)
  })

  it('分解で機械学習で手伝う行が 2 つ以上なら, 役割の問いの下で残りの行を別の問題で書くよう案内する', async () => {
    const levers = (ml: boolean[]): Question => ({
      ...questionOf('decomposition', 3, '課題を生んでいる要因と, 打てる手は何ですか'),
      kind: 'levers',
      value: ml.map((flag, index) => ({ cause: `要因 ${index}`, lever: `手 ${index}`, ml: flag })),
      answered: true,
    })
    const role: Question = {
      ...questionOf('ml.parts.0.role', 5, '機械学習はどの役割を担いますか'),
      kind: 'choice',
    }
    const answer = { flags: [true, false, true] }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/insight'))
          return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
        const problem = problemOf('aaaaaaaaaaaa')
        return Promise.resolve(
          Response.json({
            ...problem,
            uses_ml: true,
            questions: [...problem.questions, levers(answer.flags), role],
          }),
        )
      }),
    )
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=5']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const note = await screen.findByRole('note')
    expect(note).toHaveTextContent(
      '3 の節で「機械学習で手伝う」に印を付けた行が 2 つあります。今は 1 つの問題に機械学習の役割を 1 つだけ書けます。',
    )
    expect(note).toHaveTextContent('手 0')
    expect(note).toHaveTextContent('手 2')
    expect(note).not.toHaveTextContent('手 1')

    // 1 つだけなら出さない
    answer.flags = [true, false]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull())
  })
})
