import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Info, PartTypePair, Problem, Question } from '../../api/types'
import { DEFECT, POSITION, ROBOT, supportOf } from '../../test/supportSample'
import { ProblemPage } from './ProblemPage'

// 課題を部品の組み合わせで書く 5 の節の, 型のカードの位置, 自動で入った役割の説明, 合うテンプレートの無い
// 課題の終わり方を確かめる

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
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
  { number: 5, title: '作るもの' },
  { number: 9, title: '成功の基準' },
]

const INFO: Info = {
  format_version: 3,
  sections: SECTIONS,
  home: '/Users/alice',
  projects_dir: '/Users/alice/ml-projects',
  splits: [],
  sensitivity_fields: {},
}

const USE = questionOf('ml.use', 5, '機械学習を使いますか', {
  kind: 'boolean',
  value: true,
  answered: true,
})
const KEEPS = questionOf('ml.parts.0.keeps', 5, '何が手元に残れば、次に進めますか', {
  kind: 'choices',
  choices: [
    { value: 'answers', label: '1 件ごとの答え (推定、判定)' },
    { value: 'scene', label: '観測の元になった状態 (場面の 3D)' },
  ],
})
const ROLE = questionOf('ml.parts.0.role', 5, '学習のコードは、どのテンプレートから始めますか', {
  kind: 'choice',
  choices: [
    {
      value: 'predict',
      label: '予測する',
      note: 'このテンプレートが使わない答え: 手がかりの「数式や観測の仕組み」',
    },
    { value: 'compose', label: '式で組み立てる' },
    { value: 'own', label: '合うテンプレートは無い' },
  ],
})
const SUCCESS = questionOf('verification.success', 9, 'どうなれば成功ですか')

/** 型の欄の値 (value は選んだ型) */
const typesOf = (value: string | null, types = 1): PartTypePair => ({
  types: Array.from({ length: types }, () => ({
    value: 'forecasting',
    label: '時系列予測',
    description: '将来の値を予測する。',
    shown: ['役割: 予測する'],
  })),
  state: {
    value,
    chosen: value !== null,
    manual: false,
    keys: value ? [ROLE.id] : [],
    changed: [],
  },
})

function problemOf(questions: Question[], extra: Partial<Problem> = {}): Problem {
  return {
    id: 'aaaaaaaaaaaa',
    name: '写真から 3D',
    created_at: null,
    updated_at: null,
    uses_ml: true,
    questions: [
      questionOf('issue.pain', 1, '何を作りたいですか', { value: '3D', answered: true }),
      USE,
      ...questions,
    ],
    progress: {
      answered: 2,
      required: 4,
      sections: SECTIONS.map((s) => ({ ...s, answered: 1, required: 1 })),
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
    file_version: 3,
    version: 'v1',
    through: 1,
    left: 2,
    parts: [],
    part_types: [typesOf(null)],
    ...extra,
  }
}

/** 書き終えた, 合うテンプレートの無い課題 */
const WRITTEN = problemOf(
  [
    { ...KEEPS, value: ['scene'], answered: true },
    { ...ROLE, value: 'own', answered: true },
    { ...SUCCESS, value: '速く描ける', answered: true },
  ],
  {
    own: true,
    written: true,
    through: 10,
    left: 0,
    part_types: [typesOf(null, 0)],
    summary: [
      '作りたいもの: 3D。',
      '成果物: 観測の元になった状態。',
      '三。',
      '四。',
      '五。',
    ],
  },
)

/** 今の検索の引数 */
function Search() {
  return <p data-testid="search">{useLocation().search}</p>
}

function renderPage(problem: Problem, entry = '/problems/aaaaaaaaaaaa?section=5') {
  // 「答えない」の記録 (POST /declined) は, バックエンドと同じく後の応答に残す
  const declined = [...(problem.declined ?? [])]
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/declined'))
        declined.push((JSON.parse(String(init?.body)) as { id: string }).id)
      if (url.endsWith('/info')) return Promise.resolve(Response.json(INFO))
      if (url.endsWith('/version')) return Promise.resolve(Response.json({ version: 'v1' }))
      if (url.includes('/insight'))
        return Promise.resolve(Response.json({ overview: null, suggestions: [], findings: [] }))
      return Promise.resolve(Response.json({ ...problem, declined }))
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Search />
        <Routes>
          <Route path="/problems/:id" element={<ProblemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** 要素が文書の中で前にあるか */
const before = (first: Element, second: Element) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('型のカードの位置', () => {
  it('機械学習を使うと答えた直後, 成果物の問いの前に出し, 押さずに答えられる', async () => {
    renderPage(
      problemOf([KEEPS, ROLE, SUCCESS], {
        findings: [{ level: 'error', id: KEEPS.id, message: '成果物が空です。' }],
      }),
    )
    const card = await screen.findByRole('region', { name: '型' })
    const use = document.getElementById('field-ml.use')!
    const keeps = document.getElementById(`field-${KEEPS.id}`)!
    expect(before(use, card)).toBe(true)
    expect(before(card, keeps)).toBe(true)
    // カードを押さなくても, 次に答える問いは成果物
    expect(keeps.closest('[data-next-question]')).not.toBeNull()
  })

  it('選べる型が無く, 型も選んでいない段では出さない', async () => {
    renderPage(problemOf([KEEPS, ROLE], { part_types: [typesOf(null, 0)] }))
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(document.getElementById(`field-${KEEPS.id}`)).toBeVisible()
    expect(screen.queryByRole('region', { name: '型' })).toBeNull()
  })

  it('選べる型が無くなった段では, 前に選んだ型が残っていても出さず, 型が答えた問いを閉じない', async () => {
    renderPage(
      problemOf(
        [
          { ...KEEPS, value: ['scene'], answered: true },
          { ...ROLE, value: 'own', answered: true },
          SUCCESS,
        ],
        { part_types: [typesOf('forecasting', 0)] },
      ),
    )
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(screen.queryByRole('region', { name: '型' })).toBeNull()
    expect(document.getElementById(`field-${ROLE.id}`)).toBeVisible()
  })

  it('成果物と役割のどちらも自動で決まった段では, 型を並べ直さない', async () => {
    renderPage(
      problemOf([
        { ...KEEPS, value: ['scene'], answered: true, derived: true },
        { ...ROLE, value: 'predict', answered: true, derived: true },
        SUCCESS,
      ]),
    )
    const card = await screen.findByRole('region', { name: '型' })
    expect(within(card).getByRole('button', { name: '型から選ぶ' })).toBeVisible()
    expect(within(card).queryByRole('list', { name: '型の並び' })).toBeNull()
  })

  it('型を選んだ段では, 役割から決まった成果物を閉じる', async () => {
    renderPage(
      problemOf(
        [
          { ...KEEPS, answered: true, derived: true },
          { ...ROLE, value: 'predict', answered: true },
          questionOf('ml.parts.0.what', 5, '何を出させますか'),
        ],
        { part_types: [typesOf('forecasting')] },
      ),
    )
    const card = await screen.findByRole('region', { name: '型' })
    expect(within(card).getByRole('list', { name: '型の答え' })).toBeVisible()
    expect(document.getElementById(`field-${KEEPS.id}`)).not.toBeVisible()
    expect(document.getElementById(`field-${ROLE.id}`)).not.toBeVisible()
    expect(document.getElementById('field-ml.parts.0.what')).toBeVisible()
  })
})

describe('段を消したときの書きかけ', () => {
  const keepsOf = (part: number) => ({ ...KEEPS, id: `ml.parts.${part}.keeps`, part })
  const entry = (index: number, name: string): Problem['parts'][number] => ({
    index,
    name,
    final: false,
    handoff: null,
    handoff_error: null,
    exportable: false,
    export_error: null,
    skeleton_type: null,
    data_table: false,
    open_errors: [],
    requires: [],
  })
  const field = (part: number) => within(document.getElementById(`field-ml.parts.${part}.keeps`)!)

  /** 段のある問題を開く. 段を消すと after になる */
  async function renderParts(problem: Problem, after: Problem) {
    vi.stubGlobal('confirm', () => true)
    renderPage(problem)
    const fetched = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) =>
      init?.method === 'DELETE' ? Promise.resolve(Response.json(after)) : fetched(input, init),
    )
    await screen.findByRole('list', { name: '段の並び' })
  }

  it('消した段より前の段の「保存」で送る欄は, 選びかけを残す', async () => {
    // 「保存」で送る欄は, 選びかけを端末に残さないので, 欄を作り直すと消える
    const finalOf = (part: number) =>
      questionOf(`ml.parts.${part}.final`, 5, '最終の答えですか', {
        kind: 'baseline',
        part,
        choices: [
          { value: 'column', label: '列にある' },
          { value: 'constant', label: '全ての行に同じ値' },
        ],
      })
    const names = ['表現', '生成', '判定']
    const parts = names.map((name, index) => entry(index, name))
    await renderParts(
      problemOf([finalOf(0), finalOf(1), finalOf(2)], {
        parts,
        part_types: [typesOf(null), typesOf(null), typesOf(null)],
      }),
      problemOf([finalOf(0), finalOf(1)], {
        parts: parts.slice(0, 2),
        part_types: [typesOf(null), typesOf(null)],
      }),
    )
    const pick = (part: number) =>
      within(document.getElementById(`field-ml.parts.${part}.final`)!).getByRole('combobox')
    fireEvent.change(pick(0), { target: { value: 'constant' } })
    fireEvent.change(pick(1), { target: { value: 'constant' } })
    fireEvent.click(screen.getByRole('button', { name: '「生成」の段を消す' }))
    await waitFor(() => expect(document.getElementById('field-ml.parts.2.final')).toBeNull())
    expect(pick(0)).toHaveValue('constant')
    // 消した段の選びかけは, 詰めて来た後ろの段に出さない
    expect(pick(1)).toHaveValue('')
  })

  it('消した段の選びかけを残った段の欄に出さず, 残った段の選びかけを引き継ぐ', async () => {
    await renderParts(
      problemOf([keepsOf(0), keepsOf(1)], {
        parts: [entry(0, '表現'), entry(1, '生成')],
        part_types: [typesOf(null), typesOf(null)],
      }),
      problemOf([keepsOf(0)]),
    )
    fireEvent.click(field(0).getByRole('checkbox', { name: '1 件ごとの答え' }))
    fireEvent.click(field(1).getByRole('checkbox', { name: '観測の元になった状態' }))
    fireEvent.click(screen.getByRole('button', { name: '「表現」の段を消す' }))
    await waitFor(() => expect(document.getElementById('field-ml.parts.1.keeps')).toBeNull())
    expect(field(0).getByRole('checkbox', { name: '1 件ごとの答え' })).not.toBeChecked()
    expect(field(0).getByRole('checkbox', { name: '観測の元になった状態' })).toBeChecked()
  })
})

describe('流れで問う任意の問いの説明', () => {
  const keeps = { ...KEEPS, value: ['scene'], answered: true }
  const optional = (name: string) =>
    questionOf(`ml.parts.0.${name}`, 5, '任意の問い', { required: false, ask: true })
  const PICKS = /合うテンプレートを選ぶときにも使います/

  it('テンプレートを選ぶ前の入力データ, 形, 手がかりの問いだけに, テンプレートを選ぶのに使うことを言う', async () => {
    renderPage(problemOf([keeps, optional('materials'), ROLE]))
    expect(await screen.findByText(PICKS)).toBeVisible()
    cleanup()
    renderPage(problemOf([keeps, optional('traits'), ROLE]))
    expect(await screen.findByText(/答えは、課題の形として残ります。/)).toBeVisible()
    expect(screen.queryByText(PICKS)).toBeNull()
    cleanup()
    // 合うテンプレートが無いと決まった後は, 答えてもテンプレートは変わらない
    renderPage(
      problemOf([keeps, { ...ROLE, value: 'own', answered: true }, optional('clues')], {
        own: true,
      }),
    )
    expect(await screen.findByText(/答えは、課題の形として残ります。/)).toBeVisible()
    expect(screen.queryByText(PICKS)).toBeNull()
  })
})

describe('答えた問いを畳むとき', () => {
  it('選択肢に無いものを書いて足していない問いは畳まない', async () => {
    const page = problemOf([{ ...KEEPS, value: ['scene'], answered: true }, ROLE], {
      findings: [{ level: 'error', id: ROLE.id, message: 'テンプレートが空です。' }],
    })
    const answer = () => document.getElementById(`answer-${KEEPS.id}`)
    renderPage(page)
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(answer()).not.toBeVisible()
    cleanup()
    localStorage.setItem(
      `pathfinder-draft:${page.id}:${KEEPS.id}#typed`,
      JSON.stringify({ text: 'におい', base: '' }),
    )
    renderPage(page)
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(answer()).toBeVisible()
  })
})

describe('テンプレートを選ぶ問い', () => {
  const AUTO = '上の答えの全てを使うテンプレートがあったので、この答えは自動で入りました。'

  it('上の答えから自動で入ったときだけ, そのことを出す', async () => {
    const keeps = { ...KEEPS, value: ['answers'], answered: true }
    renderPage(
      problemOf([keeps, { ...ROLE, value: 'predict', answered: true, derived: true }, SUCCESS]),
    )
    expect(await screen.findByText(new RegExp(AUTO))).toBeInTheDocument()
    cleanup()
    renderPage(problemOf([keeps, { ...ROLE, value: 'predict', answered: true }, SUCCESS]))
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(screen.queryByText(new RegExp(AUTO))).toBeNull()
  })

  it('案内が無いのに「合うテンプレートは無い」が自動で入っていれば, 理由を決め付けずに, 形を残すことを出す', async () => {
    const role = {
      ...ROLE,
      choices: ROLE.choices.slice(1),
      value: 'own',
      answered: true,
      derived: true,
    }
    renderPage(problemOf([{ ...KEEPS, value: ['scene'], answered: true }, role], { own: true }))
    expect(
      await screen.findByText(
        '「合うテンプレートは無い」が自動で入りました。学習のコードは書き出さず、書いた課題の形を残します。',
      ),
    ).toBeInTheDocument()
  })

  it('役割が決まった後も, 答えた部品は流れに残し, 答えていない部品は調整する欄に置く', async () => {
    const part = { kind: 'choices' as const, required: false, ask: false }
    renderPage(
      problemOf([
        { ...KEEPS, value: ['answers'], answered: true },
        questionOf('ml.parts.0.materials', 5, '入力データの種類はどれですか', {
          ...part,
          choices: [{ value: 'table', label: '表' }],
          value: ['table'],
          answered: true,
        }),
        questionOf('ml.parts.0.shapes', 5, 'どんな形で出しますか', part),
        { ...ROLE, value: 'predict', answered: true, derived: true },
        SUCCESS,
      ]),
    )
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(document.getElementById('field-ml.parts.0.materials')).toBeVisible()
    expect(document.getElementById('field-ml.parts.0.shapes')).toBeNull()
  })

  it('選択肢に, そのテンプレートが使わない答えを添える', async () => {
    renderPage(problemOf([{ ...KEEPS, value: ['scene'], answered: true }, ROLE]))
    expect(
      await screen.findByText('このテンプレートが使わない答え: 手がかりの「数式や観測の仕組み」'),
    ).toBeVisible()
  })
})

describe('元にする公開のモデル', () => {
  const NAME = '元にする公開のモデル'
  const base = {
    text: 'someone/seen の 3 番目の層の後 (層 3)',
    revision: null,
    kind_name: '画像',
    example: null,
    drafted: false,
  }
  const role = { ...ROLE, value: 'predict', answered: true, derived: true }
  const method = questionOf('ml.parts.0.method', 5, 'どう作りますか', { kind: 'choice' })

  it('作り方の問いの前に出す', async () => {
    renderPage(problemOf([role, method], { base }))
    const note = await screen.findByRole('region', { name: NAME })
    expect(note).toBeVisible()
    expect(note).toHaveTextContent('someone/seen の 3 番目の層の後 (層 3)')
    expect(before(document.getElementById(`field-${ROLE.id}`)!, note)).toBe(true)
    expect(before(note, document.getElementById(`field-${method.id}`)!)).toBe(true)
  })

  it('選んでいない問題と, 作り方の問いが無い問題では出さない', async () => {
    for (const problem of [
      problemOf([role, method], { base: null }),
      problemOf([role, method]),
      problemOf([role], { base }),
    ]) {
      renderPage(problem)
      await screen.findByRole('heading', { name: '5. 作るもの' })
      expect(screen.queryByRole('region', { name: NAME })).toBeNull()
      cleanup()
    }
  })
})

describe('学習のコードを書き出せるかの案内', () => {
  const NAME = '学習のコードを書き出せるか'
  const keeps = { ...KEEPS, value: ['scene'], answered: true }
  const shapes = questionOf('ml.parts.0.shapes', 5, 'どんな形で出しますか', {
    kind: 'choices',
    required: false,
    ask: true,
    value: ['class', 'dense'],
    answered: true,
    choices: [
      { value: 'class', label: 'クラス' },
      { value: 'dense', label: '位置ごとのクラス' },
    ],
  })
  const own = { ...ROLE, value: 'own', answered: true, derived: true }
  const todo = [{ level: 'error' as const, id: ROLE.id, message: 'テンプレートが空です。' }]

  it('課題の形の問いの後, テンプレートの問いの前に出す', async () => {
    renderPage(problemOf([keeps, shapes, ROLE], { findings: todo, support: ROBOT }))
    const note = await screen.findByRole('region', { name: NAME })
    expect(before(document.getElementById(`field-${shapes.id}`)!, note)).toBe(true)
    expect(before(note, document.getElementById(`field-${ROLE.id}`)!)).toBe(true)
    // ほかの節では出さない
    cleanup()
    renderPage(
      problemOf([keeps, shapes, ROLE], { findings: todo, support: ROBOT }),
      '/problems/aaaaaaaaaaaa?section=1',
    )
    await screen.findByRole('heading', { name: '1. 課題' })
    expect(screen.queryByRole('region', { name: NAME })).toBeNull()
  })

  it('答えの全てを使うテンプレートがある課題と, 課題の形を答え終えていない課題では出さない', async () => {
    const role = { ...ROLE, value: 'predict', answered: true, derived: true }
    for (const support of [supportOf('ready'), null, undefined]) {
      renderPage(problemOf([keeps, role, SUCCESS], { support }))
      await screen.findByRole('heading', { name: '5. 作るもの' })
      expect(screen.queryByRole('region', { name: NAME })).toBeNull()
      cleanup()
    }
  })

  it('答えの全てを使うテンプレートに注意があれば, 案内は出さずに, テンプレートの問いの下に注意だけを出す', async () => {
    const role = { ...ROLE, value: 'predict', answered: true, derived: true }
    renderPage(problemOf([keeps, role, SUCCESS], { support: POSITION }))
    const notes = await screen.findByRole('list', { name: 'テンプレートの注意' })
    expect(notes).toHaveTextContent(POSITION.notes.join(''))
    expect(notes).toBeVisible()
    expect(before(document.getElementById(`field-${ROLE.id}`)!, notes)).toBe(true)
    expect(screen.queryByRole('region', { name: NAME })).toBeNull()
    // テンプレートを使わないと選べば, テンプレートの注意は当てはまらない
    cleanup()
    renderPage(
      problemOf([keeps, { ...role, value: 'own', derived: false }, SUCCESS], { support: POSITION }),
    )
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(screen.queryByRole('list', { name: 'テンプレートの注意' })).toBeNull()
  })

  it('近いテンプレートを選んだ後は出さない', async () => {
    renderPage(
      problemOf([keeps, { ...ROLE, value: 'predict', answered: true }, SUCCESS], {
        support: supportOf('partial'),
      }),
    )
    await screen.findByRole('heading', { name: '5. 作るもの' })
    expect(screen.queryByRole('region', { name: NAME })).toBeNull()
  })

  it('一部だけ合うテンプレートが自動で入ったときは, 自分で選んだときと違って案内を出す', async () => {
    const role = { ...ROLE, value: 'predict', answered: true, derived: true }
    renderPage(problemOf([keeps, role, SUCCESS], { support: supportOf('partial') }))
    expect(await screen.findByRole('region', { name: NAME })).toBeVisible()
  })

  it('段に分ける課題でテンプレートが自動で入ったときは, 案内を出し, 答えの全てを使うとは言わない', async () => {
    renderPage(
      problemOf([keeps, { ...ROLE, value: 'predict', answered: true, derived: true }, SUCCESS], {
        support: DEFECT,
      }),
    )
    expect(await screen.findByRole('region', { name: NAME })).toBeVisible()
    expect(screen.getByText('この答えは自動で入りました。違うときは、選び直せます。')).toBeVisible()
  })

  it('案内を出しているときは, 自動で入った答えの下に同じ理由を繰り返さない', async () => {
    renderPage(problemOf([keeps, shapes, own], { own: true, support: supportOf('untrained') }))
    expect(
      await screen.findByText('上の理由で、「合うテンプレートは無い」が自動で入りました。'),
    ).toBeVisible()
    expect(screen.queryByText(/^「合うテンプレートは無い」が自動で入りました。/)).toBeNull()
  })

  it('最後の案内のボタンで, 案内のある節へ移って focus を移す', async () => {
    renderPage(
      { ...WRITTEN, questions: [...WRITTEN.questions, shapes], support: DEFECT },
      '/problems/aaaaaaaaaaaa?section=9',
    )
    fireEvent.click(await screen.findByRole('button', { name: '段の分け方を見る' }))
    await waitFor(() => expect(screen.getByRole('region', { name: NAME })).toHaveFocus())
    expect(screen.getByTestId('search')).toHaveTextContent('section=5')
  })

  it('答えて案内の文が変わったときだけ, 案内の見出しを見える所に出す', async () => {
    const moved: string[] = []
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      moved.push(this.id)
    })
    const chosen = { ...ROLE, value: 'own', answered: true }
    // 答えた後も案内の文が同じ問いと, 案内の文が変わる問い
    for (const after of [DEFECT, ROBOT]) {
      renderPage(problemOf([keeps, shapes, ROLE, SUCCESS], { findings: todo, support: DEFECT }))
      const heading = await screen.findByRole('heading', { name: NAME })
      const fetched = vi.mocked(fetch).getMockImplementation()!
      vi.mocked(fetch).mockImplementation((input, init) =>
        String(input).endsWith('/answers')
          ? Promise.resolve(
              Response.json(
                problemOf([keeps, shapes, chosen, SUCCESS], { version: 'v2', support: after }),
              ),
            )
          : fetched(input, init),
      )
      moved.length = 0
      fireEvent.click(screen.getByRole('radio', { name: /^合うテンプレートは無い/ }))
      await waitFor(() => expect(screen.queryByText('次に答える問い')).toBeNull())
      expect(screen.getByRole('region', { name: NAME })).toHaveTextContent(after.text)
      if (after === DEFECT) expect(moved).not.toContain(heading.id)
      else expect(moved).toContain(heading.id)
      cleanup()
    }
  })

  it('学習しない課題では, 要点にも合うテンプレートが無いとは書かない', async () => {
    renderPage(
      problemOf([keeps, own, SUCCESS], {
        own: true,
        support: supportOf('untrained'),
        findings: [{ level: 'error', id: SUCCESS.id, message: '成功の基準が空です。' }],
      }),
    )
    expect(await screen.findByRole('region', { name: '要点' })).toHaveTextContent(
      '学ばない課題なので、学習のコードは書き出さず、課題の形を書き残します。',
    )
  })

  it('段に分けた課題では, 理由が段ごとに違うので, 要点に理由を書かない', async () => {
    const part = { name: '', own: true, exportable: false, open_errors: [], requires: [] }
    renderPage(
      problemOf([keeps, own, SUCCESS], {
        own: true,
        support: null,
        parts: [
          { ...part, index: 0, name: '種類', support: supportOf('ready') },
          { ...part, index: 1, name: '領域', support: DEFECT },
        ] as unknown as Problem['parts'],
        findings: [{ level: 'error', id: SUCCESS.id, message: '成功の基準が空です。' }],
      }),
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent('学習のコードは書き出さず、課題の形を書き残します。')
    expect(summary).not.toHaveTextContent('合うテンプレートが無いので')
  })

  it('段の分け方が出ているときは, テンプレートの問いの下に段を足す欄へのボタンを重ねない', async () => {
    const role = { ...ROLE, value: 'predict', answered: true, derived: true }
    renderPage(problemOf([keeps, shapes, role, SUCCESS], { support: DEFECT }))
    const note = await screen.findByRole('region', { name: NAME })
    expect(screen.getAllByRole('button', { name: '段を足す欄へ' })).toEqual([
      within(note).getByRole('button', { name: '段を足す欄へ' }),
    ])
    // 段の分け方が出ない課題では, テンプレートの問いの下に出す
    cleanup()
    renderPage(problemOf([keeps, shapes, role, SUCCESS], { support: supportOf('ready') }))
    expect(await screen.findByRole('button', { name: '段を足す欄へ' })).toBeVisible()
  })

  describe('段に分けた課題', () => {
    const entry = (index: number, name: string, support: typeof DEFECT | null) => ({
      index,
      name,
      final: false,
      support,
      handoff: null,
      handoff_error: null,
      exportable: false,
      export_error: null,
      skeleton_type: null,
      data_table: false,
      open_errors: [],
      requires: [],
    })
    /** 段ごとの問い (形まで答えた段か, 答えていない段) */
    const questionsOf = (part: number, answered: boolean) =>
      (answered ? [keeps, shapes, ROLE] : [KEEPS, ROLE]).map((question) => ({
        ...question,
        id: question.id.replace('.0.', `.${part}.`),
        part,
      }))
    /** 段に分けた問題 (名前ごとの段. support のある段は形まで答えてある) */
    const chainOf = (version: string, parts: [string, typeof DEFECT | null][]) =>
      problemOf(
        parts.flatMap(([, support], index) => questionsOf(index, support !== null)),
        {
          version,
          findings: todo,
          support: null,
          parts: parts.map(([name, support], index) => entry(index, name, support)),
          part_types: parts.map(() => typesOf(null, 0)),
        },
      )
    const noteOf = (name: string) =>
      screen.getByRole('region', { name: `「${name}」の段で、${NAME}` })

    /** 段を足すか消す操作の応答を after にして, 問題を開く */
    const open = (problem: Problem, after: Problem) => {
      vi.stubGlobal('confirm', () => true)
      renderPage(problem)
      const fetched = vi.mocked(fetch).getMockImplementation()!
      vi.mocked(fetch).mockImplementation((input, init) =>
        /\/parts(\/\d+)?$/.test(String(input))
          ? Promise.resolve(Response.json(after))
          : fetched(input, init),
      )
    }
    /** 案内のボタンで段を足す欄へ移り, 段を足す */
    const add = async (note: HTMLElement, name: string) => {
      fireEvent.click(within(note).getByRole('button', { name: '段を足す欄へ' }))
      fireEvent.change(await screen.findByLabelText('足す段の名前'), { target: { value: name } })
      fireEvent.click(screen.getByRole('button', { name: '段を足す' }))
    }

    it('段ごとの答えで案内を出し, 足した後は前の段の案内へ戻す', async () => {
      open(
        problemOf([keeps, shapes, ROLE], { findings: todo, support: DEFECT }),
        chainOf('v2', [
          ['種類', DEFECT],
          ['領域', null],
        ]),
      )
      await add(await screen.findByRole('region', { name: NAME }), '領域')
      await screen.findByRole('list', { name: '段の並び' })
      // 段が答え終えていない 2 段目には出さず, 1 段目の案内へ戻って, 形を選び直せる
      await waitFor(() => expect(noteOf('種類')).toHaveFocus())
      expect(screen.getAllByRole('region', { name: new RegExp(NAME) })).toHaveLength(1)
      fireEvent.click(screen.getByRole('button', { name: '「どんな形で出しますか」を選び直す' }))
      await waitFor(() =>
        expect(document.getElementById(`field-${shapes.id}`)).toContainElement(
          document.activeElement as HTMLElement,
        ),
      )
    })

    it('2 段目の案内から段を足すと, 2 段目の案内へ戻す', async () => {
      const parts: [string, typeof DEFECT | null][] = [
        ['種類', DEFECT],
        ['領域', DEFECT],
      ]
      open(chainOf('v1', parts), chainOf('v2', [...parts, ['場所', null]]))
      await screen.findByRole('list', { name: '段の並び' })
      await add(noteOf('領域'), '場所')
      await screen.findByRole('button', { name: '「場所」の段を消す' })
      await waitFor(() => expect(noteOf('領域')).toHaveFocus())
    })

    it('段を消した後は, 案内へ動かさない', async () => {
      open(
        chainOf('v1', [
          ['種類', DEFECT],
          ['領域', DEFECT],
          ['場所', null],
        ]),
        chainOf('v2', [
          ['種類', DEFECT],
          ['領域', DEFECT],
        ]),
      )
      await screen.findByRole('list', { name: '段の並び' })
      // 案内から段の欄へ移っていても, 消した後は動かさない
      fireEvent.click(within(noteOf('領域')).getByRole('button', { name: '段を足す欄へ' }))
      const moved = vi.spyOn(Element.prototype, 'scrollIntoView')
      fireEvent.click(screen.getByRole('button', { name: '「場所」の段を消す' }))
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: '「場所」の段を消す' })).toBeNull(),
      )
      expect(moved).not.toHaveBeenCalled()
      expect(noteOf('種類')).not.toHaveFocus()
      expect(noteOf('領域')).not.toHaveFocus()
    })
  })
})

describe('ほかの段から受け取るもの', () => {
  const UNUSED = '「潜在空間」の段で作ったものを、ほかのどの段も受け取っていません。'
  const DECLINED = /この段は何も受け取らないことにしました。変えるときは/
  const uses = questionOf('ml.parts.1.uses', 5, 'ほかの段から何を受け取りますか', {
    kind: 'uses',
    required: false,
    ask: true,
    part: 1,
    choices: [{ value: 'model', label: '学習済みのモデル' }],
    parts: ['潜在空間'],
  })
  const next = questionOf('ml.parts.1.what', 5, '何を出させますか', { part: 1 })
  const part = (index: number, name: string) => ({
    index,
    name,
    final: index === 1,
    own: index === 0,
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
  const chained = (extra: Partial<Problem> = {}) =>
    problemOf([{ ...KEEPS, value: ['model'], answered: true, part: 0 }, uses, next], {
      parts: [part(0, '潜在空間'), part(1, '教師')],
      part_types: [typesOf(null, 0), typesOf(null, 0)],
      findings: [
        { level: 'warning', id: uses.id, message: UNUSED },
        { level: 'error', id: next.id, message: '出させるものが空です。' },
      ],
      ...extra,
    })

  it('流れで聞く前は「見直す」を出さず, 「何も受け取らない」を押すと次の問いへ進む', async () => {
    renderPage(chained())
    const skip = await screen.findByRole('button', { name: '何も受け取らない' })
    expect(skip).toHaveAccessibleDescription(
      'この段が何も受け取らないなら、「何も受け取らない」を押すと、次の問いへ進みます。',
    )
    expect(screen.queryByRole('button', { name: '答えない' })).toBeNull()
    expect(screen.queryByText(UNUSED)).toBeNull()
    fireEvent.click(skip)
    expect(
      await screen.findByText(
        'この段は何も受け取らないことにしました。次は「何を出させますか」です。',
      ),
    ).toBeInTheDocument()
    await waitFor(() => {
      const field = document.getElementById(`field-${next.id}`)!
      expect(field.closest('[data-next-question]')).not.toBeNull()
    })
    // 選んだことが問いに残り, 使う段の無いことは, ここから見直すところに出る
    expect(screen.getByText(DECLINED)).toBeVisible()
    expect(screen.getAllByText(UNUSED).length).toBeGreaterThan(0)
  })

  it('書きかけがあるまま「何も受け取らない」を押すと確認し, 進むときは書きかけを捨てる', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    renderPage(chained())
    const gives = await screen.findByLabelText('何を（1 件目）')
    fireEvent.change(gives, { target: { value: 'model' } })
    const skip = screen.getByRole('button', { name: '何も受け取らない' })
    fireEvent.click(skip)
    expect(confirm).toHaveBeenCalledWith('書きかけを捨てて、次の問いへ進みますか。')
    expect(screen.getByLabelText('何を（1 件目）')).toHaveValue('model')
    expect(screen.queryByText(DECLINED)).toBeNull()
    confirm.mockReturnValue(true)
    fireEvent.click(skip)
    expect(await screen.findByText(DECLINED)).toBeInTheDocument()
    expect(screen.getByLabelText('何を（1 件目）')).toHaveValue('')
    expect(screen.queryByText('未保存')).toBeNull()
  })

  it('ほかの段が受け取っている段を消すときは, その答えも消えることを確認する', async () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    const answered = { ...uses, value: [{ part: '潜在空間', gives: 'model' }], answered: true }
    const page = chained()
    renderPage({
      ...page,
      questions: page.questions.map((question) => (question.id === uses.id ? answered : question)),
    })
    fireEvent.click(await screen.findByRole('button', { name: '「潜在空間」の段を消す' }))
    expect(confirm).toHaveBeenLastCalledWith(
      '「潜在空間」の段を消しますか。この段の答えと、ほかの段がこの段から受け取るものの答えも消えます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '「教師」の段を消す' }))
    expect(confirm).toHaveBeenLastCalledWith('「教師」の段を消しますか。この段の答えも消えます。')
  })

  it('まだ聞いていない段があるうちは, 前の段で「何も受け取らない」にしても「見直す」を出さない', async () => {
    const later = { ...uses, id: 'ml.parts.2.uses', part: 2 }
    const problem = chained({
      parts: [part(0, '潜在空間'), part(1, '教師'), part(2, '生徒')],
      part_types: [typesOf(null, 0), typesOf(null, 0), typesOf(null, 0)],
      declined: [uses.id],
    })
    renderPage({ ...problem, questions: [...problem.questions, later] })
    expect(await screen.findByText(DECLINED)).toBeInTheDocument()
    expect(screen.queryByText(UNUSED)).toBeNull()
  })

  it('答えた問いには, 何も受け取らないとは出さない', async () => {
    const answered = { ...uses, value: [{ part: '潜在空間', gives: 'model' }], answered: true }
    renderPage(
      problemOf([KEEPS, answered, next], {
        parts: [part(0, '潜在空間'), part(1, '教師')],
        part_types: [typesOf(null, 0), typesOf(null, 0)],
        declined: [uses.id],
      }),
    )
    expect(await screen.findByText('「潜在空間」の学習済みのモデル')).toBeInTheDocument()
    expect(screen.queryByText(DECLINED)).toBeNull()
    expect(screen.queryByRole('button', { name: '何も受け取らない' })).toBeNull()
  })
})

describe('合うテンプレートの無い課題', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
      this.open = true
    }
  })

  it('答え終えていなければ, 書き出しでなく残りの問いへ案内する', async () => {
    renderPage(
      problemOf(
        [
          { ...KEEPS, value: ['scene'], answered: true },
          { ...ROLE, value: 'own', answered: true },
          SUCCESS,
        ],
        {
          own: true,
          findings: [{ level: 'error', id: SUCCESS.id, message: '成功の基準が空です。' }],
        },
      ),
    )
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent('書き出さない')
    expect(summary).toHaveTextContent(
      '合うテンプレートが無いので、学習のコードは書き出さず、課題の形を書き残します。',
    )
    expect(within(summary).queryByRole('button', { name: /書き出す/ })).toBeNull()
    expect(within(summary).getByRole('button', { name: '答えていない問いへ' })).toBeVisible()
  })

  it('書き終えたら, 書いた課題の形を読む道を出し, 書き出す, 直すと促さない', async () => {
    renderPage(WRITTEN)
    const summary = await screen.findByRole('region', { name: '要点' })
    expect(summary).toHaveTextContent(
      '課題の形を書き終えました。5 の節で「式で組み立てる」に選び直すと、使うものと式から学習のコードを書き出せます。今のままなら、書き出しません。',
    )
    expect(screen.queryByRole('button', { name: /書き出す/ })).toBeNull()
    expect(screen.queryByText(/直すところが/)).toBeNull()
    fireEvent.click(within(summary).getByRole('button', { name: '書いた課題の形を読む' }))
    // 筋道の文は途中で切らずに全て出す
    const written = await screen.findByRole('region', { name: '書いた課題の形' })
    expect(within(written).getAllByRole('listitem')).toHaveLength(5)
    await waitFor(() => expect(document.getElementById('summary-pane')).toHaveFocus())
  })

  it('export=0 で開いても, 書き出すダイアログも通知も出さずに引数を外す', async () => {
    renderPage(WRITTEN, '/problems/aaaaaaaaaaaa?section=5&export=0')
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^\?section=5$/))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/書き出す段が見つかりませんでした/)).toBeNull()
  })
})

describe('確認の一覧を作れないとき', () => {
  it('合うテンプレートの無い問題で, 任意の問いに答えなくても終えられるとは案内しない', async () => {
    const optional = questionOf('constraints.note', 7, '制約はありますか', {
      required: false,
      ask: true,
    })
    renderPage(
      problemOf(
        [
          { ...KEEPS, value: ['scene'], answered: true },
          { ...ROLE, value: 'own', answered: true },
          { ...SUCCESS, value: '速く描ける', answered: true },
          optional,
        ],
        {
          own: true,
          left: 0,
          part_types: [typesOf(null, 0)],
          failed: [{ key: 'findings', name: '確認の一覧', reason: '理由。' }],
        },
      ),
    )

    expect(await screen.findByText('必須の問いには全て答えました。')).toBeInTheDocument()
    expect(screen.queryByText(/任意の問いに答えなくても/)).not.toBeInTheDocument()
  })
})
