import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Finding, Info, Problem, Question } from '../../api/types'
import { StageContext, type StageValue } from '../../lib/stage'
import { ProblemPage } from './ProblemPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  // 文の欄の書きかけ (localStorage) を次のテストに残さない
  localStorage.clear()
})

/** 文の欄に書いて「確定」を押す (確定した答えの欄は, 先に「修正」で開く) */
/** たたんだ欄 (② 調整する, ③ 詳しく見る) を開く */
async function openFold(title: '調整する' | '詳しく見る') {
  const toggle = await screen.findByRole('button', { name: new RegExp(`^${title}`) })
  if (toggle.getAttribute('aria-expanded') !== 'true') fireEvent.click(toggle)
}

function confirmText(box: HTMLElement, value: string) {
  const field = within(box.closest<HTMLElement>('[id^="field-"]')!)
  if (box.hasAttribute('readonly')) fireEvent.click(field.getByRole('button', { name: '修正' }))
  fireEvent.change(box, { target: { value } })
  fireEvent.click(field.getByRole('button', { name: '確定' }))
}

/** 答えて畳んだ問いを, 要約の行を押して開く (畳んでいなければ何もしない) */
async function openAnswered(title: string) {
  const name = new RegExp(`^${title}`)
  // 描かれるまで待つ (畳んだ要約の行か, 開いた欄のどちらか)
  await waitFor(() =>
    expect(
      screen.queryByRole('button', { name }) ?? screen.queryByRole('textbox', { name: title }),
    ).not.toBeNull(),
  )
  const row = screen.queryByRole('button', { name })
  if (row?.getAttribute('aria-expanded') === 'false') fireEvent.click(row)
}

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
  through: 0,
  left: 1,
  parts: [],
}

const INFO: Info = {
  format_version: 2,
  sections: [
    { number: 1, title: '課題' },
    { number: 2, title: '解けたと言える指標' },
  ],
  home: '/Users/alice',
  projects_dir: '/Users/alice/ml-projects',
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
        { number: 5, title: '作るもの', answered: 0, required: 0 },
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

/**
 * fetch の代わりに, 「答えない」の記録 (POST /problems/{id}/declined) をバックエンドのように保持し, 問題を
 * 返す応答の declined に足す. afterDecline は, 1 つでも記録した後の応答に重ねる値 (進み具合など,
 * バックエンドが記録から数え直す値)
 */
function trackDeclined(
  impl: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  afterDecline: Partial<Problem> = {},
) {
  const ids: string[] = []
  const withIds = async (response: Response) => {
    const body: unknown = await response
      .clone()
      .json()
      .catch(() => null)
    if (!response.ok || !body || typeof body !== 'object' || !('questions' in body)) return response
    const own = (body as { declined?: string[] }).declined ?? []
    return Response.json({
      ...body,
      ...(ids.length > 0 ? afterDecline : {}),
      declined: [...own, ...ids.filter((q) => !own.includes(q))],
    })
  }
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/declined')) {
      const { id } = JSON.parse(String(init?.body ?? '{}')) as { id: string }
      if (!ids.includes(id)) ids.push(id)
      return withIds(await impl(url.replace(/\/declined$/, '')))
    }
    return withIds(await impl(input, init))
  })
}

/** 画面の外からパスを替えるボタン (ML-Studio の「次にすること」の代わり) と, 今の移動の state */
function Outside() {
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <>
      <button type="button" onClick={() => void navigate('/problems/aaaaaaaaaaaa?section=1')}>
        1 の節へ
      </button>
      <button type="button" onClick={() => void navigate('/problems/aaaaaaaaaaaa?section=5')}>
        前の問題へ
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

describe('ProblemPage のパス', () => {
  it('段が 1 つの問題で export が 0 でなく, まだ書き出せなければ, 押すよう促さずに理由を案内する', async () => {
    // テンプレートを組めない問題では, 上のボタンは押せない
    renderAt('/problems/aaaaaaaaaaaa?section=2&export=1')
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=2$/))
    expect(screen.queryByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeNull()
    expect(
      screen.getByText(
        '書き出す段が見つかりませんでした。まだ書き出せない理由は、下の文で確認してください。',
      ),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeDisabled()
  })

  it('問題を読む間は, 見出しに識別子を出さず読み込み中と読める', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        return new Promise<Response>(() => {})
      }),
    )
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=5']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const heading = await screen.findByRole('heading', { level: 1 })
    expect(heading).toHaveTextContent('問題を読み込み中')
    expect(heading).not.toHaveTextContent('aaaaaaaaaaaa')
  })

  it('問題の読み込みに失敗しても, 検索の引数 export を外す', async () => {
    // 読み直して開けたときに, 思わず書き出すダイアログが開かないように
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        return Promise.resolve(Response.json({ detail: '読めません' }, { status: 500 }))
      }),
    )
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=2&export=0']}>
          <Outside />
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=2$/))
  })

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
    expect(await screen.findByRole('heading', { name: '5. 作るもの' })).toBeInTheDocument()
    // 画面の中で別の節を選んでから, ML-Studio が同じ節の引数で別の問題へ移す
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(await screen.findByRole('heading', { name: /^2\./ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '別の問題の 5 の節へ' }))
    expect(await screen.findByRole('heading', { name: '解約の引き止め' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '5. 作るもの' })).toBeInTheDocument()
  })

  it('「前の節」と「次の節」は問いのある節へ移り, 移る先が無ければ押せない', async () => {
    // 見本の問題で問いがあるのは 1, 2, 5 の節
    renderAt('/problems/aaaaaaaaaaaa?section=2')
    fireEvent.click(await screen.findByRole('button', { name: '次の節' }))
    expect(await screen.findByRole('heading', { name: '5. 作るもの' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '次の節' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '前の節' })).toBeDisabled()
  })

  it('節を選ぶと引数 section を置き換える', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=1&project=aaaaaaaaaaaa')
    fireEvent.click(await screen.findByRole('button', { name: '次の節' }))
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
    expect(screen.getByTestId('search')).toHaveTextContent('?section=2&project=aaaaaaaaaaaa')
  })

  /** 決まった問題を返す API で, パスを見ながら開く */
  function renderProblem(problem: Problem, entry: string, dataFindings: Finding[] = []) {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.includes('/insight'))
          return Promise.resolve(
            Response.json({ overview: null, suggestions: [], findings: dataFindings }),
          )
        return Promise.resolve(Response.json(problem))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[entry]}>
          <Outside />
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it.each([
    ['終えた', true],
    ['終えていない', false],
  ])(
    '機械学習を使わないで%s問題は, export=0 で開いても書き出すダイアログも通知も出さずに引数を外す',
    async (_, finished) => {
      HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
        this.open = true
      }
      renderProblem(
        { ...PROBLEM, uses_ml: false, finished },
        '/problems/aaaaaaaaaaaa?section=2&export=0',
      )
      await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=2$/))
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByText(/書き出す段が見つかりませんでした/)).toBeNull()
      expect(screen.queryByRole('button', { name: /書き出/ })).toBeNull()
    },
  )

  it('たどり着いた節より後の節の, まだ答えていない問いの「見直す」は, その節を開くまで出さない', async () => {
    renderProblem(
      {
        ...PROBLEM,
        findings: [
          { level: 'warning', id: 'issue.kpi.name', message: '指標の名前が空です。' },
          { level: 'info', id: 'issue.kpi.name', message: '指標の通知です。' },
        ],
      },
      '/problems/aaaaaaaaaaaa?section=1',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    // 注意と参考は ③ 詳しく見る欄の「注意と参考」に並べる
    await openFold('詳しく見る')
    const findings = screen.getByRole('region', { name: '注意と参考' })
    // 1 の節に答えている間は, 2 の節の見直すところを数えない (通知は出す)
    expect(summary).not.toHaveTextContent('見直す')
    expect(findings).not.toHaveTextContent('指標の名前が空です。')
    expect(findings).toHaveTextContent('指標の通知です。')
    // 2 の節を開くと出す
    fireEvent.click(screen.getByRole('button', { name: '次の節' }))
    expect(await within(summary).findByText('見直す 1 件')).toBeInTheDocument()
    expect(findings).toHaveTextContent('指標の名前が空です。')
    // 1 の節に戻ると, また隠す
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
    expect(summary).not.toHaveTextContent('見直す')
    expect(findings).not.toHaveTextContent('指標の名前が空です。')
  })

  it('先の節でも, 答えた問いの「見直す」は出す', async () => {
    // 1 の節は答えていないので答え終えた節は 0 だが, 2 の節の問いには答えてある
    const kpi = { ...PROBLEM.questions[1]!, value: '廃棄の数', answered: true }
    renderProblem(
      {
        ...PROBLEM,
        questions: [PROBLEM.questions[0]!, kpi],
        findings: [{ level: 'warning', id: 'issue.kpi.name', message: '指標が食い違います。' }],
      },
      '/problems/aaaaaaaaaaaa?section=1',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(within(summary).getByText('見直す 1 件')).toBeInTheDocument()
    await openFold('詳しく見る')
    expect(screen.getByRole('region', { name: '注意と参考' })).toHaveTextContent(
      '指標が食い違います。',
    )
  })

  it('要点は 3 つの数字の枠で, 直すところと見直すところが両方あれば見直すところを枠の下に添える', async () => {
    const kpi = { ...PROBLEM.questions[1]!, value: '廃棄の数', answered: true }
    renderProblem(
      {
        ...PROBLEM,
        questions: [PROBLEM.questions[0]!, kpi],
        findings: [
          { level: 'error', id: 'issue.kpi.name', message: '指標の形が違います。' },
          { level: 'warning', id: 'issue.kpi.name', message: '指標が食い違います。' },
        ],
      },
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(within(summary).getByText('進み具合')).toBeInTheDocument()
    expect(within(summary).getByText('学習のプロジェクト')).toBeInTheDocument()
    expect(within(summary).getByText('直す 1 件')).toBeInTheDocument()
    expect(within(summary).getByText('見直す 1 件')).toBeInTheDocument()
  })

  it('全ての節を答え終えたら, まだ答えていない任意の問いの「見直す」も出す', async () => {
    const optional = { ...questionOf('issue.kpi.unit', 2, '単位は何ですか'), required: false }
    renderProblem(
      {
        ...PROBLEM,
        questions: [
          { ...PROBLEM.questions[0]!, value: '廃棄が多い', answered: true },
          { ...PROBLEM.questions[1]!, value: '廃棄の数', answered: true },
          optional,
        ],
        progress: {
          answered: 2,
          required: 2,
          sections: PROBLEM.progress.sections.map((s) => ({ ...s, answered: 1 })),
        },
        findings: [{ level: 'warning', id: 'issue.kpi.unit', message: '単位が空です。' }],
        through: 2,
        left: 0,
      },
      '/problems/aaaaaaaaaaaa?section=1',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(within(summary).getByText('見直す 1 件')).toBeInTheDocument()
    await openFold('詳しく見る')
    expect(screen.getByRole('region', { name: '注意と参考' })).toHaveTextContent('単位が空です。')
  })

  it('答え終えて見直すところだけが残れば, 確認の欄に並べ, 書き出しを止めないことと後の段階の使い道を出す', async () => {
    const optional = { ...questionOf('issue.kpi.unit', 2, '単位は何ですか'), required: false }
    const unit = {
      ...questionOf('action.terms.unit', 2, '行動の対象を、何で数えますか'),
      required: false,
    }
    renderProblem(
      {
        ...PROBLEM,
        questions: [
          { ...PROBLEM.questions[0]!, value: '廃棄が多い', answered: true },
          { ...PROBLEM.questions[1]!, value: '廃棄の数', answered: true },
          optional,
          unit,
        ],
        progress: {
          answered: 2,
          required: 2,
          sections: PROBLEM.progress.sections.map((s) => ({ ...s, answered: 1 })),
        },
        findings: [
          { level: 'warning', id: 'issue.kpi.unit', message: '単位が空です。' },
          { level: 'warning', id: 'action.terms.unit', message: '数え方が空です。' },
          { level: 'info', id: 'issue.kpi.unit', message: '参考の文です。' },
        ],
        through: 2,
        left: 0,
      },
      '/problems/aaaaaaaaaaaa?section=1',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(within(summary).getByText('見直す 2 件')).toBeInTheDocument()
    // 確認の欄も同じ数を同じ言い方で出し, 直すところが無いという緑の文だけを出さない
    const checks = screen.getByRole('region', { name: '確認' })
    expect(within(checks).getByRole('heading', { name: '確認 (2)' })).toBeInTheDocument()
    expect(within(checks).getByRole('heading', { name: '見直す 2 件' })).toBeInTheDocument()
    expect(checks).toHaveTextContent(
      '直すところはありません。見直すところは、答えなくても書き出しを止めません。',
    )
    expect(checks).not.toHaveTextContent('まだ答えていない問いもありません')
    expect(checks).toHaveTextContent('このうち 1 件は、推論の段階で結論の文に使います。')
    const items = within(within(checks).getByRole('list', { name: '見直すところ' })).getAllByRole(
      'listitem',
    )
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('単位が空です。')
    expect(items[0]).not.toHaveTextContent('推論の結論')
    expect(items[1]).toHaveTextContent('「80 件のうち 20 件」の「件」が、この数え方になります。')
    // 参考は数だけを出し, ③ に並べる
    expect(checks).toHaveTextContent('ほかに、参考の項目が 1 件あります。')
    expect(checks).not.toHaveTextContent('参考の文です。')
    // 各項目から, その問いへ移れる (jsdom は scrollIntoView を持たない)
    Element.prototype.scrollIntoView = () => undefined
    fireEvent.click(within(items[1]!).getByRole('button', { name: /の問いへ$/ }))
    expect((await screen.findAllByRole('heading', { name: /^2\. / })).length).toBeGreaterThan(0)
    expect(screen.queryByRole('heading', { name: /^1\. / })).toBeNull()
  })

  it('機械学習を使う問題は, export=0 で開くと書き出すダイアログを開いて引数を外す', async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
    renderProblem(
      { ...PROBLEM, uses_ml: true, exportable: true },
      '/problems/aaaaaaaaaaaa?section=2&export=0',
    )
    expect(
      await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=2$/))
  })

  it('データの読み直しが要る問題は, export=0 で開いてもダイアログを出さず, 引数だけを外す', async () => {
    const reason = 'データを読み直してから書き出してください。'
    renderProblem(
      {
        ...PROBLEM,
        uses_ml: true,
        exportable: false,
        export_error: reason,
        reread: [{ part: null, ids: ['data.source'], key: 'month' }],
      },
      '/problems/aaaaaaaaaaaa?section=2&export=0',
    )
    expect((await screen.findAllByText(new RegExp(reason))).length).toBeGreaterThan(0)
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=2$/))
    expect(screen.queryByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeNull()
    expect(screen.queryByText(/書き出す段が見つかりませんでした/)).toBeNull()
  })

  it('書き出すダイアログの見直すところは, データからの確認も含めて要点と同じ数にする', async () => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
    const kpi = { ...PROBLEM.questions[1]!, value: '廃棄の数', answered: true }
    // データからの確認は, 手元のデータを入れたときだけ読む
    const source = dataQuestion('/data/churn.csv')
    renderProblem(
      {
        ...PROBLEM,
        uses_ml: true,
        exportable: true,
        questions: [PROBLEM.questions[0]!, kpi, source],
        findings: [{ level: 'warning', id: 'issue.kpi.name', message: '指標が食い違います。' }],
      },
      '/problems/aaaaaaaaaaaa?section=2&export=0',
      [{ level: 'warning', id: 'data', message: 'データが 80 行と少ないです。' }],
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(await within(summary).findByText('見直す 2 件')).toBeInTheDocument()
    const dialog = await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    expect(
      within(dialog).getByRole('heading', { name: '見直すところが 2 件あります' }),
    ).toBeInTheDocument()
    expect(dialog).toHaveTextContent('データが 80 行と少ないです。')
    expect(dialog).toHaveTextContent('指標が食い違います。')
  })

  it('機械学習を使わない問題で答えていない問いも直すところも無いのに終えていなければ, 確認の欄へ案内する', async () => {
    renderProblem(
      { ...PROBLEM, uses_ml: false, finished: false, findings: [] },
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent(
      '機械学習を使わないと決めました。確認の欄に残っている項目を見直すと、問題の設定を終えられます。',
    )
    expect(within(summary).queryByRole('button')).toBeNull()
  })

  it('機械学習を使わない問題で今の節に答えていない問いがあれば, この節にあると案内する', async () => {
    Element.prototype.scrollIntoView = () => undefined
    renderProblem(
      {
        ...PROBLEM,
        uses_ml: false,
        finished: false,
        findings: [
          { level: 'error', id: 'issue.pain', message: '「何に困っていますか」に答えてください。' },
        ],
      },
      '/problems/aaaaaaaaaaaa?section=1',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent(
      '機械学習を使わないと決めました。この節に、まだ答えていない問いがあります。答えると、問題の設定を終えられます。',
    )
    expect(within(summary).getByRole('button', { name: '答えていない問いへ' })).toBeInTheDocument()
  })

  it('詳しく見る欄の筋道は頭の 4 つの文だけを出し, 「全てを見る」で開いて「閉じる」で戻す', async () => {
    const summary = ['課題の文', '指標の文', '分解の文', '決めることの文', '役割の文', '使い道の文']
    renderProblem({ ...PROBLEM, summary }, '/problems/aaaaaaaaaaaa?section=1')
    await openFold('詳しく見る')
    const list = await screen.findByRole('list', { name: '筋道' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
    expect(list).not.toHaveTextContent('役割の文')
    const more = screen.getByRole('button', { name: '全てを見る (6 件)' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    expect(within(list).getAllByRole('listitem')).toHaveLength(6)
    expect(list).toHaveTextContent('使い道の文')
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    expect(within(list).getAllByRole('listitem')).toHaveLength(4)
  })

  it('筋道が 4 つの文までなら, 「全てを見る」を出さない', async () => {
    renderProblem(
      { ...PROBLEM, summary: ['課題の文', '指標の文'] },
      '/problems/aaaaaaaaaaaa?section=1',
    )
    await openFold('詳しく見る')
    const list = await screen.findByRole('list', { name: '筋道' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /全てを見る/ })).toBeNull()
  })

  it('section が無いか範囲の外なら 1 の節を開く', async () => {
    renderAt('/problems/aaaaaaaaaaaa?section=11')
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })
})

describe('まだ答えていない問いと直すところ', () => {
  /** 1 の節は答えていない問いが 1 つ, 2 の節は答えた問いに食い違いが 1 つ */
  const MIXED: Problem = {
    ...PROBLEM,
    questions: [
      questionOf('issue.pain', 1, '何に困っていますか'),
      { ...questionOf('issue.kpi.name', 2, '指標の名前は何ですか'), value: '売上', answered: true },
    ],
    progress: {
      answered: 1,
      required: 2,
      sections: [
        { number: 1, title: '課題', answered: 0, required: 1 },
        { number: 2, title: '解けたと言える指標', answered: 1, required: 1 },
      ],
    },
    findings: [
      { level: 'error', id: 'issue.pain', message: '「何に困っていますか」に答えてください。' },
      { level: 'error', id: 'issue.kpi.name', message: '指標が課題と食い違っています。' },
    ],
  }

  function renderMixed(
    problem: Problem,
    answered?: Problem,
    path = '/problems/aaaaaaaaaaaa',
    afterDecline: Partial<Problem> = {},
  ) {
    vi.stubGlobal(
      'fetch',
      trackDeclined((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/answers') && answered) return Promise.resolve(Response.json(answered))
        return Promise.resolve(Response.json(problem))
      }, afterDecline),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('機械学習を使う問題で問いの無い節を開くと, 理由を決めつけずに問いが無いことを出す', async () => {
    // 方策でない問題の 10 の節のように, 今の答えでは問いが出ない節
    renderMixed({ ...MIXED, uses_ml: true }, undefined, '/problems/aaaaaaaaaaaa?section=10')
    expect(
      await screen.findByText('今の答えでは、この節で答える問いはありません。'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '次の節' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '前の節' }))
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
  })

  it('最後の節の問いに答え終えても前の節に答えていない問いがあれば, その節へ移るボタンを出す', async () => {
    // jsdom は scrollIntoView を持たない
    Element.prototype.scrollIntoView = () => undefined
    renderMixed(
      { ...MIXED, findings: [MIXED.findings[0]!] },
      undefined,
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const note = await screen.findByRole('group', { name: '答え終えたときの案内' })
    expect(note).toHaveTextContent(
      'この節の問いは全て済みました。1 の「課題」の節に、まだ答えていない問いがあります。',
    )
    fireEvent.click(within(note).getByRole('button', { name: '「課題」の節へ' }))
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })

  it('機械学習を使わないと決めて答え終えると, 書き出さずに終えることを出す', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed(
      {
        ...MIXED,
        uses_ml: false,
        finished: true,
        questions: [pain, MIXED.questions[1]!],
        findings: [],
      },
      undefined,
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const note = await screen.findByRole('group', { name: '答え終えたときの案内' })
    expect(note).toHaveTextContent(
      '機械学習は使わないので、学習のプロジェクトは書き出しません。問題の設定はこれで終わりです。',
    )
    expect(within(note).getByRole('link', { name: '問題の一覧へ' })).toHaveAttribute('href', '/')
    expect(within(note).queryByRole('button')).toBeNull()
  })

  it('機械学習を使わないと決めても直すところが残れば, 終えたとせず直すところへ移るボタンを出す', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const kpi = { ...MIXED.questions[1]!, value: '売上', answered: true }
    renderMixed(
      {
        ...MIXED,
        uses_ml: false,
        finished: false,
        questions: [pain, kpi],
        findings: [
          { level: 'error', id: 'issue.kpi.name', message: '指標が課題と食い違っています。' },
        ],
      },
      undefined,
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const note = await screen.findByRole('group', { name: '答え終えたときの案内' })
    expect(note).toHaveTextContent(
      '問いは全て済みましたが、直すところが 1 件残っています。直すと、問題の設定を終えられます。',
    )
    expect(within(note).getByRole('button', { name: '直すところへ' })).toBeInTheDocument()
    expect(within(note).queryByRole('link', { name: '問題の一覧へ' })).toBeNull()
  })

  it('機械学習を使わないと決めても, 他の節に答えていない問いがあればその節へ移るボタンを先に出す', async () => {
    renderMixed(
      { ...MIXED, uses_ml: false, finished: false, findings: [MIXED.findings[0]!] },
      undefined,
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const note = await screen.findByRole('group', { name: '答え終えたときの案内' })
    expect(note).toHaveTextContent('1 の「課題」の節に、まだ答えていない問いがあります。')
    expect(within(note).getByRole('button', { name: '「課題」の節へ' })).toBeInTheDocument()
    expect(within(note).queryByRole('button', { name: '直すところへ' })).toBeNull()
  })

  it('機械学習を使わない問題は, 終えていなくても要点の欄に書き出すボタンを出さず, 残りの問いへ案内する', async () => {
    // jsdom は scrollIntoView を持たない
    Element.prototype.scrollIntoView = () => undefined
    renderMixed(
      {
        ...MIXED,
        uses_ml: false,
        finished: false,
        export_error: '機械学習を使わない問題は後続の段階に渡すものがありません',
        findings: [MIXED.findings[0]!],
      },
      undefined,
      '/problems/aaaaaaaaaaaa?section=2&export=0',
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(within(summary).getByText('機械学習を使わない')).toBeInTheDocument()
    expect(within(summary).queryByRole('button', { name: /書き出/ })).toBeNull()
    expect(within(summary).queryByText(/後続の段階に渡すものがありません/)).toBeNull()
    expect(summary).toHaveTextContent(
      '機械学習を使わないと決めました。1 の「課題」の節に、まだ答えていない問いがあります。答えると、問題の設定を終えられます。',
    )
    // ML-Studio の「書き出す」の行き先 (export) で開いても, 書き出すダイアログを開かない
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(within(summary).getByRole('button', { name: '答えていない問いへ' }))
    expect(await screen.findByRole('heading', { name: '1. 課題' })).toBeInTheDocument()
  })

  it('機械学習を使わない問題で直すところだけが残れば, 要点の欄から直すところへ移る', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed({
      ...MIXED,
      uses_ml: false,
      finished: false,
      questions: [pain, MIXED.questions[1]!],
      findings: [
        { level: 'error', id: 'issue.kpi.name', message: '指標が課題と食い違っています。' },
      ],
    })
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent(
      '機械学習を使わないと決めました。直すところが 1 件残っています。直すと、問題の設定を終えられます。',
    )
    expect(within(summary).queryByRole('button', { name: /書き出/ })).toBeNull()
    expect(within(summary).getByRole('button', { name: '直すところを開く' })).toBeInTheDocument()
  })

  it('機械学習を使って最後の節まで答えると, 書き出すボタンでダイアログを開く', async () => {
    // showModal は jsdom に無いので足す
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed(
      {
        ...MIXED,
        uses_ml: true,
        exportable: true,
        questions: [pain, MIXED.questions[1]!],
        findings: [],
      },
      undefined,
      '/problems/aaaaaaaaaaaa?section=2',
    )
    const note = await screen.findByRole('group', { name: '答え終えたときの案内' })
    expect(note).toHaveTextContent(
      '全ての問いに答えました。これで学習のプロジェクトを書き出せます。',
    )
    fireEvent.click(within(note).getByRole('button', { name: '書き出す' }))
    expect(
      await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' }),
    ).toBeInTheDocument()
  })

  it('問いの残る節と, 先へ進む先がある節には終わりの案内を出さない', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed({ ...MIXED, questions: [pain, MIXED.questions[1]!], findings: [] })
    expect(await screen.findByRole('button', { name: '先へ進む' })).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '答え終えたときの案内' })).toBeNull()
  })

  /** 答えなくても先へ進める任意の問い (2 の節) */
  const ASKED: Question = {
    ...questionOf('issue.guard.name', 2, '守る指標の名前は何ですか'),
    required: false,
    ask: true,
  }

  it('要点と確認の欄の数は, 答えなくても書き出せる任意の問いを数えない', async () => {
    // 流れで問う任意の問いが残っても, 要点, 確認の欄, 書き出す前の一覧は同じ 1 問と出す
    renderMixed({
      ...MIXED,
      uses_ml: true,
      exportable: true,
      questions: [MIXED.questions[0]!, MIXED.questions[1]!, ASKED],
      findings: [MIXED.findings[0]!],
      open_errors: [MIXED.findings[0]!],
    })
    const note = await screen.findByText(/まだ答えていない問いが 1 問あります。書き出すときに/)
    expect(note).not.toHaveTextContent('書き出しに必要なのは')
    expect(screen.getByRole('region', { name: '要点' })).toHaveTextContent(
      /次は 1 の節\s*\(全体で残り 1 問\)/,
    )
    const checks = screen.getByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent('まだ答えていない問いが 1 問あります。')
    // ダイアログの一覧も書き出しに要る 1 問だけで, 任意の問いを出していないと添える
    fireEvent.click(screen.getByRole('button', { name: '学習のプロジェクトを書き出す' }))
    const dialog = await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    expect(
      within(dialog).getByRole('heading', { name: 'まだ答えていない問いが 1 問あります' }),
    ).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      '答えなくても書き出せる任意の問いは、この一覧に出していません。',
    )
  })

  it('前の節に流れで問う任意の問いが残っても, 確認の欄の「次は」は要点と同じ必須の問いを指す', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const decision = questionOf('action.decision', 3, '行動の損得と制約は何ですか')
    renderMixed({
      ...MIXED,
      uses_ml: true,
      exportable: true,
      questions: [pain, MIXED.questions[1]!, ASKED, decision],
      progress: {
        answered: 2,
        required: 3,
        sections: [
          ...MIXED.progress.sections.map((s) => ({ ...s, answered: s.required })),
          { number: 3, title: '損得と制約', answered: 0, required: 1 },
        ],
      },
      findings: [{ level: 'error', id: 'action.decision', message: '答えてください。' }],
      open_errors: [{ level: 'error', id: 'action.decision', message: '答えてください。' }],
      through: 2,
      left: 1,
    })
    const checks = await screen.findByRole('region', { name: '確認' })
    expect(screen.getByRole('region', { name: '要点' })).toHaveTextContent(
      /次は 3 の節\s*\(全体で残り 1 問\)/,
    )
    expect(checks).toHaveTextContent('まだ答えていない問いが 1 問あります。')
    expect(checks).toHaveTextContent('次は 3 の節の「行動の損得と制約は何ですか」です。')
    expect(checks).not.toHaveTextContent(ASKED.title)
  })

  it('任意の問いを「答えない」にすると, 要点とダイアログは必須の問いの数だけを出す', async () => {
    renderMixed({
      ...MIXED,
      uses_ml: true,
      exportable: true,
      questions: [MIXED.questions[0]!, MIXED.questions[1]!, ASKED],
      findings: [MIXED.findings[0]!],
      open_errors: [MIXED.findings[0]!],
      declined: ['issue.guard.name'],
    })
    const note = await screen.findByText(/まだ答えていない問いが 1 問あります。書き出すときに/)
    expect(note).not.toHaveTextContent('書き出しに必要なのは')
    const checks = screen.getByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent('まだ答えていない問いが 1 問あります。')
    fireEvent.click(screen.getByRole('button', { name: '学習のプロジェクトを書き出す' }))
    const dialog = await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    expect(dialog).not.toHaveTextContent('答えなくても書き出せる任意の問いは')
  })

  it('必須の問いに全て答え, 直すところと任意の問いが残るときは, 要点とダイアログを同じ文にする', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed({
      ...MIXED,
      uses_ml: true,
      exportable: true,
      questions: [pain, MIXED.questions[1]!, ASKED],
      findings: [MIXED.findings[1]!],
      open_errors: [MIXED.findings[1]!],
    })
    expect(
      await screen.findByText(/直すところが 1 件残っています。書き出すときに/),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '学習のプロジェクトを書き出す' }))
    const dialog = await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    expect(
      within(dialog).getByRole('heading', { name: '直すところが 1 件残っています' }),
    ).toBeInTheDocument()
    expect(dialog).toHaveTextContent(
      '答えなくても書き出せる任意の問いは、この一覧に出していません。',
    )
  })

  it('答えていない問いは赤い「直す」にせず, 残りの数と次の問いを出す', async () => {
    renderMixed(MIXED)
    const nav = await screen.findByRole('navigation', { name: '問いの節' })
    expect(within(nav).getByRole('button', { name: /^1\b/ })).toHaveTextContent('残り 1')
    expect(within(nav).getByRole('button', { name: /^2\b/ })).toHaveTextContent('直す 1')
    // 要点の直すところは食い違いの 1 件だけ
    expect(screen.getByText('直す 1 件')).toBeInTheDocument()
    // 確認の欄は食い違いだけを並べ, 答えていない問いは次の 1 つだけを出す
    const checks = screen.getByRole('region', { name: '確認' })
    expect(within(checks).getByRole('heading', { name: '確認 (1)' })).toBeInTheDocument()
    expect(checks).toHaveTextContent('まだ答えていない問いが 1 問あります。')
    expect(checks).toHaveTextContent('次は 1 の節の「何に困っていますか」です。')
    expect(within(checks).getByRole('list', { name: '確認' })).not.toHaveTextContent(
      'に答えてください',
    )
    // 問いの下にも「答えてください」のエラーを出さない
    expect(screen.queryByText('「何に困っていますか」に答えてください。')).toBeNull()
  })

  it('答えていない問いだけなら, 要点は「食い違いなし」で確認の欄は直すところが無いと出す', async () => {
    renderMixed({ ...MIXED, findings: [MIXED.findings[0]!] })
    expect(await screen.findByText('食い違いなし')).toBeInTheDocument()
    const checks = screen.getByRole('region', { name: '確認' })
    expect(within(checks).getByRole('heading', { name: '確認 (0)' })).toBeInTheDocument()
    expect(checks).toHaveTextContent('今のところ、直すところはありません。')
    const nav = screen.getByRole('navigation', { name: '問いの節' })
    expect(within(nav).getByRole('button', { name: /^2\b/ })).toHaveTextContent('回答済み')
  })

  it('1 問も答えていなければ, 要点の確認は「まだ答えがありません」と出し, 食い違いなしと言わない', async () => {
    renderMixed(PROBLEM)
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(await within(summary).findByText('まだ答えがありません')).toBeInTheDocument()
    expect(summary).not.toHaveTextContent('食い違いなし')
    expect(summary).not.toHaveTextContent('直すところなし')
  })

  /** 6 の節に任意の問いだけが出る問題 (8 の節は今は問いなし) */
  function optionalOnly(questions: Question[]): Problem {
    return {
      ...MIXED,
      questions: [...MIXED.questions, ...questions],
      progress: {
        ...MIXED.progress,
        sections: [
          ...MIXED.progress.sections,
          { number: 6, title: '予測の時点で使える情報', answered: 0, required: 0 },
          { number: 8, title: '学習で見る指標', answered: 0, required: 0 },
        ],
      },
    }
  }
  const FORBIDDEN = {
    ...questionOf('information.forbidden', 6, '分かっていても使ってはいけない列はどれですか'),
    required: false,
  }

  it('任意の問いだけの節は, 答えていない間は回答済みでも問いなしでもなく「任意」と出す', async () => {
    // 6 の節に任意の「分かっていても使ってはいけない列はどれですか」だけが出る形
    renderMixed(optionalOnly([FORBIDDEN]))
    const nav = await screen.findByRole('navigation', { name: '問いの節' })
    const optional = within(nav).getByRole('button', { name: /^6\b/ })
    expect(optional).toHaveTextContent('任意')
    expect(optional).not.toHaveTextContent('回答済み')
    expect(optional).not.toHaveTextContent('問いなし')
    expect(within(nav).getByRole('button', { name: /^8\b/ })).toHaveTextContent('問いなし')
    expect(
      screen.getByRole('option', { name: /^6\. 予測の時点で使える情報（任意）$/ }),
    ).toBeInTheDocument()
  })

  it('確認の一覧を作れないときは, 全て答えた節を「確認できません」と出す', async () => {
    renderMixed({
      ...optionalOnly([{ ...FORBIDDEN, value: 'rain', answered: true }]),
      failed: [{ key: 'findings', name: '確認の一覧', reason: '理由。' }],
    })
    const nav = await screen.findByRole('navigation', { name: '問いの節' })
    const section = within(nav).getByRole('button', { name: /^6\b/ })
    expect(section).toHaveTextContent('確認できません')
    expect(section).not.toHaveTextContent('任意')
    expect(
      screen.getByRole('option', { name: /^6\. 予測の時点で使える情報（確認できません）$/ }),
    ).toBeInTheDocument()
  })

  it('任意の問いだけの節は, 全て答えたか「答えない」にしたら回答済みの印を出す', async () => {
    // 答えた後
    renderMixed(optionalOnly([{ ...FORBIDDEN, value: 'rain', answered: true }]))
    let nav = await screen.findByRole('navigation', { name: '問いの節' })
    expect(within(nav).getByRole('button', { name: /^6\b/ })).toHaveTextContent('回答済み')
    expect(
      screen.getByRole('option', { name: /^6\. 予測の時点で使える情報（回答済み）$/ }),
    ).toBeInTheDocument()
    cleanup()

    // 流れで問う任意の問いに「答えない」を選んだ後
    const asked = {
      ...questionOf('information.extra', 6, '他に使える情報はありますか'),
      required: false,
      ask: true,
    }
    renderMixed({
      ...optionalOnly([{ ...FORBIDDEN, value: 'x', answered: true }, asked]),
      declined: [asked.id],
    })
    nav = await screen.findByRole('navigation', { name: '問いの節' })
    expect(within(nav).getByRole('button', { name: /^6\b/ })).toHaveTextContent('回答済み')
    cleanup()

    // 「答えない」も選んでいなければ, まだ「任意」
    renderMixed(optionalOnly([{ ...FORBIDDEN, value: 'x', answered: true }, asked]))
    nav = await screen.findByRole('navigation', { name: '問いの節' })
    expect(within(nav).getByRole('button', { name: /^6\b/ })).not.toHaveTextContent('回答済み')
  })

  it('書き出せない理由は, 答えていない問いの催促だけなら言い換え, 他の理由は隠さない', async () => {
    const todoOnly = { ...MIXED, findings: [MIXED.findings[0]!] }
    renderMixed({
      ...todoOnly,
      export_error: '問題に直すところがあります: 「何に困っていますか」に答えてください。',
    })
    expect(
      await screen.findByText('まだ答えていない問いに答えると、書き出せるかが分かります。'),
    ).toBeInTheDocument()
    cleanup()
    renderMixed({ ...todoOnly, export_error: 'この正解の種類のテンプレートはまだ書き出せません' })
    expect(
      await screen.findByText('この正解の種類のテンプレートはまだ書き出せません。'),
    ).toBeInTheDocument()
  })

  it('答えの組で書き出せない理由は, 答えていない問いが残っても確認の欄とボタンの下に同じ文で出す', async () => {
    // API は理由を, 変える問い (ここでは答えた 2 の節の問い) の error として確認に足す
    const reason = '作り方を「一から学習」に変えると書き出せます。'
    renderMixed({
      ...MIXED,
      findings: [MIXED.findings[0]!, { level: 'error', id: 'issue.kpi.name', message: reason }],
      export_error: reason,
    })
    const shown = await screen.findAllByText(reason)
    // 確認の欄の項目と, 書き出すボタンの下の文
    expect(shown.length).toBeGreaterThanOrEqual(2)
    expect(document.getElementById('export-reason')).toHaveTextContent(reason)
    expect(
      screen.queryByText('まだ答えていない問いに答えると、書き出せるかが分かります。'),
    ).toBeNull()
    // 確認の欄の「次は」は, 答えていない問いでなく, 理由を直すために変える問いを指す
    const checks = screen.getByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent(/今の答えの組み合わせでは書き出せないので、2 の節の「/)
    expect(checks).not.toHaveTextContent(/次は 1 の節/)
  })

  it('全てに答えた後も, 書き出せない理由の問いへの案内を出し, 文の末尾の「。」の違いでは外れない', async () => {
    // 確認の項目は「。」で閉じ, export_error は閉じない (ML-Quest の project_error の文)
    const reason = '出力の形を「クラス」「値」「分布」のどれかにしてください'
    renderMixed({
      ...MIXED,
      questions: [
        { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true },
        MIXED.questions[1]!,
      ],
      progress: {
        answered: 2,
        required: 2,
        sections: [
          { number: 1, title: '課題', answered: 1, required: 1 },
          { number: 2, title: '解けたと言える指標', answered: 1, required: 1 },
        ],
      },
      findings: [{ level: 'error', id: 'issue.kpi.name', message: `${reason}。` }],
      export_error: reason,
      left: 0,
    })
    const checks = await screen.findByRole('region', { name: '確認' })
    // 書き出せると読める文は出さず, 理由の問いを見直す案内を出す
    expect(checks).toHaveTextContent('必須の問いには全て答えました。')
    expect(checks).not.toHaveTextContent('任意の問いに答えなくても、書き出せます')
    expect(checks).toHaveTextContent(
      '今の答えの組み合わせでは書き出せないので、2 の節の「指標の名前は何ですか」を見直してください。',
    )
    fireEvent.click(within(checks).getByRole('button', { name: 'この問いへ移る' }))
    expect(await screen.findByRole('textbox', { name: '指標の名前は何ですか' })).toBeInTheDocument()
  })

  it('段に分けた問題では, 段の名前と書き出せない理由が同じ文の項目の問いを「次は」で指す', async () => {
    // 2 段目だけが答えの組で書き出せず, API はその理由を, 頭に段の名前を付けて 2 段目の問いの
    // error として足す. 段の名前に「」」が入っても, その段の export_error と照らして当てる.
    // 1 段目に同じ理由の文の項目があっても, 1 段目は書き出せるので指さない
    const reason = '正解の出どころが「無い」なので、予測するモデルを学習できません'
    const umbrella = '傘」と雨'
    const stage = (index: number, name: string, error: string | null) => ({
      index,
      name,
      final: index === 1,
      handoff: null,
      handoff_error: null,
      exportable: error === null,
      export_error: error,
      skeleton_type: null,
      data_table: false,
      open_errors: [],
      project: null,
      requires: [],
    })
    const source: Question = {
      ...MIXED.questions[1]!,
      id: 'ml.parts.1.target.source',
      title: '正解は誰が、いつ、どう確定させますか (正解の出どころ)',
      part: 1,
    }
    renderMixed({
      ...MIXED,
      questions: [...MIXED.questions, source],
      parts: [stage(0, '天気', null), stage(1, umbrella, reason)],
      findings: [
        MIXED.findings[0]!,
        { level: 'error', id: 'ml.parts.0.target.source', message: `「天気」の段: ${reason}。` },
        {
          level: 'error',
          id: 'ml.parts.1.target.source',
          message: `「${umbrella}」の段: ${reason}。`,
        },
      ],
      export_error: '段に分けた問題です。学習のプロジェクトは段ごとに書き出します。',
    })
    const checks = await screen.findByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent(`「${umbrella}」の段: ${reason}。`)
    expect(checks).toHaveTextContent(
      '今の答えの組み合わせでは書き出せないので、2 の節の「正解は誰が、いつ、どう確定させますか (正解の出どころ)」を見直してください。',
    )
    expect(checks).not.toHaveTextContent(/次は 1 の節/)
  })

  it('進み具合は節の単位で出し, 答えで問いが増えたら理由を添える', async () => {
    // 1 の節に答えると, 2 の節の問いが 2 つ増える
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const grown: Problem = {
      ...MIXED,
      questions: [
        pain,
        MIXED.questions[1]!,
        questionOf('issue.kpi.better', 2, '向きはどちらですか'),
        questionOf('issue.kpi.unit', 2, '単位は何ですか'),
      ],
      progress: {
        answered: 2,
        required: 4,
        sections: [
          { number: 1, title: '課題', answered: 1, required: 1 },
          { number: 2, title: '解けたと言える指標', answered: 1, required: 3 },
        ],
      },
      findings: [],
      through: 1,
      left: 2,
    }
    renderMixed({ ...MIXED, findings: [MIXED.findings[0]!] }, grown)
    // 要点の進み具合は問題の一覧の行と同じ言い方で, 問いの数は出さない
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent(/次は 1 の節\s*\(全体で残り 1 問\)/)
    expect(screen.queryByText(/答えた問い/)).toBeNull()
    const box = screen.getByRole('textbox', { name: '何に困っていますか' })
    confirmText(box, '廃棄が多い')
    await waitFor(() => expect(summary).toHaveTextContent(/次は 2 の節\s*\(全体で残り 2 問\)/))
    expect(
      screen.getByText(
        '「何に困っていますか」に答えたので、答える問いが 2 問増えました。増えたのは 2 の節です。',
      ),
    ).toBeInTheDocument()
  })

  it('保存の文に, 保存したときの次に答える問いを添える', async () => {
    const owner = questionOf('issue.owner', 1, '誰が困っていますか')
    const todoOwner = {
      level: 'error' as const,
      id: 'issue.owner',
      message: '「誰が困っていますか」に答えてください。',
    }
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed(
      {
        ...MIXED,
        questions: [MIXED.questions[0]!, owner, MIXED.questions[1]!],
        findings: [MIXED.findings[0]!, todoOwner],
      },
      { ...MIXED, questions: [pain, owner, MIXED.questions[1]!], findings: [todoOwner] },
    )
    const box = await screen.findByRole('textbox', { name: '何に困っていますか' })
    confirmText(box, '廃棄が多い')
    expect(
      await screen.findByText(
        '「何に困っていますか」を保存しました。次は「誰が困っていますか」です。',
      ),
    ).toBeInTheDocument()
  })

  describe('別の問いを続けて確定したとき, 先に確定した問いの結果をその問いに出す', () => {
    const pain = questionOf('issue.pain', 1, '何に困っていますか')
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const BOTH: Problem = { ...MIXED, questions: [pain, owner, MIXED.questions[1]!], findings: [] }
    /** 何に困っていますかの保存を止めておき, 後から成功か失敗で返す */
    function renderHeld() {
      let release: (response: Response) => void = () => undefined
      const held = new Promise<Response>((resolve) => (release = resolve))
      vi.stubGlobal(
        'fetch',
        trackDeclined((input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
          if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
          if (url.endsWith('/answers')) {
            const body = String(init?.body ?? '')
            if (body.includes('issue.pain')) return held
            const answered = { ...owner, value: '店長', answered: true }
            return Promise.resolve(Response.json({ ...BOTH, questions: [pain, answered] }))
          }
          return Promise.resolve(Response.json(BOTH))
        }),
      )
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
            <Routes>
              <Route path="/problems/:id" element={<ProblemPage />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      return (response: Response) => release(response)
    }
    afterEach(() => localStorage.clear())

    it('後から失敗したら, 先の問いを書ける形に戻してエラーを出す', async () => {
      const release = renderHeld()
      const box = await screen.findByRole('textbox', { name: '何に困っていますか' })
      confirmText(box, '廃棄が多い')
      const other = screen.getByRole('textbox', { name: '誰の課題ですか' })
      confirmText(other, '店長')
      release(Response.json({ detail: '書けません' }, { status: 400 }))
      expect(await screen.findByText(/保存できませんでした。.*書けません/)).toBeInTheDocument()
      expect(box).toHaveValue('廃棄が多い')
      expect(box).not.toHaveAttribute('readonly')
      expect(localStorage.getItem('pathfinder-draft:aaaaaaaaaaaa:issue.pain')).not.toBeNull()
    })

    it('後から成功したら, 先の問いの書きかけを消す', async () => {
      const release = renderHeld()
      const box = await screen.findByRole('textbox', { name: '何に困っていますか' })
      confirmText(box, '廃棄が多い')
      confirmText(screen.getByRole('textbox', { name: '誰の課題ですか' }), '店長')
      expect(localStorage.getItem('pathfinder-draft:aaaaaaaaaaaa:issue.pain')).not.toBeNull()
      const saved = { ...pain, value: '廃棄が多い', answered: true }
      release(Response.json({ ...BOTH, questions: [saved, owner, MIXED.questions[1]!] }))
      await waitFor(() =>
        expect(localStorage.getItem('pathfinder-draft:aaaaaaaaaaaa:issue.pain')).toBeNull(),
      )
      expect(box).toHaveAttribute('readonly')
      expect(screen.queryByText(/保存できませんでした/)).not.toBeInTheDocument()
    })
  })

  it('節に答える問いが残っていなければ, 保存の文に次を添えない', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed(MIXED, { ...MIXED, questions: [pain, MIXED.questions[1]!], findings: [] })
    const box = await screen.findByRole('textbox', { name: '何に困っていますか' })
    confirmText(box, '廃棄が多い')
    expect(await screen.findByText('「何に困っていますか」を保存しました。')).toBeInTheDocument()
  })

  it('答えで問いが減ったときも, 理由と減った節を出す', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const fewer: Problem = {
      ...MIXED,
      questions: [pain],
      progress: {
        answered: 1,
        required: 1,
        sections: [
          { number: 1, title: '課題', answered: 1, required: 1 },
          { number: 2, title: '解けたと言える指標', answered: 0, required: 0 },
        ],
      },
      findings: [],
      through: 2,
      left: 0,
    }
    renderMixed({ ...MIXED, findings: [MIXED.findings[0]!] }, fewer)
    const box = await screen.findByRole('textbox', { name: '何に困っていますか' })
    confirmText(box, '廃棄が多い')
    expect(
      await screen.findByText(
        '「何に困っていますか」に答えたので、答える問いが 1 問減りました。減ったのは 2 の節です。',
      ),
    ).toBeInTheDocument()
    // 問いの無い節は終えたとみなし, 全ての節を数える
    expect(screen.getByText('全ての節に答えた')).toBeInTheDocument()
  })

  /**
   * 答えた「誰の課題ですか」の答えを消して確定し, すぐ後ろの「何に困っていますか」の欄に移って書き始める.
   * 応答が来て, 次に答える問いが「誰の課題ですか」に戻るまで待ち, 書いている欄を返す.
   * kind で「何に困っていますか」の形 (文か数の並びか) を, typed で書く値を決める
   */
  async function clearOwnerAndType(
    kind: Question['kind'] = 'text',
    typed = '廃棄が',
  ): Promise<HTMLElement> {
    Element.prototype.scrollIntoView = () => undefined
    const owner = {
      ...questionOf('issue.owner', 1, '誰の課題ですか'),
      value: '店長',
      answered: true,
    }
    const rest = MIXED.questions.map((q) => (q.id === 'issue.pain' ? { ...q, kind } : q))
    const before = {
      ...MIXED,
      questions: [owner, ...rest],
      findings: [MIXED.findings[0]!],
    }
    // 誰の課題かの答えを消した後の応答 (次に答える問いが前の問いに戻る)
    const after = {
      ...before,
      questions: [{ ...owner, value: null, answered: false }, ...rest],
      findings: [
        {
          level: 'error' as const,
          id: 'issue.owner',
          message: '「誰の課題ですか」に答えてください。',
        },
        MIXED.findings[0]!,
      ],
    }
    renderMixed(before, after)
    await openAnswered('誰の課題ですか')
    await openAnswered('何に困っていますか')
    const pain = await screen.findByRole('textbox', { name: '何に困っていますか' })
    confirmText(screen.getByRole('textbox', { name: '誰の課題ですか' }), '')
    fireEvent.focus(pain)
    fireEvent.change(pain, { target: { value: typed } })
    await waitFor(() =>
      expect(
        within(screen.getByText('次に答える問い').parentElement!).getByRole('textbox', {
          name: '誰の課題ですか',
        }),
      ).toBeInTheDocument(),
    )
    return pain
  }

  it('答えを消して次に答える問いが前に戻っても, 入力中の問いは畳まない', async () => {
    const pain = await clearOwnerAndType()
    expect(screen.getByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
    // 書きかけがあるので, focus が外れても畳まない (別のアプリへ移った後に戻っても欄が見える)
    fireEvent.blur(pain)
    expect(screen.getByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
    // 書きかけを消して focus が外れたら, 今までどおり畳む
    fireEvent.focus(pain)
    fireEvent.change(pain, { target: { value: '' } })
    fireEvent.blur(pain)
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: '何に困っていますか' })).toBeNull(),
    )
  })

  it('入力中の問いの中で focus が移っても畳まない', async () => {
    const pain = await clearOwnerAndType()
    // 同じ問いの「確定」へ focus が移っても, 問いは開いたまま
    const confirm = within(pain.closest<HTMLElement>('[id^="field-"]')!).getByRole('button', {
      name: '確定',
    })
    fireEvent.blur(pain, { relatedTarget: confirm })
    expect(screen.getByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
    fireEvent.focus(confirm)
    // 問いの外へ focus が移っても, 書きかけがあるので畳まない
    fireEvent.blur(confirm)
    expect(screen.getByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
  })

  it('数の並びの問いも, 書きかけがあれば focus が外れても畳まない', async () => {
    const levels = await clearOwnerAndType('numbers', '0.1,0.5')
    fireEvent.blur(levels)
    expect(screen.getByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
    // 書きかけを消して focus が外れたら, 今までどおり畳む
    fireEvent.focus(levels)
    fireEvent.change(levels, { target: { value: '' } })
    fireEvent.blur(levels)
    await waitFor(() =>
      expect(screen.queryByRole('textbox', { name: '何に困っていますか' })).toBeNull(),
    )
  })

  it('書きかけのある問いは, 画面を開き直しても畳まない', async () => {
    await clearOwnerAndType()
    // 別のアプリへ移って戻ったときのように, focus の無い状態で描き直す
    cleanup()
    renderMixed(
      {
        ...MIXED,
        questions: [
          { ...questionOf('issue.owner', 1, '誰の課題ですか'), value: null, answered: false },
          ...MIXED.questions,
        ],
        findings: [
          {
            level: 'error' as const,
            id: 'issue.owner',
            message: '「誰の課題ですか」に答えてください。',
          },
          MIXED.findings[0]!,
        ],
      },
      MIXED,
    )
    const pain = await screen.findByRole('textbox', { name: '何に困っていますか' })
    expect(pain).toBeVisible()
    expect(pain).toHaveValue('廃棄が')
  })

  it('次に答える問いより後のまだ答えていない問いは畳み, 押すと全て出す', async () => {
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    renderMixed({
      ...MIXED,
      questions: [owner, ...MIXED.questions],
      findings: [
        { level: 'error', id: 'issue.owner', message: '「誰の課題ですか」に答えてください。' },
        MIXED.findings[0]!,
      ],
    })
    expect(await screen.findByText('次に答える問い')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '誰の課題ですか' })).toBeVisible()
    expect(screen.queryByRole('textbox', { name: '何に困っていますか' })).toBeNull()
    expect(
      screen.getByText(
        'この節には、ほかに 1 問あります。「次に答える問い」に答えると、順に出ます。',
      ),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'この節の問いを全て出す' }))
    expect(screen.getByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
  })

  it('まだ入れていない手元のデータを次に答える問いにし, 答えた問いと確認の付いた問いは畳まない', async () => {
    const source = { ...dataQuestion(null), section: 1 }
    // 流れで問う任意の問い (流れで問わない任意の問いは ② 調整する欄に置くため)
    const later = (id: string, title: string, extra: Partial<Question> = {}): Question => ({
      ...questionOf(id, 1, title),
      required: false,
      ask: true,
      ...extra,
    })
    renderMixed({
      ...MIXED,
      questions: [
        source,
        { ...questionOf('r', 1, '必須の問い'), required: true },
        later('a', '答えた問い', { value: 'x', answered: true }),
        later('b', '確認の付いた問い'),
        later('c', '空の任意の問い'),
      ],
      findings: [
        { level: 'error', id: 'r', message: '「必須の問い」に答えてください。' },
        { level: 'warning', id: 'b', message: '見直してください。' },
      ],
    })
    // 手元のデータの欄は, 後ろに必須の問いが残る間は先に答える問いにする
    expect(await screen.findByText('次に答える問い')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '必須の問い' })).toBeVisible()
    // 答えた問いは答えの要約 1 行に畳み, 押すと開く
    expect(screen.queryByRole('textbox', { name: '答えた問い' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^答えた問い/ }))
    expect(screen.getByRole('textbox', { name: '答えた問い' })).toBeVisible()
    expect(screen.getByRole('textbox', { name: '確認の付いた問い' })).toBeVisible()
    expect(screen.queryByRole('textbox', { name: '空の任意の問い' })).toBeNull()
    expect(screen.getByText(/ほかに 1 問あります/)).toBeInTheDocument()
  })

  /** 1 の節に 3 つの必須の文の問いを持ち, 答えを保存するたびに答えを反映して返す問題を描く */
  function renderSteps(first: string | null) {
    Element.prototype.scrollIntoView = () => undefined
    const titles: [string, string][] = [
      ['a', '問い A'],
      ['b', '問い B'],
      ['c', '問い C'],
    ]
    const values: Record<string, string | null> = { a: first, b: null, c: null }
    const view = (): Problem => ({
      ...MIXED,
      questions: [
        ...titles.map(([key, title]) => ({
          ...questionOf(key, 1, title),
          value: values[key] ?? null,
          answered: values[key] != null,
        })),
        MIXED.questions[1]!,
      ],
      findings: titles
        .filter(([key]) => values[key] == null)
        .map(([key, title]) => ({
          level: 'error' as const,
          id: key,
          message: `「${title}」に答えてください。`,
        })),
    })
    vi.stubGlobal(
      'fetch',
      trackDeclined((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/answers')) {
          const sent = JSON.parse(String(init?.body ?? '{}')) as {
            id: string
            value: string | null
          }
          values[sent.id] = sent.value || null
        }
        return Promise.resolve(Response.json(view()))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return values
  }

  it('畳んだ問いの答えが消えて答え直したときは, 答えた直後なので開いたままにする', async () => {
    const values = renderSteps('あ')
    expect(await screen.findByRole('button', { name: /^問い A、答え: あ/ })).toBeInTheDocument()
    // 別の所の変更で問い A の答えが消えたことを, 次の保存の返事で知る
    values.a = null
    confirmText(await screen.findByRole('textbox', { name: '問い B' }), 'い')
    expect(await screen.findByText(/「問い B」を保存しました/)).toBeInTheDocument()
    confirmText(await screen.findByRole('textbox', { name: '問い A' }), 'あ')
    expect(await screen.findByText(/「問い A」を保存しました/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '問い A' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /^問い A、答え/ })).toBeNull()
  })

  it('答えると前に答えた問いが畳まれ, 答えた直後の問いは開いたままになる', async () => {
    renderSteps(null)
    confirmText(await screen.findByRole('textbox', { name: '問い A' }), 'あ')
    expect(await screen.findByText(/「問い A」を保存しました/)).toBeInTheDocument()
    // 答えた直後の問いは開いたまま
    expect(screen.getByRole('textbox', { name: '問い A' })).toBeVisible()
    confirmText(await screen.findByRole('textbox', { name: '問い B' }), 'い')
    expect(await screen.findByText(/「問い B」を保存しました/)).toBeInTheDocument()
    // その次の問いに答えると, 前の問いは要約 1 行に畳まれる
    const row = await screen.findByRole('button', { name: '問い A、答え: あ、開いて直す' })
    expect(row).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('textbox', { name: '問い A' })).toBeNull()
    expect(screen.getByRole('textbox', { name: '問い B' })).toBeVisible()
    expect(screen.getByRole('textbox', { name: '問い C' })).toBeVisible()
  })

  it('押して開いた問いは, 次の問いに答えても畳まない', async () => {
    renderSteps('あ')
    // 開いたときに次に答える問いがある節なので, 答えた問いは畳む
    const row = await screen.findByRole('button', { name: /^問い A、答え: あ/ })
    fireEvent.click(row)
    expect(screen.getByRole('textbox', { name: '問い A' })).toBeVisible()
    confirmText(await screen.findByRole('textbox', { name: '問い B' }), 'い')
    expect(await screen.findByText(/「問い B」を保存しました/)).toBeInTheDocument()
    confirmText(await screen.findByRole('textbox', { name: '問い C' }), 'う')
    expect(await screen.findByText(/「問い C」を保存しました/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '問い A' })).toBeVisible()
    // 開いていない問い B は畳む
    expect(await screen.findByRole('button', { name: /^問い B、答え: い/ })).toBeInTheDocument()
  })

  it('答えの埋まった節を開いたときは, 答えた問いを畳まない', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed({ ...MIXED, questions: [pain, MIXED.questions[1]!], findings: [] })
    expect(await screen.findByRole('textbox', { name: '何に困っていますか' })).toBeVisible()
    expect(screen.queryByRole('button', { name: /^何に困っていますか/ })).toBeNull()
  })

  it('節の必須の問いに全て答えると, 次の節へ進むボタンを出す', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    renderMixed({ ...MIXED, questions: [pain, MIXED.questions[1]!], findings: [] })
    expect(
      await screen.findByText('この節の問いは全て済みました。次は「解けたと言える指標」の節です。'),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '先へ進む' }))
    expect(
      await screen.findByRole('heading', { name: '2. 解けたと言える指標' }),
    ).toBeInTheDocument()
  })
  it('答えで後が変わる任意の問い (ask) も次に答える問いにし, 「答えない」で次へ進む', async () => {
    localStorage.clear()
    // jsdom は scrollIntoView を持たない
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('extra', 1, 'まとめて予測する列はありますか'),
      required: false,
      ask: true,
    }
    const plain: Question = { ...questionOf('plain', 1, '空の任意の問い'), required: false }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    renderMixed({
      ...MIXED,
      questions: [pain, asked, plain, owner, MIXED.questions[1]!],
      findings: [
        { level: 'error', id: 'issue.owner', message: '「誰の課題ですか」に答えてください。' },
      ],
    })
    // 必須の問いより前の, 流れで問う任意の問いが次に答える問いになり, 後ろは畳む
    const marker = await screen.findByText('次に答える問い')
    const askedBox = marker.parentElement!
    expect(
      within(askedBox).getByRole('textbox', { name: 'まとめて予測する列はありますか' }),
    ).toBeVisible()
    expect(screen.queryByRole('textbox', { name: '誰の課題ですか' })).toBeNull()
    // 「答えない」を押すと, 次の必須の問いへ移る. 選んだことは問題ごとに記録する
    fireEvent.click(within(askedBox).getByRole('button', { name: '答えない' }))
    expect(await screen.findByRole('textbox', { name: '誰の課題ですか' })).toBeVisible()
    expect(
      screen.getByText(
        '「まとめて予測する列はありますか」は答えないことにしました。次は「誰の課題ですか」です。',
      ),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: '誰の課題ですか' })).toHaveFocus(),
    )
    expect(screen.getByRole('textbox', { name: 'まとめて予測する列はありますか' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '答えない' })).toBeNull()
    // 選んだ問いはバックエンドに記録し, 記録できたら localStorage から外す
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([input, init]) =>
              String(input).endsWith('/declined') && init?.body === JSON.stringify({ id: 'extra' }),
          ),
      ).toBe(true),
    )
    await waitFor(() => expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull())
  })

  /**
   * 使えるデータの列 (names) と, 流れで問う列の問いを持つ問題を開く. 答えは送った値を返す. withOwner が
   * false なら, 後ろの必須の問い「誰の課題ですか」を持たない (列の問いに答えると全ての節を終える)
   */
  function renderColumnsAsk(names: string[] | null, withOwner = true) {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const columns: Question = {
      ...questionOf('information.columns', 1, '使えるデータの列はどれですか'),
      kind: 'list',
      value: names,
      answered: names !== null,
    }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const todoOwner = {
      level: 'error' as const,
      id: 'issue.owner',
      message: '「誰の課題ですか」に答えてください。',
    }
    // 保存した答えを返す問題 (印の数だけ答えが増える). 進み具合はバックエンドと同じく, 列の問いに
    // 印が 1 つでもあれば答えたとして数える
    const view = (value: unknown): Problem => {
      const answered = Array.isArray(value) && value.length > 0
      const extra: Question = {
        ...questionOf('extra', 1, 'まとめて予測する列はありますか'),
        kind: 'columns',
        required: false,
        ask: true,
        value,
        answered,
      }
      if (withOwner)
        return {
          ...MIXED,
          questions: [pain, columns, extra, owner, MIXED.questions[1]!],
          findings: [todoOwner],
        }
      return {
        ...MIXED,
        questions: [pain, columns, extra, MIXED.questions[1]!],
        progress: {
          answered: 3,
          required: 3,
          sections: [
            { ...MIXED.progress.sections[0]!, answered: 2, required: 2 },
            MIXED.progress.sections[1]!,
          ],
        },
        findings: [],
        through: answered ? 2 : 0,
        left: answered ? 0 : 1,
      }
    }
    vi.stubGlobal(
      'fetch',
      trackDeclined((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (init?.method === 'PUT')
          return Promise.resolve(
            Response.json(view((JSON.parse(String(init.body)) as { value: unknown }).value)),
          )
        return Promise.resolve(Response.json(view(null)))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('列を 2 つ以上選べる問いは, 1 つ目に印を付けても「選び終えた」を押すまで次に答える問いのままにする', async () => {
    renderColumnsAsk(['humidity', 'pressure'])
    const box = () => screen.getByText('次に答える問い').parentElement!
    await screen.findByText('次に答える問い')
    // 1 つ目に印を付けても, 次に答える問いは移らず, 「選び終えた」が出る
    fireEvent.click(within(box()).getByRole('checkbox', { name: /humidity/ }))
    expect(await within(box()).findByRole('button', { name: '選び終えた' })).toBeVisible()
    expect(within(box()).getByRole('checkbox', { name: /humidity/ })).toBeChecked()
    expect(
      screen.getByText('「まとめて予測する列はありますか」を保存しました。'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '誰の課題ですか' })).toBeNull()
    // 2 つ目も同じ問いのまま選べる
    fireEvent.click(within(box()).getByRole('checkbox', { name: 'pressure' }))
    await waitFor(() =>
      expect(within(box()).getByRole('checkbox', { name: 'pressure' })).toBeChecked(),
    )
    expect(within(box()).getByRole('checkbox', { name: /humidity/ })).toBeChecked()
    // 「選び終えた」を押すと, 次の必須の問いへ移る
    fireEvent.click(within(box()).getByRole('button', { name: '選び終えた' }))
    expect(await screen.findByRole('textbox', { name: '誰の課題ですか' })).toBeVisible()
    expect(
      screen.getByText(
        '「まとめて予測する列はありますか」を選び終えました。次は「誰の課題ですか」です。',
      ),
    ).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: '誰の課題ですか' })).toHaveFocus(),
    )
    expect(screen.queryByRole('button', { name: '選び終えた' })).toBeNull()
  })

  it('列を選ぶ問いに印を付けている途中は, 応答で全ての節を終えていても要点の進み具合をその節で止める', async () => {
    renderColumnsAsk(['humidity', 'pressure'], false)
    const summary = await screen.findByRole('region', { name: '要点' })
    const box = () => screen.getByText('次に答える問い').parentElement!
    await screen.findByText('次に答える問い')
    expect(summary).toHaveTextContent(/次は 1 の節\s*\(全体で残り 1 問\)/)
    // 1 つ目の印で答えたことになっても, 「選び終えた」を押すまでは 1 の節に残る
    fireEvent.click(within(box()).getByRole('checkbox', { name: /humidity/ }))
    expect(await within(box()).findByRole('button', { name: '選び終えた' })).toBeVisible()
    expect(summary).toHaveTextContent(/次は 1 の節\s*\(全体で残り 1 問\)/)
    // 「選び終えた」を押すと, 応答のとおり全ての節を終える
    fireEvent.click(within(box()).getByRole('button', { name: '選び終えた' }))
    await waitFor(() => expect(summary).toHaveTextContent('全ての節に答えた'))
  })

  it('列が分からず名前を書く欄では「選び終えた」を出さず, 保存したら次へ移る', async () => {
    renderColumnsAsk(null)
    const box = await screen.findByRole('textbox', { name: 'まとめて予測する列はありますか' })
    expect(screen.queryByRole('button', { name: '選び終えた' })).toBeNull()
    confirmText(box, 'humidity\npressure')
    expect(await screen.findByRole('textbox', { name: '誰の課題ですか' })).toBeVisible()
    expect(
      screen.getByText(
        '「まとめて予測する列はありますか」を保存しました。次は「誰の課題ですか」です。',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '選び終えた' })).toBeNull()
  })

  it('「次に答える問い」に答えると, 新しく次になった問いの頭を見える所に出す', async () => {
    // 選択肢の多い問いは「確定」で選んだ分だけに縮むので, 画面を動かさないと次の問いが画面の外に出る
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const left = {
      level: 'error' as const,
      id: 'issue.owner',
      message: '「誰の課題ですか」に答えてください。',
    }
    const before = {
      ...MIXED,
      questions: [MIXED.questions[0]!, owner, MIXED.questions[1]!],
      findings: [MIXED.findings[0]!, left],
    }
    const after = {
      ...before,
      questions: [
        { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true },
        owner,
        MIXED.questions[1]!,
      ],
      findings: [left],
    }
    renderMixed(before, after, '/problems/aaaaaaaaaaaa?section=1')
    confirmText(await screen.findByRole('textbox', { name: '何に困っていますか' }), '廃棄が多い')
    await screen.findByText('「何に困っていますか」を保存しました。次は「誰の課題ですか」です。')
    const mark = screen.getByText('次に答える問い')
    expect(mark.parentElement).toHaveTextContent('誰の課題ですか')
    expect(scrolled).toContain(mark)
  })

  it('前の答えを直したときは, 次に答える問いへ画面を動かさない', async () => {
    // 直した所を見ているので, 次の問いへ連れて行かない
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const findings = [
      {
        level: 'error' as const,
        id: 'issue.owner',
        message: '「誰の課題ですか」に答えてください。',
      },
    ]
    const before = { ...MIXED, questions: [pain, owner, MIXED.questions[1]!], findings }
    const after = {
      ...before,
      questions: [{ ...pain, value: '売れ残りが多い' }, owner, MIXED.questions[1]!],
    }
    renderMixed(before, after, '/problems/aaaaaaaaaaaa?section=1')
    await openAnswered('何に困っていますか')
    confirmText(screen.getByRole('textbox', { name: '何に困っていますか' }), '売れ残りが多い')
    await screen.findByText('「何に困っていますか」を保存しました。次は「誰の課題ですか」です。')
    expect(scrolled.filter((element) => element.id.startsWith('n-'))).toEqual([])
  })

  it('保存に失敗した後に他の読み直しで次の問いが替わっても, 画面を動かさない', async () => {
    // 動かすのは, 保存できた答えが描かれたときだけ
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const left = {
      level: 'error' as const,
      id: 'issue.owner',
      message: '「誰の課題ですか」に答えてください。',
    }
    const before = {
      ...MIXED,
      questions: [MIXED.questions[0]!, owner, MIXED.questions[1]!],
      findings: [MIXED.findings[0]!, left],
    }
    const later = {
      ...before,
      version: 'v2',
      questions: [
        { ...MIXED.questions[0]!, value: '他のアプリで書いた', answered: true },
        owner,
        MIXED.questions[1]!,
      ],
      findings: [left],
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/answers') && init?.method === 'PUT')
          return Promise.resolve(Response.json({ detail: '保存できません' }, { status: 400 }))
        return Promise.resolve(Response.json(before))
      }),
    )
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=1']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    confirmText(await screen.findByRole('textbox', { name: '何に困っていますか' }), '廃棄が多い')
    await screen.findByText(/保存できませんでした。/)
    // 他のアプリの書き換えで, 次に答える問いが替わった結果が届く
    act(() => client.setQueryData(['problem', 'aaaaaaaaaaaa'], later))
    await waitFor(() =>
      expect(screen.getByText('次に答える問い').parentElement).toHaveTextContent('誰の課題ですか'),
    )
    expect(scrolled.filter((element) => element.id.startsWith('n-'))).toEqual([])
  })

  it('必須の問いに全て答えても, 流れで問う任意の問いが残れば先へ進むを出さない', async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('positive', 1, '陽性クラスはどれですか'),
      required: false,
      ask: true,
    }
    renderMixed({ ...MIXED, questions: [pain, asked, MIXED.questions[1]!], findings: [] })
    expect(await screen.findByText('次に答える問い')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '先へ進む' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '答えない' }))
    const forward = await screen.findByRole('button', { name: '先へ進む' })
    await waitFor(() => expect(forward).toHaveFocus())
    expect(screen.queryByText('次に答える問い')).toBeNull()
  })

  it('流れで問う任意の問いの答えを消したら, 「答えない」と同じく次に答える問いに戻さない', async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('extra', 1, 'まとめて予測する列はありますか'),
      required: false,
      ask: true,
    }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const findings = [
      {
        level: 'error' as const,
        id: 'issue.owner',
        message: '「誰の課題ですか」に答えてください。',
      },
    ]
    const before = {
      ...MIXED,
      questions: [pain, { ...asked, value: '気温', answered: true }, owner, MIXED.questions[1]!],
      findings,
    }
    const after = { ...before, questions: [pain, asked, owner, MIXED.questions[1]!] }
    renderMixed(before, after)
    await openAnswered('まとめて予測する列はありますか')
    const box = await screen.findByRole('textbox', { name: 'まとめて予測する列はありますか' })
    confirmText(box, '')
    expect(
      await screen.findByText(
        '「まとめて予測する列はありますか」を保存しました。次は「誰の課題ですか」です。',
      ),
    ).toBeInTheDocument()
    const marker = screen.getByText('次に答える問い')
    expect(
      within(marker.parentElement!).getByRole('textbox', { name: '誰の課題ですか' }),
    ).toBeVisible()
    expect(screen.queryByRole('button', { name: '答えない' })).toBeNull()
    // 選んだ問いはバックエンドに記録し, 記録できたら localStorage から外す
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([input, init]) =>
              String(input).endsWith('/declined') && init?.body === JSON.stringify({ id: 'extra' }),
          ),
      ).toBe(true),
    )
    await waitFor(() => expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull())
    localStorage.clear()
  })

  it('答えを消してから同じ問いにまた答えても, その後に消しても次に答える問いに戻さない', async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('extra', 1, 'まとめて予測する列はありますか'),
      required: false,
      ask: true,
    }
    const owner = questionOf('issue.owner', 1, '誰の課題ですか')
    const findings = [
      {
        level: 'error' as const,
        id: 'issue.owner',
        message: '「誰の課題ですか」に答えてください。',
      },
    ]
    const withValue = (value: string | null): Problem => ({
      ...MIXED,
      questions: [pain, { ...asked, value, answered: value !== null }, owner, MIXED.questions[1]!],
      findings,
    })
    // 保存のたびに, 送った答えをそのまま返す (送った答えは順に記録する. 「答えない」の記録は
    // 最後に保存した答えのまま返す)
    const sentValues: (string | null)[] = []
    let last: string | null = '気温'
    vi.stubGlobal(
      'fetch',
      trackDeclined((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/answers')) {
          const sent = JSON.parse(String(init?.body ?? '{}')) as { value?: string | null }
          last = sent.value ? sent.value : null
          sentValues.push(last)
          return Promise.resolve(Response.json(withValue(last)))
        }
        return Promise.resolve(Response.json(withValue(last)))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // 保存した値ごとに欄を作り直すので, 毎回探し直す
    const field = async () => {
      await openAnswered('まとめて予測する列はありますか')
      return screen.findByRole('textbox', { name: 'まとめて予測する列はありますか' })
    }
    const save = async (value: string) => {
      const box = await field()
      confirmText(box, value)
      expect(
        await screen.findByText(
          '「まとめて予測する列はありますか」を保存しました。次は「誰の課題ですか」です。',
        ),
      ).toBeInTheDocument()
    }
    // 消す, また答える, また消すの順に保存しても, 次に答える問いは必須の問いのまま
    for (const [index, value] of ['', '湿度', ''].entries()) {
      await save(value)
      await waitFor(() => expect(sentValues).toHaveLength(index + 1))
      expect(await field()).toHaveValue(value)
      const marker = screen.getByText('次に答える問い')
      expect(
        within(marker.parentElement!).getByRole('textbox', { name: '誰の課題ですか' }),
      ).toBeVisible()
      expect(screen.queryByRole('button', { name: '答えない' })).toBeNull()
    }
    expect(sentValues).toEqual([null, '湿度', null])
    // 選んだ問いはバックエンドに記録し, 記録できたら localStorage から外す
    await waitFor(() =>
      expect(
        vi
          .mocked(fetch)
          .mock.calls.some(
            ([input, init]) =>
              String(input).endsWith('/declined') && init?.body === JSON.stringify({ id: 'extra' }),
          ),
      ).toBe(true),
    )
    await waitFor(() => expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull())
    localStorage.clear()
  })

  it('「答えない」を選んだ問いは, 開き直しても次に答える問いにしない. まだ送っていない記録は送り直し, 古い識別子は送らない', async () => {
    localStorage.clear()
    // positive はまだ送っていない記録. information.unknown は段を変える前の古い識別子
    localStorage.setItem(
      'pathfinder-declined:aaaaaaaaaaaa',
      JSON.stringify(['positive', 'information.unknown']),
    )
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('positive', 1, '陽性クラスはどれですか'),
      required: false,
      ask: true,
    }
    renderMixed({ ...MIXED, questions: [pain, asked, MIXED.questions[1]!], findings: [] })
    expect(await screen.findByRole('button', { name: '先へ進む' })).toBeInTheDocument()
    expect(screen.queryByText('次に答える問い')).toBeNull()
    const sent = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(([input]) => String(input).endsWith('/declined'))
        .map(([, init]) => init?.body)
    await waitFor(() => expect(sent()).toEqual([JSON.stringify({ id: 'positive' })]))
    await waitFor(() => expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull())
    expect(screen.queryByText('次に答える問い')).toBeNull()
    localStorage.clear()
  })

  it('流れで問う任意の問いが残る節は数に入れずに「任意」と出し, 「答えない」を押すとバックエンドにも記録する', async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('information.unknown', 1, '予測の時点では分からない列はどれですか'),
      required: false,
      ask: true,
    }
    const problem: Problem = {
      ...MIXED,
      questions: [pain, asked, MIXED.questions[1]!],
      progress: {
        ...MIXED.progress,
        answered: 2,
        sections: [{ ...MIXED.progress.sections[0]!, answered: 1 }, MIXED.progress.sections[1]!],
      },
      findings: [],
      // 流れで問う任意の問いは数えないので, バックエンドは全ての節を終えたと数える
      through: 2,
      left: 0,
    }
    renderMixed(problem)
    // 必須の問いに全て答えれば, 流れで問う問いが残っても数に入れず, 回答済みでもなく「任意」と出す
    const nav = await screen.findByRole('navigation', { name: '問いの節' })
    expect(within(nav).getByRole('button', { name: /^1\b/ })).toHaveTextContent('任意')
    expect(within(nav).getByRole('button', { name: /^1\b/ })).not.toHaveTextContent('残り')
    expect(within(nav).getByRole('button', { name: /^1\b/ })).not.toHaveTextContent('回答済み')
    expect(screen.getByRole('region', { name: '要点' })).toHaveTextContent('全ての節に答えた')
    // 確認の欄は, 必須の問いには答えたことと, 次の任意の問いを出す
    const checks = screen.getByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent(
      '必須の問いには全て答えました。任意の問いに答えなくても、書き出せます。',
    )
    expect(checks).toHaveTextContent(
      '次は 1 の節の任意の問い「予測の時点では分からない列はどれですか」です。',
    )
    fireEvent.click(screen.getByRole('button', { name: '答えない' }))
    // 「答えない」を選ぶと節は回答済みになり, 選んだことをバックエンドに送る
    await waitFor(() =>
      expect(within(nav).getByRole('button', { name: /^1\b/ })).toHaveTextContent('回答済み'),
    )
    const fetchMock = vi.mocked(fetch)
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([input, init]) =>
            String(input).endsWith('/problems/aaaaaaaaaaaa/declined') &&
            init?.method === 'POST' &&
            init.body === JSON.stringify({ id: 'information.unknown' }),
        ),
      ).toBe(true),
    )
    localStorage.clear()
  })

  it('データの読み直しが要る間は, 確認の欄で書き出せるとは言わない', async () => {
    localStorage.clear()
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('information.unknown', 1, '予測の時点では分からない列はどれですか'),
      required: false,
      ask: true,
    }
    renderMixed({
      ...MIXED,
      questions: [pain, asked, MIXED.questions[1]!],
      findings: [],
      through: 2,
      left: 0,
      exportable: false,
      export_error: 'データを読み直してから書き出してください。',
      reread: [{ part: null, ids: ['data.source'], key: 'month' }],
    })
    const checks = await screen.findByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent('必須の問いには全て答えました。次は 1 の節の任意の問い')
    expect(checks).not.toHaveTextContent('書き出せます')
  })

  it.each([
    ['読み直さない', 'v1', 1],
    ['別の画面で答えが変わっていれば, 読み直す', 'v2', 2],
  ])('「答えない」を記録したとき, データからの候補を%s', async (_, version, times) => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('extra', 1, 'まとめて予測する列はありますか'),
      required: false,
      ask: true,
    }
    const source = { ...dataQuestion('/data/sales.csv'), section: 1 }
    const problem = {
      ...MIXED,
      version: 'v1',
      questions: [pain, source, asked, MIXED.questions[1]!],
      findings: [],
    }
    renderMixed(problem, undefined, undefined, { version })
    const read = () =>
      vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/insight')).length
    const button = await screen.findByRole('button', { name: '答えない' })
    await waitFor(() => expect(read()).toBe(1))
    fireEvent.click(button)
    // 記録できると, 手元の控えから外れる
    await waitFor(() => expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull())
    await waitFor(() => expect(screen.queryByText('次に答える問い')).toBeNull())
    expect(read()).toBe(times)
  })

  it('初めて候補を読む途中で答えを保存したら, 前の答えでの候補を使わずに読み直す', async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    let version = 'v1'
    const problemNow = (): Problem => ({
      ...MIXED,
      version,
      questions: [
        { ...MIXED.questions[0]!, ...(version === 'v2' ? { value: '廃棄が多い' } : {}) },
        { ...dataQuestion('/data/sales.csv'), section: 1 },
        { ...questionOf('extra', 1, '任意の問い'), required: false, ask: true },
        MIXED.questions[1]!,
      ].map((question) => ({ ...question, answered: question.value !== null })),
      findings: [],
    })
    const read: string[] = []
    let first: () => void = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version }))
        if (url.includes('/insight')) {
          read.push(version)
          const reason = `${version} の答えでの候補`
          const response = Response.json({
            overview: null,
            suggestions: [{ id: 'extra', values: ['売上'], reason }],
            findings: [],
          })
          if (read.length > 1) return Promise.resolve(response)
          return new Promise<Response>((resolve) => {
            first = () => resolve(response)
          })
        }
        if (url.endsWith('/answers')) version = 'v2'
        return Promise.resolve(Response.json(problemNow()))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const box = await screen.findByRole('textbox', { name: MIXED.questions[0]!.title })
    await waitFor(() => expect(read).toEqual(['v1']))
    fireEvent.change(box, { target: { value: '廃棄が多い' } })
    fireEvent.click(screen.getAllByRole('button', { name: '確定' })[0]!)
    await waitFor(() => expect(read).toEqual(['v1', 'v2']))
    // 前の答えでの候補が後から届いても, 使わない
    first()
    expect(await screen.findByText(/v2 の答えでの候補/)).toBeInTheDocument()
    expect(screen.queryByText(/v1 の答えでの候補/)).toBeNull()
  })

  it('「答えない」の記録の POST が失敗したら, 問いを元に戻してエラーを出す', async () => {
    localStorage.clear()
    Element.prototype.scrollIntoView = () => undefined
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('information.unknown', 1, '予測の時点では分からない列はどれですか'),
      required: false,
      ask: true,
    }
    const problem: Problem = {
      ...MIXED,
      questions: [pain, asked, MIXED.questions[1]!],
      progress: {
        ...MIXED.progress,
        answered: 2,
        sections: [{ ...MIXED.progress.sections[0]!, answered: 1 }, MIXED.progress.sections[1]!],
      },
      findings: [],
      through: 2,
      left: 0,
    }
    // 記録の応答を返さずに止めておき, 後で失敗させる
    let fail: (response: Response) => void = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/declined'))
          return new Promise<Response>((resolve) => {
            fail = resolve
          })
        return Promise.resolve(Response.json(problem))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const nav = await screen.findByRole('navigation', { name: '問いの節' })
    fireEvent.click(screen.getByRole('button', { name: '答えない' }))
    // 記録の応答を待つ間, 節の一覧は先に進む
    await waitFor(() =>
      expect(within(nav).getByRole('button', { name: /^1\b/ })).toHaveTextContent('回答済み'),
    )
    // 記録に失敗すると, 問いを元に戻し, 問いの下にエラーを出す (もう一度押せる)
    fail(Response.json({ detail: '記録できません。' }, { status: 500 }))
    expect(await screen.findByText(/記録できません/)).toBeInTheDocument()
    expect(within(nav).getByRole('button', { name: /^1\b/ })).not.toHaveTextContent('回答済み')
    expect(within(nav).getByRole('button', { name: /^1\b/ })).toHaveTextContent('任意')
    expect(screen.queryByText(/は答えないことにしました/)).toBeNull()
    expect(screen.getByRole('button', { name: '答えない' })).toBeEnabled()
    expect(localStorage.getItem('pathfinder-declined:aaaaaaaaaaaa')).toBeNull()
  })

  it('バックエンドに記録した「答えない」の問いも, 次に答える問いにしない', async () => {
    localStorage.clear()
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const asked: Question = {
      ...questionOf('positive', 1, '陽性クラスはどれですか'),
      required: false,
      ask: true,
    }
    renderMixed({
      ...MIXED,
      questions: [pain, asked, MIXED.questions[1]!],
      findings: [],
      declined: ['positive'],
    })
    expect(await screen.findByRole('button', { name: '先へ進む' })).toBeInTheDocument()
    expect(screen.queryByText('次に答える問い')).toBeNull()
  })

  it('手元のデータを入れなくても, 必須の問いに全て答えれば次の節へ進める', async () => {
    const pain = { ...MIXED.questions[0]!, value: '廃棄が多い', answered: true }
    const source = { ...dataQuestion(null), section: 1 }
    renderMixed({ ...MIXED, questions: [pain, source, MIXED.questions[1]!], findings: [] })
    expect(await screen.findByRole('button', { name: '先へ進む' })).toBeInTheDocument()
    expect(screen.queryByText('次に答える問い')).toBeNull()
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
  /**
   * 答えがそろってテンプレートを組める問題. 1 の節に「保存」のボタンを持つ問い (要因と施策) を置く
   * (緑のボタンを数えるときに, 問いの保存のボタンも数えるため)
   */
  const READY: Problem = {
    ...PROBLEM,
    exportable: true,
    skeleton_type: 'column',
    questions: [
      ...PROBLEM.questions,
      { ...questionOf('decomposition', 1, '課題の分解'), kind: 'levers', required: false },
    ],
  }

  /** 進捗の状態と書き出しの応答を答える API (呼んだ要求を返す) */
  /** 書き出した学習のプロジェクトが古い理由 (進捗の API の文) */
  const STALE_REASON = '一緒に使う入力データが変わりました。書き出し直すと反映されます。'

  function stubExport(
    state: string | { value: string },
    opts: {
      errors?: Finding[] | { value: Finding[] }
      fail?: boolean | 409
      info?: Info
    } = {},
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
        if (url.endsWith('/info')) return Promise.resolve(Response.json(opts.info ?? INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.includes('/progress'))
          return Promise.resolve(
            holder.value === 'error'
              ? Response.json({ detail: '読めません' }, { status: 500 })
              : Response.json({
                  state: holder.value,
                  summary: holder.value === 'stale' ? STALE_REASON : '',
                  back: null,
                  next: null,
                }),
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

  function renderWith(value: Partial<StageValue>, entry = '/problems/aaaaaaaaaaaa') {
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
          <MemoryRouter initialEntries={[entry]}>
            <Outside />
            <Routes>
              <Route path="/problems/:id" element={<ProblemPage />} />
            </Routes>
          </MemoryRouter>
        </StageContext.Provider>
      </QueryClientProvider>,
    )
    return stage
  }

  /** 緑のボタン (主なボタン) の数 */
  const greenButtons = () => document.querySelectorAll('button.bg-primary-bg').length

  it('ML-Studio の下では, 要点の欄のボタンも緑にしない (緑は次にすることの帯のボタンだけ)', async () => {
    stubExport('none', {
      errors: [{ level: 'error', id: 'issue.pain', message: '書いてください' }],
    })
    renderWith({ onStageChange: vi.fn(), nextStage: 'data' })
    await enabled('書き出して次の段階へ')
    // 問いの保存のボタンは出ているが, 緑でない (任意の問いは ② 調整する欄の中)
    await openFold('調整する')
    expect(screen.getByRole('button', { name: '保存' }).className).not.toContain('bg-primary-bg')
    const summary = screen.getByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent('まだ書き出していない')
    expect(summary).toHaveTextContent('これから答える')
    expect(greenButtons()).toBe(0)
  })

  it('書き出し済みなら要点の枠が「書き出し済み」になり, 次の段階へのボタンは枠のボタンにする', async () => {
    stubExport('done')
    renderWith({ onStageChange: vi.fn(), nextStage: 'data' })
    expect((await enabled('データの分析の段階へ')).className).not.toContain('bg-primary-bg')
    expect(screen.getByRole('region', { name: '要点' })).toHaveTextContent('書き出し済み')
    expect(greenButtons()).toBe(0)
  })

  it('必須の問いを残して書き出した途中 (partial) でも, 書き出さずに次の段階へ移る', async () => {
    const calls = stubExport('partial')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('データの分析の段階へ'))
    expect(onStageChange).toHaveBeenCalledWith('data')
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
  })

  it('名前を変える欄を開いても緑のボタンは出さない', async () => {
    stubExport('none')
    renderWith({ onStageChange: vi.fn(), nextStage: 'data' })
    await enabled('書き出して次の段階へ')
    await openFold('調整する')
    fireEvent.click(screen.getByRole('button', { name: '名前を変える' }))
    expect(screen.getByRole('button', { name: '変える' })).toBeInTheDocument()
    expect(greenButtons()).toBe(0)
  })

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

  it('書き出し先の既定の親を変えていれば, その下に書き出す', async () => {
    const calls = stubExport('none', { info: { ...INFO, projects_dir: '/Volumes/work/projects' } })
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出して次の段階へ'))
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith('data'))
    const post = calls.find((call) => call.url.endsWith('/project'))
    expect(post?.body).toEqual({ path: '/Volumes/work/projects/総菜を作る量' })
  })

  it('書き出し済みで新しければ, 書き出さずに次の段階へ移る', async () => {
    const calls = stubExport('done')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('データの分析の段階へ'))
    expect(onStageChange).toHaveBeenCalledWith('data')
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
  })

  it('答えか入力データが変わった後 (stale) は, 理由を出し, 書き出し直すダイアログを開く', async () => {
    const calls = stubExport('stale')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    const again = await enabled('書き出し直す')
    // 何が変わったかは, 進捗の API の文をそのまま出す
    expect(screen.getByText(STALE_REASON)).toBeInTheDocument()
    fireEvent.click(again)
    expect(screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '場所を選んで書き出す' })).toBeNull()
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
    expect(onStageChange).not.toHaveBeenCalled()
  })

  it('検索の引数 export=0 で開くと, 書き出さずに書き出すダイアログを開いて引数を外す', async () => {
    // ML-Studio の「次にすること」の「書き出して次の段階へ」の行き先
    const calls = stubExport('none')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' }, '/problems/aaaaaaaaaaaa?export=0')
    expect(
      await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' }),
    ).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^$/))
    expect(calls.some((call) => call.url.endsWith('/project'))).toBe(false)
    expect(onStageChange).not.toHaveBeenCalled()
  })

  it.each([
    ['none', '書き出して次の段階へ'],
    ['stale', '書き出し直す'],
    ['done', '場所を選んで書き出す'],
  ])(
    '段が 1 つの問題で export の段が無ければ, 進捗が %s のときは「%s」ボタンを指して通知する',
    async (state, button) => {
      stubExport(state)
      renderWith({ onStageChange: vi.fn(), nextStage: 'data' }, '/problems/aaaaaaaaaaaa?export=1')
      expect(
        await screen.findByText(
          `書き出す段が見つかりませんでした。上の「${button}」ボタンから書き出してください。`,
        ),
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: button })).toBeInTheDocument()
      expect(screen.queryByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeNull()
    },
  )

  it('ML-Studio の外では「学習のプロジェクトを書き出す」ボタンを指して通知する', async () => {
    stubExport('none')
    renderWith({}, '/problems/aaaaaaaaaaaa?export=1')
    expect(
      await screen.findByText(
        '書き出す段が見つかりませんでした。上の「学習のプロジェクトを書き出す」ボタンから書き出してください。',
      ),
    ).toBeInTheDocument()
  })

  it('export の段が無かった通知は, 主なボタンで書き出せたら消す', async () => {
    stubExport('none')
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' }, '/problems/aaaaaaaaaaaa?export=1')
    expect(await screen.findByText(/^書き出す段が見つかりませんでした。/)).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('button', { name: '書き出して次の段階へ' }))
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith('data'))
    await waitFor(() =>
      expect(screen.queryByText(/^書き出す段が見つかりませんでした。/)).toBeNull(),
    )
  })

  it('export の段が無かった通知は, ダイアログで書き出せたら消す', async () => {
    stubExport('done')
    renderWith({ onStageChange: vi.fn(), nextStage: 'data' }, '/problems/aaaaaaaaaaaa?export=1')
    expect(await screen.findByText(/^書き出す段が見つかりませんでした。/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '場所を選んで書き出す' }))
    const dialog = await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    fireEvent.click(within(dialog).getByRole('button', { name: '書き出して次の段階へ' }))
    await waitFor(() =>
      expect(screen.queryByText(/^書き出す段が見つかりませんでした。/)).toBeNull(),
    )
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

  it('stale からダイアログで同じ場所に書き出し直すと, 次の段階へ移り, 進捗を読み直して次の段階へのボタンになる', async () => {
    const state = { value: 'stale' }
    stubExport(state)
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    fireEvent.click(await enabled('書き出し直す'))
    // 同じ場所に書き出すので問題の目印 (version) は変わらない
    state.value = 'done'
    const dialog = screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    fireEvent.click(within(dialog).getByRole('button', { name: '書き出して次の段階へ' }))
    await screen.findByRole('button', { name: '書き出し済み' })
    expect(onStageChange).toHaveBeenCalledWith('data')
    fireEvent.click(screen.getAllByRole('button', { name: '閉じる' })[0]!)
    expect(await enabled('データの分析の段階へ')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '書き出し直す' })).toBeNull()
  })

  it('none でダイアログから書き出すとそのまま移り, その後の主なボタンは書き出さずに移る', async () => {
    const state = { value: 'none' }
    const calls = stubExport(state)
    const onStageChange = vi.fn()
    renderWith({ onStageChange, nextStage: 'data' })
    await enabled('書き出して次の段階へ')
    fireEvent.click(screen.getByRole('button', { name: '場所を選んで書き出す' }))
    state.value = 'done'
    const dialog = screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    fireEvent.click(within(dialog).getByRole('button', { name: '書き出して次の段階へ' }))
    await screen.findByRole('button', { name: '書き出し済み' })
    expect(onStageChange).toHaveBeenCalledTimes(1)
    expect(onStageChange).toHaveBeenCalledWith('data')
    fireEvent.click(screen.getAllByRole('button', { name: '閉じる' })[0]!)
    fireEvent.click(await enabled('データの分析の段階へ'))
    expect(onStageChange).toHaveBeenCalledTimes(2)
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
    // 読み直した一覧で, ボタンの下の文が残りの数に替わる (一覧はまだ答えていない問いだけ)
    expect(
      await screen.findByText(/まだ答えていない問いが 1 問あります。書き出すときに/),
    ).toBeInTheDocument()
    fireEvent.click(await enabled('書き出して次の段階へ'))
    expect(screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeInTheDocument()
    // 押して出たエラー (alert) は消え, 一覧はダイアログの見出しにだけ出る
    expect(screen.queryByRole('alert')).toBeNull()
    expect(calls.filter((call) => call.url.endsWith('/project'))).toHaveLength(1)
  })

  it('分解で機械学習で手伝う行が 2 つ以上なら, 成果物の問いの下で, 段に分けるか別の問題で書くよう案内する', async () => {
    const levers = (ml: boolean[]): Question => ({
      ...questionOf('decomposition', 3, '課題を生んでいる要因と、施策は何ですか'),
      kind: 'levers',
      value: ml.map((flag, index) => ({ cause: `要因 ${index}`, lever: `手 ${index}`, ml: flag })),
      answered: true,
    })
    const keeps: Question = {
      ...questionOf('ml.parts.0.keeps', 5, '何が手元に残れば、次に進めますか'),
      kind: 'choices',
    }
    const answer = { flags: [true, false, true], applies: true }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/insight'))
          return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
        // 手元のデータは入れた後 (成果物を次に答える問いにする)
        const problem = problemOf('aaaaaaaaaaaa', '/data/sales.csv')
        return Promise.resolve(
          Response.json({
            ...problem,
            uses_ml: true,
            questions: [
              ...problem.questions,
              { ...levers(answer.flags), applies: answer.applies },
              keeps,
            ],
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
    expect(note).toHaveTextContent('3 の節で「機械学習で手伝う」に印を付けた行が 2 つあります。')
    expect(note).toHaveTextContent('前の行の出力を次の行で使うなら、「段を足す」で段に分ける。')
    expect(note).toHaveTextContent('手 0')
    expect(note).toHaveTextContent('手 2')
    expect(note).not.toHaveTextContent('手 1')

    // 1 つだけなら出さない
    answer.flags = [true, false]
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull())

    // 分解を聞かない課題に変えたら, 前の答えが残っていても出さない
    answer.flags = [true, true]
    await act(() => client.invalidateQueries())
    expect(await screen.findByRole('note')).toBeInTheDocument()
    answer.applies = false
    await act(() => client.invalidateQueries())
    await waitFor(() => expect(screen.queryByRole('note')).toBeNull())
  })
})

describe('段を足す入口と目的変数の他の列', () => {
  const role: Question = {
    ...questionOf('ml.parts.0.role', 5, '機械学習はどの役割を担いますか'),
    kind: 'choice',
    value: 'predict',
    answered: true,
  }
  const target: Question = {
    ...questionOf('ml.parts.0.target.column', 5, '目的変数はどれですか'),
    kind: 'column',
  }
  const extra: Question = {
    ...questionOf('ml.parts.0.target.extra', 5, '目的変数の他にも、まとめて予測する列はありますか'),
    kind: 'columns',
    required: false,
  }
  /** 5 の節を開く (view で問題の設定を上書きする) */
  function renderRole(view: (problem: Problem) => Partial<Problem> = () => ({})) {
    Element.prototype.scrollIntoView = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/insight'))
          return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
        const problem: Problem = {
          ...problemOf('aaaaaaaaaaaa', '/data/sales.csv'),
          uses_ml: true,
        }
        problem.questions = [...problem.questions, role, target, extra]
        return Promise.resolve(Response.json({ ...problem, ...view(problem) }))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=5']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const ROLE_NOTE = '先に作るものと、それを使って作るものがあるなら、段を足して分けます。'

  it('役割の問いの下に段を足す入口を出し, 押すと足す段の名前の欄へ移ってフォーカスする', async () => {
    renderRole()
    expect(await screen.findByText(ROLE_NOTE)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '段を足す欄へ' }))
    expect(screen.getByLabelText('足す段の名前')).toHaveFocus()
  })

  /** 段の一覧の 1 つ */
  const part = (index: number, name: string) => ({
    index,
    name,
    final: index === 1,
    handoff: null,
    handoff_error: null,
    exportable: false,
    export_error: null,
    skeleton_type: null,
    data_table: false,
    open_errors: [],
    project: null,
    requires: [],
  })
  /** 段が 2 つの問題 (どちらも役割に答えた) */
  const chained = (problem: Problem): Partial<Problem> => ({
    parts: [part(0, '天気'), part(1, '傘')],
    questions: [
      ...problem.questions.filter((q) => !q.id.startsWith('ml.')),
      { ...role, part: 0 },
      { ...role, id: 'ml.parts.1.role', part: 1 },
    ],
  })

  it('段が複数ある問題では, どの段の役割の問いの下にも入口を出す', async () => {
    renderRole(chained)
    await screen.findByRole('heading', { name: '「傘」の段' })
    expect(screen.getAllByRole('button', { name: '段を足す欄へ' })).toHaveLength(2)
    expect(screen.getAllByText(ROLE_NOTE)).toHaveLength(2)
  })

  it('目的変数の問いの下に, 他の列もまとめて予測する問いへ移るボタンを出す', async () => {
    renderRole()
    expect(
      await screen.findByText(
        '目的変数は 1 つ選びます。他の列もまとめて予測するときは、この後の「目的変数の他にも、まとめて予測する列はありますか」で足せます。',
      ),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'その問いへ' }))
    await waitFor(() => expect(document.getElementById('q-ml.parts.0.target.extra')).toHaveFocus())
  })

  it('まとめて予測する列の問いが出ない種類では, ボタンを出さず文だけを出す', async () => {
    renderRole((problem) => ({
      questions: problem.questions.map((q) => (q.id === extra.id ? { ...q, applies: false } : q)),
    }))
    expect(
      await screen.findByText(
        '目的変数は 1 つ選びます。他の列もまとめて予測できるのは、問題の種類が回帰か時系列の予測のときです。',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'その問いへ' })).toBeNull()
  })
})

describe('段に分けた問題', () => {
  /** 2 つの段を持つ問題 (2 段目は 1 段目の降水量を入力につなぐ) */
  const partView = (index: number, name: string) => ({
    index,
    name,
    final: index === 1,
    handoff: null,
    handoff_error: null,
    exportable: index === 0,
    export_error: index === 0 ? null : '答えが足りません',
    skeleton_type: null,
    data_table: false,
    open_errors: [],
    project: null,
    requires: [],
  })
  const CHAINED: Problem = {
    ...PROBLEM,
    uses_ml: true,
    questions: [
      { ...questionOf('ml.parts.0.role', 5, '機械学習はどの役割を担いますか'), value: 'predict' },
      { ...questionOf('ml.parts.0.id', 5, 'この段の名前は何ですか'), part: 0, value: '天気' },
      {
        ...questionOf('ml.parts.0.information.columns', 5, '使えるデータの列はどれですか'),
        part: 0,
        kind: 'list',
        value: ['降水量'],
      },
      {
        ...questionOf('ml.parts.1.data.source', 5, '手元のデータはどこにありますか'),
        part: 1,
        kind: 'source',
      },
      {
        ...questionOf('ml.parts.1.information.columns', 5, '使えるデータの列はどれですか'),
        part: 1,
        kind: 'list',
        value: ['雨', '傘'],
      },
      {
        ...questionOf('ml.parts.1.from', 5, '前の段の出力のどれを、この段の入力に使いますか'),
        part: 1,
        kind: 'links',
        choices: [{ value: '', label: '', part: '天気', output: '降水量' }],
      },
    ],
    progress: {
      ...PROBLEM.progress,
      sections: [
        ...PROBLEM.progress.sections,
        { number: 5, title: '作るもの', answered: 0, required: 0 },
      ],
    },
    parts: [partView(0, '天気'), partView(1, '傘')],
  }

  it('段ごとに問いを分け, つなぎとデータを段の番号で送る', async () => {
    const sent: { url: string; method: string; body: unknown }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        const method = init?.method ?? 'GET'
        if (method !== 'GET')
          sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null })
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        // 段を足す操作の応答は, 段を 1 つ増やして返す (段の並びが変わったことに画面が気付けるように)
        if (url.endsWith('/parts') && method === 'POST')
          return Promise.resolve(
            Response.json({ ...CHAINED, parts: [...CHAINED.parts, partView(2, '服')] }),
          )
        return Promise.resolve(Response.json(CHAINED))
      }),
    )
    const stage: StageValue = {
      project: null,
      onProjectChange: () => undefined,
      onProjectsChange: vi.fn(),
      embedded: false,
      onProgressChange: vi.fn(),
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StageContext.Provider value={stage}>
          <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=5']}>
            <Routes>
              <Route path="/problems/:id" element={<ProblemPage />} />
            </Routes>
          </MemoryRouter>
        </StageContext.Provider>
      </QueryClientProvider>,
    )

    // 段の一覧と段の見出し. 書き出しは段ごと
    const list = await screen.findByRole('list', { name: '段の並び' })
    // 段の題は「<段の順> 段目「<段の名前>」」
    expect(list).toHaveTextContent('1 段目「天気」')
    expect(list).toHaveTextContent('2 段目「傘」')
    expect(list).toHaveTextContent('（最終の答え）')
    expect(screen.getByRole('heading', { name: '「傘」の段' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeNull()

    // つなぎは 2 段目の使える列から選んで保存する
    fireEvent.change(screen.getByLabelText('「天気」の段の 降水量 を入れる列'), {
      target: { value: '雨' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(sent).toContainEqual({
        url: '/api/problems/aaaaaaaaaaaa/answers',
        method: 'PUT',
        body: { id: 'ml.parts.1.from', value: [{ part: '天気', output: '降水量', column: '雨' }] },
      }),
    )

    // 段を足す
    fireEvent.change(screen.getByLabelText('足す段の名前'), { target: { value: '服' } })
    fireEvent.click(screen.getByRole('button', { name: '段を足す' }))
    await waitFor(() =>
      expect(sent).toContainEqual({
        url: '/api/problems/aaaaaaaaaaaa/parts',
        method: 'POST',
        body: { name: '服' },
      }),
    )
    // 段の増減は問題の一覧を変えるので, 答えの保存と違い一覧が変わったことも通知する
    await waitFor(() => expect(stage.onProjectsChange).toHaveBeenCalledTimes(1))
    expect(stage.onProgressChange).toHaveBeenCalled()
  })

  /** 段に分けた問題を開始の URL (entry) で開く (API は全て CHAINED を返す) */
  function renderChained(entry: string) {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        return Promise.resolve(Response.json(CHAINED))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[entry]}>
          <Outside />
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  /** renderChained で開き, スクロールした要素を返す */
  function renderChainedScrolled(entry: string) {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    renderChained(entry)
    return { scrolled }
  }
  /** 受け渡しの欄で選ばれている段のボタン */
  const shownHandoff = async () => {
    await openFold('詳しく見る')
    return within(await screen.findByRole('group', { name: '受け渡しを見る段' })).getByRole(
      'button',
      {
        pressed: true,
      },
    )
  }

  it('機械学習を使わない段に分けた問題は, 段ごとに書き出す文も書き出すボタンも要点の欄に出さない', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        return Promise.resolve(Response.json({ ...CHAINED, uses_ml: false, finished: true }))
      }),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=1']}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(within(summary).getByText('機械学習を使わない')).toBeInTheDocument()
    expect(within(summary).queryByText(/段ごとに書き出します/)).toBeNull()
    expect(within(summary).queryByRole('button', { name: /書き出/ })).toBeNull()
    expect(summary).toHaveTextContent('機械学習を使わないと決めて終えました。')
  })

  it('段の名前を変える答えを保存したときだけ, 問題の一覧が変わったことを通知する', async () => {
    // ML-Studio は一覧の段の名前で段の欄と次にすることの帯を出すので, 名前が変わったら通知する
    Element.prototype.scrollIntoView = () => undefined
    let current: Problem = {
      ...CHAINED,
      questions: CHAINED.questions.map((q) => ({ ...q, answered: q.value !== null })),
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/answers') && init?.method === 'PUT') {
          const { id: asked, value } = JSON.parse(String(init.body)) as {
            id: string
            value: unknown
          }
          current = {
            ...current,
            questions: current.questions.map((q) => (q.id === asked ? { ...q, value } : q)),
            parts:
              asked === 'ml.parts.0.id'
                ? [partView(0, String(value)), ...current.parts.slice(1)]
                : current.parts,
          }
        }
        return Promise.resolve(Response.json(current))
      }),
    )
    const stage: StageValue = {
      project: null,
      onProjectChange: () => undefined,
      onProjectsChange: vi.fn(),
      embedded: false,
      onProgressChange: vi.fn(),
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StageContext.Provider value={stage}>
          <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=5']}>
            <Routes>
              <Route path="/problems/:id" element={<ProblemPage />} />
            </Routes>
          </MemoryRouter>
        </StageContext.Provider>
      </QueryClientProvider>,
    )
    await openAnswered('この段の名前は何ですか')
    confirmText(screen.getByRole('textbox', { name: 'この段の名前は何ですか' }), '気象')
    await waitFor(() => expect(stage.onProgressChange).toHaveBeenCalledTimes(1))
    expect(stage.onProjectsChange).toHaveBeenCalledTimes(1)
    // 段の名前の変わらない答えでは通知しない (一覧を読み直す数を増やさないため)
    await openAnswered('機械学習はどの役割を担いますか')
    confirmText(screen.getByRole('textbox', { name: '機械学習はどの役割を担いますか' }), 'rank')
    await waitFor(() => expect(stage.onProgressChange).toHaveBeenCalledTimes(2))
    expect(stage.onProjectsChange).toHaveBeenCalledTimes(1)
  })

  it('受け渡しの欄は検索の引数 handoff の段を開き, 段を選ぶと handoff だけを替える', async () => {
    renderChained('/problems/aaaaaaaaaaaa?section=5&part=%E5%82%98&handoff=0')
    expect(await shownHandoff()).toHaveTextContent('天気')
    // ML-Studio が段の名前に使う part は残す
    fireEvent.click(
      within(screen.getByRole('group', { name: '受け渡しを見る段' })).getByRole('button', {
        name: /傘/,
      }),
    )
    await waitFor(() =>
      expect(screen.getByTestId('search')).toHaveTextContent('?section=5&part=%E5%82%98&handoff=1'),
    )
    expect(await shownHandoff()).toHaveTextContent('傘')
  })

  it('検索の引数 export の段の書き出すダイアログを開き, export だけを外す', async () => {
    // ML-Studio の「次にすること」の「書き出して次の段階へ」の行き先
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    renderChained('/problems/aaaaaaaaaaaa?section=5&handoff=1&export=1')
    expect(
      await screen.findByRole('dialog', { name: '学習のプロジェクトを書き出す' }),
    ).toBeInTheDocument()
    // 既定の書き出す場所は, 問題の名前と段の名前から作る
    const path = screen.getByLabelText('書き出すフォルダ (無ければ作る)')
    expect(path).toHaveValue('~/ml-projects/総菜を作る量 傘')
    // handoff があっても, ダイアログの初めのフォーカスを問いの入力に取られない
    await waitFor(() => expect(document.activeElement).toBe(path))
    await waitFor(() =>
      expect(screen.getByTestId('search')).toHaveTextContent('?section=5&handoff=1'),
    )
  })

  it('検索の引数 export の段が範囲の外なら, 何も開かずに export だけを外して通知する', async () => {
    HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
      this.setAttribute('open', '')
    }
    renderChained('/problems/aaaaaaaaaaaa?section=5&handoff=1&export=9')
    await waitFor(() =>
      expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=5&handoff=1$/),
    )
    expect(screen.queryByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeNull()
    expect(
      screen.getByText(
        '書き出す段が見つかりませんでした。5 の節の「段」の欄で、書き出す段を選んでください。',
      ),
    ).toBeInTheDocument()
  })

  it('検索の引数 part は段の番号として読まない', async () => {
    // 段の名前が数字でも, 番号の 0 として 1 つ目の段を開かない
    renderChained('/problems/aaaaaaaaaaaa?section=5&part=0')
    expect(await shownHandoff()).toHaveTextContent('傘')
  })

  it('開いたときは調整する欄と詳しく見る欄をたたみ, 次にすることの書き出すボタンは上に出す', async () => {
    renderChained('/problems/aaaaaaaaaaaa?section=5&handoff=1')
    const adjust = await screen.findByRole('button', { name: /^調整する/ })
    const details = screen.getByRole('button', { name: /^詳しく見る/ })
    expect(adjust).toHaveAttribute('aria-expanded', 'false')
    expect(details).toHaveAttribute('aria-expanded', 'false')
    // たたんだ中身は描かない
    expect(screen.queryByRole('group', { name: '受け渡しを見る段' })).toBeNull()
    expect(screen.queryByRole('button', { name: '名前を変える' })).toBeNull()
    // 確認の欄はたたまない
    expect(screen.getByRole('region', { name: '確認' })).toBeVisible()
  })

  it('段だけを指す行き先 (handoff だけ) で開いたときは, 詳しく見る欄を開いて受け渡しの欄を出す', async () => {
    renderChained('/problems/aaaaaaaaaaaa?handoff=0')
    expect(await screen.findByRole('button', { name: /^詳しく見る/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(
      within(await screen.findByRole('group', { name: '受け渡しを見る段' })).getByRole('button', {
        pressed: true,
      }),
    ).toHaveTextContent('天気')
    expect(screen.getByRole('button', { name: /^調整する/ })).toHaveAttribute(
      'aria-expanded',
      'false',
    )
  })

  it('段だけを指す行き先で開いた後に節を選んでも, 詳しく見る欄は開いたまま', async () => {
    renderChained('/problems/aaaaaaaaaaaa?handoff=0')
    const details = await screen.findByRole('button', { name: /^詳しく見る/ })
    expect(details).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(screen.getByRole('button', { name: '次の節' }))
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent('section='))
    expect(screen.getByRole('button', { name: /^詳しく見る/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  /** 1 段目と 2 段目に答えていない問いがあり, 1 段目の手元のデータも入っていない問題 */
  const UNANSWERED: Problem = {
    ...CHAINED,
    questions: [
      {
        ...questionOf('ml.parts.0.data.source', 5, '「天気」の手元のデータ'),
        part: 0,
        kind: 'source',
        required: false,
      },
      { ...questionOf('ml.parts.0.role', 5, '「天気」の役割'), part: 0 },
      { ...questionOf('ml.parts.1.id', 5, '「傘」の名前'), part: 1, value: '傘', answered: true },
      { ...questionOf('ml.parts.1.role', 5, '「傘」の役割'), part: 1 },
    ],
    findings: [
      { level: 'error', id: 'ml.parts.0.role', message: '「天気」の役割に答えてください。' },
      { level: 'error', id: 'ml.parts.1.role', message: '「傘」の役割に答えてください。' },
    ],
  }
  /** 開始の URL (entry) で問題 (既定は UNANSWERED) を開き, スクロールした要素を返す */
  function renderUnanswered(entry: string, problem: Problem = UNANSWERED) {
    const scrolled: Element[] = []
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this)
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.includes('/insight'))
          return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
        return Promise.resolve(Response.json(problem))
      }),
    )
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[entry]}>
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return { scrolled, container: view.container }
  }

  it('検索の引数 handoff の段で次に答える問いを選び, その問いへスクロールする', async () => {
    // ML-Studio の「次にすること」が「傘」の段を指すときは, 1 段目のデータの欄でなく 2 段目の問い
    const { scrolled, container } = renderUnanswered('/problems/aaaaaaaaaaaa?section=5&handoff=1')
    await screen.findByText('「傘」の役割')
    const next = container.querySelector('[data-next-question]')
    expect(next).toHaveTextContent('「傘」の役割')
    expect(container.querySelectorAll('[data-next-question]')).toHaveLength(1)
    await waitFor(() => expect(scrolled).toContain(next))
    // ユーザーがそのまま答えられるように, 問いの入力にフォーカスを移す
    const field = next?.querySelector('[id^="q-"]')
    expect(field).not.toBeNull()
    expect(document.activeElement).toBe(field)
    // スクリーンリーダーでも次に答える問いだと分かるように, 印を入力の説明につなぐ
    const mark = screen.getByText('次に答える問い')
    expect(field?.getAttribute('aria-describedby')?.split(' ')).toContain(mark.id)
  })

  it('検索の引数 handoff の段の問いが節に残っていなければ, 他の段の問いを次に答える問いにする', async () => {
    // 「傘」の段の問いに答え終えても, 「天気」の段の必須の問いが残る間は, 次に答える問いを消さない
    // (何に答えればよいか分からなくならないように)
    const { container } = renderUnanswered('/problems/aaaaaaaaaaaa?section=5&handoff=1', {
      ...UNANSWERED,
      questions: UNANSWERED.questions.map((q) =>
        q.id === 'ml.parts.1.role' || q.id === 'ml.parts.0.data.source'
          ? { ...q, value: 'x', answered: true }
          : q,
      ),
      findings: UNANSWERED.findings.filter((f) => f.id !== 'ml.parts.1.role'),
    })
    await screen.findByText('「天気」の役割')
    const next = container.querySelectorAll('[data-next-question]')
    expect(next).toHaveLength(1)
    expect(next[0]).toHaveTextContent('「天気」の役割')
  })

  it('検索の引数 handoff があっても, 次に答える問いが無ければスクロールもフォーカスの移動もしない', async () => {
    const { scrolled } = renderChainedScrolled('/problems/aaaaaaaaaaaa?section=5&handoff=0')
    await screen.findByText('「天気」の段')
    expect(document.querySelector('[data-next-question]')).toBeNull()
    expect(scrolled).toEqual([])
    expect(document.activeElement).toBe(document.body)
  })

  it('検索の引数 handoff が無ければ, 全ての段から次に答える問いを選び, スクロールしない', async () => {
    const { scrolled, container } = renderUnanswered('/problems/aaaaaaaaaaaa?section=5')
    await screen.findByText('「天気」の手元のデータ')
    expect(container.querySelector('[data-next-question]')).toHaveTextContent(
      '「天気」の手元のデータ',
    )
    expect(scrolled).toEqual([])
    expect(document.activeElement).toBe(document.body)
  })

  /**
   * 列の印の問い (5 の節) を持つ問題の API. 答えの保存は release を呼ぶまで応答せず,
   * release(false) で失敗する. 保存した答えは問題ごとに持つ
   */
  function stubMarks() {
    const saved: Record<string, unknown> = {}
    const sent: { problem: string; value: unknown[] }[] = []
    const releases: { problem: string; release: (ok?: boolean) => void }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
        if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
        if (url.endsWith('/insight'))
          return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
        const view = (id: string) => ({
          ...problemOf(id),
          uses_ml: true,
          questions: [
            ...problemOf(id).questions,
            {
              ...questionOf('information.columns', 4, '使えるデータの列はどれですか'),
              kind: 'list',
              value: ['humidity', 'pressure'],
            },
            {
              ...questionOf('ml.target.extra', 5, 'まとめて予測する列はありますか'),
              kind: 'columns',
              required: false,
              ask: true,
              value: saved[id] ?? null,
            },
          ],
        })
        const id = /problems\/(\w+)/.exec(url)?.[1] ?? 'aaaaaaaaaaaa'
        if (init?.method === 'PUT') {
          const value = (JSON.parse(String(init.body)) as { value: unknown[] }).value
          sent.push({ problem: id, value })
          return new Promise<Response>((resolve) =>
            releases.push({
              problem: id,
              release: (ok = true) => {
                if (!ok)
                  return resolve(Response.json({ detail: '保存できません' }, { status: 500 }))
                saved[id] = value
                resolve(Response.json(view(id)))
              },
            }),
          )
        }
        return Promise.resolve(Response.json(view(id)))
      }),
    )
    return { sent, releases }
  }

  /** 列名の欄 (1 つ目の欄は名前が題になるので, 列名の文から取る) */
  const mark = (name: string) =>
    screen
      .getAllByText(name)
      .find((el) => el.tagName === 'LABEL')!
      .querySelector('input')!
  const marked = async (name: string) => {
    await waitFor(() =>
      expect(screen.getAllByText(name).some((el) => el.tagName === 'LABEL')).toBe(true),
    )
    return mark(name)
  }
  let client = new QueryClient()
  const renderMarks = () => {
    client = new QueryClient()
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/problems/aaaaaaaaaaaa?section=5']}>
          <Outside />
          <Routes>
            <Route path="/problems/:id" element={<ProblemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('列の印を続けて付けても, 保存の応答を待つ間に先の印が消えず, 全て保存される', async () => {
    const { sent, releases } = stubMarks()
    renderMarks()
    fireEvent.click(await marked('humidity'))
    fireEvent.click(mark('pressure'))
    // 1 つ目の保存が終わらない間も, 両方の印が残る
    expect(mark('humidity')).toBeChecked()
    expect(mark('pressure')).toBeChecked()
    // 1 つ目の保存が返す答えに 2 つ目の印は無いが, 画面の印は消えない
    await waitFor(() => expect(releases).toHaveLength(1))
    act(() => releases[0]?.release())
    await waitFor(() => expect(releases).toHaveLength(2))
    expect(mark('humidity')).toBeChecked()
    expect(mark('pressure')).toBeChecked()
    act(() => releases[1]?.release())
    await waitFor(() => expect(screen.queryByText('保存しています…')).toBeNull())
    expect(sent.map((s) => s.value)).toEqual([['humidity'], ['humidity', 'pressure']])
    expect(mark('humidity')).toBeChecked()
    expect(mark('pressure')).toBeChecked()
  })

  it('保存に失敗すると, 印は保存済みの答えに戻る', async () => {
    const { releases } = stubMarks()
    renderMarks()
    fireEvent.click(await marked('humidity'))
    expect(mark('humidity')).toBeChecked()
    await waitFor(() => expect(releases).toHaveLength(1))
    act(() => releases[0]?.release(false))
    await waitFor(() => expect(mark('humidity')).not.toBeChecked())
  })

  it('保存の途中で別の問題へ移っても, 答えと保存待ちは問題ごとに分かれる', async () => {
    const { sent, releases } = stubMarks()
    renderMarks()
    fireEvent.click(await marked('humidity'))
    await waitFor(() => expect(releases).toHaveLength(1))
    // 応答を待つまま別の問題へ移る. 同じ問いに移る前の印は出ない
    fireEvent.click(screen.getByRole('button', { name: '別の問題の 5 の節へ' }))
    await waitFor(() => expect(screen.getByText('解約の引き止め')).toBeInTheDocument())
    expect(mark('humidity')).not.toBeChecked()
    // 移った先の保存は, 移る前の保存を待たずに送られる
    fireEvent.click(mark('pressure'))
    await waitFor(() => expect(releases).toHaveLength(2))
    expect(sent.map((s) => s.problem)).toEqual(['aaaaaaaaaaaa', 'bbbbbbbbbbbb'])
    act(() => releases[0]?.release())
    expect(mark('humidity')).not.toBeChecked()
    expect(mark('pressure')).toBeChecked()
    // 移る前の保存の応答が返った後に戻ると, 保存した答えが出る
    act(() => releases[1]?.release())
    fireEvent.click(screen.getByRole('button', { name: '前の問題へ' }))
    // 戻る前に, 移る前の問題のキャッシュにも保存した答えが入っている
    const cached = () =>
      client
        .getQueryData<Problem>(['problem', 'aaaaaaaaaaaa'])
        ?.questions.find((q) => q.id === 'ml.target.extra')?.value
    await waitFor(() => expect(cached()).toEqual(['humidity']))
    expect(mark('humidity')).toBeChecked()
  })
})
