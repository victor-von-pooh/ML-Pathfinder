import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Info, Problem, Question } from '../../api/types'
import { ProblemPage } from './ProblemPage'

// 問題の画面の 3 つの欄 (ML-Studio の DESIGN の R32) の振り分けと, たたんだまま使ったときの動き.
// 既存のテストは欄を開いて中身を確かめるので, ここでは ② と ③ を開かずに ① だけで使えることと,
// どの部品がどの欄に入るかを確かめる

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

beforeAll(() => {
  Element.prototype.scrollIntoView = () => undefined
})

function questionOf(id: string, section: number, title: string, extra: Partial<Question> = {}) {
  const question: Question = {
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
    ...extra,
  }
  return question
}

const SECTIONS = [
  { number: 1, title: '課題' },
  { number: 2, title: '解けたと言える指標' },
  { number: 5, title: '機械学習の役割' },
  { number: 7, title: '意思決定' },
]

const INFO: Info = {
  format_version: 2,
  sections: SECTIONS,
  home: '/Users/alice',
  projects_dir: '/Users/alice/ml-projects',
  splits: [],
  sensitivity_fields: { quantity: ['cost_short', 'cost_over'] },
}

const NOW = '今の値はいくつですか (分かれば)'

/** 必須の問い, 流れで問わない任意の問い, 入れた CSV, 意思決定を持つ問題 */
function problemOf(extra: Partial<Problem> = {}, now: Partial<Question> = {}): Problem {
  return {
    id: 'aaaaaaaaaaaa',
    name: '総菜を作る量',
    created_at: null,
    updated_at: null,
    uses_ml: true,
    questions: [
      questionOf('issue.pain', 1, '何に困っていますか', { value: '廃棄が多い', answered: true }),
      questionOf('issue.kpi.current', 2, NOW, { required: false, ask: false, ...now }),
      questionOf('data.source', 5, '手元のデータはどこにありますか', {
        kind: 'source',
        required: false,
        value: '/data/sales.csv',
        answered: true,
      }),
      questionOf('action.decision', 7, '何を決めますか', {
        kind: 'decision',
        value: { type: 'quantity', cost_short: 300, cost_over: 100 },
        answered: true,
      }),
    ],
    progress: {
      answered: 3,
      required: 3,
      sections: SECTIONS.map((s) => ({ ...s, answered: 1, required: 1 })),
    },
    findings: [
      { level: 'error', id: 'issue.pain', message: '困りごとの形が違います。' },
      { level: 'warning', id: 'issue.kpi.current', message: '今の値を見直してください。' },
    ],
    summary: [],
    handoff: null,
    handoff_error: null,
    requires: [],
    ready: false,
    exportable: true,
    export_error: null,
    skeleton_type: null,
    data_table: true,
    open_errors: [],
    finished: false,
    file_version: 2,
    version: 'v1',
    through: 7,
    left: 0,
    parts: [],
    ...extra,
  }
}

/** 画面の外から問題を替えるボタン (ML-Studio の問題の欄の代わり) と, 今のパス */
function Outside() {
  const navigate = useNavigate()
  const location = useLocation()
  return (
    <>
      <button type="button" onClick={() => void navigate('/problems/bbbbbbbbbbbb?section=2')}>
        別の問題へ
      </button>
      <button type="button" onClick={() => void navigate('/problems/aaaaaaaaaaaa?section=2')}>
        元の問題へ
      </button>
      <p data-testid="path">{location.pathname}</p>
    </>
  )
}

function renderPage(problem: Problem, entry = '/problems/aaaaaaaaaaaa?section=1') {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
      if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
      if (url.endsWith('/insight'))
        return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
      const id = /problems\/(\w+)/.exec(url)?.[1] ?? problem.id
      return Promise.resolve(Response.json({ ...problem, id }))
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

const foldButton = (title: '調整する' | '詳しく見る') =>
  screen.findByRole('button', { name: new RegExp(`^${title}`) })

describe('問題の画面の 3 つの欄', () => {
  it('① には決めることだけを並べ, 任意の問い, 読み方, 注意, 値を決める手伝いは開くまで描かない', async () => {
    renderPage(problemOf(), '/problems/aaaaaaaaaaaa?section=2')
    const adjust = await foldButton('調整する')
    const details = await foldButton('詳しく見る')
    expect(adjust).toHaveAttribute('aria-expanded', 'false')
    expect(details).toHaveAttribute('aria-expanded', 'false')
    // 任意の問いは ① の節に出さず, 数と ② を開くボタンだけを出す
    expect(screen.queryByRole('textbox', { name: NOW })).toBeNull()
    expect(
      screen.getByText(
        'この節には、答えなくても書き出せる任意の問いが 1 問あります。下の「調整する」の欄で答えられます。',
      ),
    ).toBeInTheDocument()
    // 確認の欄はエラーと見直すところ. 参考は数だけを出し, ③ に並べる
    const checks = screen.getByRole('region', { name: '確認' })
    expect(checks).toHaveTextContent('困りごとの形が違います。')
    expect(within(checks).getByRole('list', { name: '見直すところ' })).toHaveTextContent(
      '今の値を見直してください。',
    )
    expect(checks).not.toHaveTextContent('ほかに、参考の項目')
    expect(screen.queryByRole('region', { name: '注意と参考' })).toBeNull()
    expect(screen.queryByRole('button', { name: '読み方を変える' })).toBeNull()
    expect(screen.queryByRole('button', { name: '値を決める手伝い' })).toBeNull()
    // たたんだ行の要約は, 何も変えていなければ「既定のまま」
    expect(adjust).toHaveTextContent('既定のまま')
  })

  it('答えで他の問いを出すか決める任意の問い (gate) は ① に残す', async () => {
    const guard = questionOf('issue.guard.name', 2, '悪くしてはいけない数字はありますか', {
      required: false,
      ask: false,
      gate: true,
    })
    const problem = problemOf()
    renderPage(
      { ...problem, questions: [...problem.questions, guard] },
      '/problems/aaaaaaaaaaaa?section=2',
    )
    expect(
      await screen.findByRole('textbox', { name: '悪くしてはいけない数字はありますか' }),
    ).toBeVisible()
    // ② に置くのは gate でない任意の問いの 1 問だけ
    expect(screen.getByText(/任意の問いが 1 問あります/)).toBeInTheDocument()
  })

  it('たたんだまま, ① の書き出すボタンを押せる', async () => {
    renderPage(problemOf({ findings: [] }))
    const button = await screen.findByRole('button', { name: '学習のプロジェクトを書き出す' })
    expect(button).toBeEnabled()
    expect(await foldButton('調整する')).toHaveAttribute('aria-expanded', 'false')
    expect(await foldButton('詳しく見る')).toHaveAttribute('aria-expanded', 'false')
  })

  it('「任意の問いを開く」で ② を開き, 今の節の任意の問いに答えられる', async () => {
    renderPage(problemOf(), '/problems/aaaaaaaaaaaa?section=2')
    fireEvent.click(await screen.findByRole('button', { name: '任意の問いを開く' }))
    expect(await foldButton('調整する')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('heading', { name: '2. 解けたと言える指標の任意の問い' })).toBeVisible()
    expect(screen.getByRole('textbox', { name: NOW })).toBeVisible()
  })

  it('③ の注意から ② の任意の問いへ移ると, ② を開いてその問いに入力の位置を移す', async () => {
    renderPage(problemOf())
    fireEvent.click(await foldButton('詳しく見る'))
    const notes = await screen.findByRole('region', { name: '注意と参考' })
    expect(notes).toHaveTextContent('今の値を見直してください。')
    fireEvent.click(within(notes).getByRole('button', { name: /の問いへ$/ }))
    await waitFor(() => expect(screen.getByRole('textbox', { name: NOW })).toHaveFocus())
    expect(await foldButton('調整する')).toHaveAttribute('aria-expanded', 'true')
  })

  it('② の要約は, 今の節で変えた数を出し, 他の節にもあれば全体の数を添える', async () => {
    const changed = problemOf({}, { value: '120', answered: true })
    // 1 の節には変えた項目が無い (2 の節の任意の問いを変えた)
    renderPage(changed)
    expect(await foldButton('調整する')).toHaveTextContent('この節は既定のまま (全体で 1 項目)')
    cleanup()
    renderPage(changed, '/problems/aaaaaaaaaaaa?section=2')
    expect(await foldButton('調整する')).toHaveTextContent('この節で 1 項目を変えた')
    cleanup()
    // 変えた項目が今の節だけなら全体の数は添えない
    renderPage(problemOf({}, { value: '120', answered: true }), '/problems/aaaaaaaaaaaa?section=2')
    expect(await foldButton('調整する')).toHaveTextContent('この節で 1 項目を変えた')
    expect(await foldButton('調整する')).not.toHaveTextContent('全体で')
  })

  it('読み方はどの節でも ② に出るので, 節の数に入れず要約に別に出す', async () => {
    // 1 の節で読み方を決めたデータがあると, 要約にも ② にも読み方を決めたと出る
    renderPage(problemOf({ shaped: true }))
    const adjust = await foldButton('調整する')
    expect(adjust).toHaveTextContent('読み方を 1 件決めた')
    expect(adjust).not.toHaveTextContent('この節')
    fireEvent.click(adjust)
    const readings = screen.getByRole('heading', { name: 'データの読み方' }).parentElement!
    expect(readings).toHaveTextContent('読み方を決めた')
    cleanup()
    // 任意の問いも変えていれば, 節の数の後ろに並べる
    renderPage(
      problemOf({ shaped: true }, { value: '120', answered: true }),
      '/problems/aaaaaaaaaaaa?section=2',
    )
    expect(await foldButton('調整する')).toHaveTextContent(
      'この節で 1 項目を変えた、読み方を 1 件決めた',
    )
  })

  it('② のデータの読み方に, 読み方を決めたかと読み方を変えるボタンを出す', async () => {
    renderPage(problemOf({ shaped: true }), '/problems/aaaaaaaaaaaa?section=5')
    const adjust = await foldButton('調整する')
    expect(adjust).toHaveTextContent('読み方を 1 件決めた')
    fireEvent.click(adjust)
    const readings = screen.getByRole('heading', { name: 'データの読み方' }).parentElement!
    // ファイルの名前だけを出し, 全体のパスは title と, たたんだ「場所」の中に置く
    expect(within(readings).getByTitle('/data/sales.csv')).toHaveTextContent(/^sales\.csv$/)
    const place = within(readings).getByText('/data/sales.csv').closest('details')!
    expect(place.open).toBe(false)
    expect(readings).toHaveTextContent('読み方を決めた')
    expect(within(readings).getByRole('button', { name: '読み方を変える' })).toBeEnabled()
  })

  it('意思決定の値を決める手伝いは ③ に出し, 7 の節の問いの下には出さない', async () => {
    renderPage(problemOf(), '/problems/aaaaaaaaaaaa?section=7')
    expect(await screen.findByRole('heading', { name: '7. 意思決定' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '値を決める手伝い' })).toBeNull()
    fireEvent.click(await foldButton('詳しく見る'))
    const card = screen.getByRole('region', { name: '値を決める手伝い' })
    expect(card).toHaveTextContent('7 の節の「何を決めますか」で保存した値に幅を書き')
    expect(within(card).getByRole('button', { name: '値を決める手伝い' })).toBeInTheDocument()
  })

  it('段が 1 つの問題では段の欄を ② に置き, 「段を足す欄へ」で ② を開いて名前の欄へ移る', async () => {
    const role = questionOf('ml.parts.0.role', 5, '機械学習に何をさせますか', {
      kind: 'choice',
      value: 'predict',
      answered: true,
    })
    const problem = problemOf()
    renderPage(
      { ...problem, questions: [...problem.questions, role] },
      '/problems/aaaaaaaaaaaa?section=5',
    )
    expect(
      await screen.findByText('役割が 2 つ以上あるなら、段を足して分けます。'),
    ).toBeInTheDocument()
    expect(screen.queryByLabelText('足す段の名前')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '段を足す欄へ' }))
    await waitFor(() => expect(screen.getByLabelText('足す段の名前')).toHaveFocus())
  })
  it('① の「注意と参考を開く」で ③ を開き, 注意と参考に focus を移す', async () => {
    const problem = problemOf()
    const info = { level: 'info' as const, id: 'issue.pain', message: '参考の文です。' }
    renderPage({ ...problem, findings: [...problem.findings, info] })
    expect(await screen.findByRole('region', { name: '確認' })).toHaveTextContent(
      'ほかに、参考の項目が 1 件あります。下の「詳しく見る」の「注意と参考」で見られます。',
    )
    const details = await foldButton('詳しく見る')
    expect(details).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(screen.getByRole('button', { name: '注意と参考を開く' }))
    await waitFor(() => expect(document.getElementById('notes-pane')).toHaveFocus())
    expect(await foldButton('詳しく見る')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByRole('region', { name: '注意と参考' })).toHaveTextContent('参考の文です。')
  })

  it('段だけを指す行き先 (?handoff= だけ) で開くと, ③ を開いて始め, ② はたたんだまま', async () => {
    renderPage(problemOf(), '/problems/aaaaaaaaaaaa?handoff=0')
    expect(await foldButton('詳しく見る')).toHaveAttribute('aria-expanded', 'true')
    expect(await foldButton('調整する')).toHaveAttribute('aria-expanded', 'false')
    expect(await screen.findByRole('region', { name: '注意と参考' })).toBeInTheDocument()
  })

  /** 2 つの段に分けた問題 (どちらの段にも CSV を入れ, 1 段目だけ読み方を決めた) */
  function chainedOf(): Problem {
    const base = problemOf()
    const part = (index: number, shaped: boolean) => ({
      index,
      name: index === 0 ? '天気' : '傘',
      final: index === 1,
      handoff: null,
      handoff_error: null,
      exportable: false,
      export_error: '答えが足りません',
      skeleton_type: null,
      data_table: true,
      open_errors: [],
      project: null,
      requires: [],
      shaped,
    })
    const source = (index: number) =>
      questionOf(`ml.parts.${index}.data.source`, 5, '手元のデータはどこにありますか', {
        kind: 'source',
        required: false,
        value: `/data/part${index}.csv`,
        answered: true,
        part: index,
      })
    return {
      ...base,
      exportable: false,
      questions: [...base.questions.filter((q) => q.id !== 'data.source'), source(0), source(1)],
      parts: [part(0, true), part(1, false)],
    }
  }

  it('段に分けた問題では, 段の欄を ① の 5 の節に出し, ② には出さない', async () => {
    renderPage(chainedOf(), '/problems/aaaaaaaaaaaa?section=5')
    expect(await screen.findByRole('region', { name: '段' })).toBeVisible()
    fireEvent.click(await foldButton('調整する'))
    // ② を開いても, 段の欄は ① の 1 つだけ
    expect(screen.getAllByRole('region', { name: '段' })).toHaveLength(1)
    expect(screen.getByRole('heading', { name: 'データの読み方' })).toBeVisible()
  })

  it('段に分けた問題では, 読み方を決めたかを段ごとに数えて出す', async () => {
    renderPage(chainedOf(), '/problems/aaaaaaaaaaaa?section=5')
    const adjust = await foldButton('調整する')
    expect(adjust).toHaveTextContent('読み方を 1 件決めた')
    fireEvent.click(adjust)
    const rows = within(
      screen.getByRole('heading', { name: 'データの読み方' }).parentElement!,
    ).getAllByRole('listitem')
    expect(rows[0]).toHaveTextContent('「天気」の段: part0.csv')
    expect(rows[0]).toHaveTextContent('読み方を決めた')
    expect(rows[1]).toHaveTextContent('「傘」の段: part1.csv')
    expect(rows[1]).toHaveTextContent('既定の読み方')
  })

  it('② を開いたまま別の問題へ移って戻ると, ② はたたんだ形で始まる', async () => {
    renderPage(problemOf(), '/problems/aaaaaaaaaaaa?section=2')
    fireEvent.click(await screen.findByRole('button', { name: '任意の問いを開く' }))
    expect(await foldButton('調整する')).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(screen.getByRole('button', { name: '別の問題へ' }))
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('bbbbbbbbbbbb'))
    fireEvent.click(screen.getByRole('button', { name: '元の問題へ' }))
    await waitFor(() => expect(screen.getByTestId('path')).toHaveTextContent('aaaaaaaaaaaa'))
    await screen.findByRole('heading', { name: '2. 解けたと言える指標' })
    expect(await foldButton('調整する')).toHaveAttribute('aria-expanded', 'false')
  })
})
