import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Info, Problem, Question } from '../../api/types'
import { ProblemPage } from './ProblemPage'

beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

/** 5 の節の問い (文で答える, 要る問い) */
function questionOf(id: string, title: string): Question {
  return {
    id,
    section: 5,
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

const TIME = questionOf('ml.parts.0.time_column', '時刻の列はどれですか')
const REASON = questionOf('ml.reason', 'なぜ機械学習を使いますか')

/** 5 の節だけに問いを持つ問題の設定 */
const PROBLEM: Problem = {
  id: 'aaaaaaaaaaaa',
  name: '総菜を作る量',
  created_at: null,
  updated_at: null,
  uses_ml: true,
  questions: [TIME, REASON],
  progress: {
    answered: 0,
    required: 2,
    sections: [{ number: 5, title: '作るもの', answered: 0, required: 2 }],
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
  data_table: true,
  open_errors: [],
  finished: false,
  file_version: 3,
  version: 'v1',
  through: 0,
  left: 1,
  parts: [],
  reread: [],
}

const INFO: Info = {
  format_version: 3,
  sections: [{ number: 5, title: '作るもの' }],
  home: '/Users/alice',
  projects_dir: '/Users/alice/ml-projects',
  splits: [],
  sensitivity_fields: {},
}

/** 答えた問題の設定 (バージョンと, 読み直しを見分ける値. 読み直しが要らなければ null) */
function answeredOf(ids: string[], version: string, key: string | null): Problem {
  return {
    ...PROBLEM,
    version,
    reread: key === null ? [] : [{ part: null, ids: [TIME.id], key }],
    findings:
      key === null
        ? []
        : [{ level: 'error', id: TIME.id, message: 'データは、日ごとの列で読み込んであります。' }],
    questions: PROBLEM.questions.map((q) =>
      ids.includes(q.id) ? { ...q, value: '答え', answered: true } : q,
    ),
  }
}

/** 画面を開く. 読み直しの応答は reread が返す. keyOf は答えた問いから, 読み直しを見分ける値を返す */
function openPage(
  first: Problem,
  reread: (count: number) => Promise<Response>,
  keyOf: (saved: string[]) => string = () => 'month',
) {
  const bodies: unknown[] = []
  const saved: string[] = []
  let now = first
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/info')) return Response.json(INFO)
      if (url.endsWith('/version')) return Response.json({ version: now.version })
      if (url.endsWith('/data/reread')) {
        bodies.push(JSON.parse(String(init?.body)))
        const response = await reread(bodies.length)
        if (response.ok) now = ((await response.clone().json()) as { view: Problem }).view
        return response
      }
      if (url.endsWith('/answers')) {
        saved.push((JSON.parse(String(init?.body)) as { id: string }).id)
        now = answeredOf(saved, `s${saved.length}`, keyOf(saved))
      }
      return Response.json(now)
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
  return bodies
}

/** 文の欄に書いて「確定」を押す */
async function confirm(title: string) {
  const box = await screen.findByRole('textbox', { name: title })
  fireEvent.change(box, { target: { value: '答え' } })
  fireEvent.click(
    within(box.closest<HTMLElement>('[id^="field-"]')!).getByRole('button', { name: '確定' }),
  )
}

describe('ProblemPage のデータの読み直し', () => {
  it('読み方に関わる答えを保存すると読み直し, 途中であることと, 変わった項目を出す', async () => {
    let finish: (response: Response) => void = () => undefined
    const bodies = openPage(
      PROBLEM,
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    await confirm(TIME.title)
    expect(await screen.findByText(/入れたデータを読み直しています。/)).toBeInTheDocument()
    expect(bodies).toEqual([{ part: null }])
    // 読み直せば消える「直す」は, 読んでいる間は出さない
    expect(screen.queryByText(/日ごとの列で読み込んであります。/)).toBeNull()
    // 読んでいる間も続けて答えられ, 終わるまでもう 1 つの読み直しは始めない
    await confirm(REASON.title)
    await screen.findByText(new RegExp(`「${REASON.title}」を保存しました。`))
    expect(bodies).toHaveLength(1)
    finish(
      Response.json({
        view: answeredOf([TIME.id, REASON.id], 'v9', null),
        changes: ['時刻の間隔: 1 日 → 31 日'],
      }),
    )
    expect(await screen.findByText(/時刻の間隔: 1 日 → 31 日/)).toBeInTheDocument()
    expect(screen.queryByText(/入れたデータを読み直しています。/)).toBeNull()
    expect(bodies).toHaveLength(1)
  })

  it('開いただけでは読み直さず, ボタンで読み直す. 読めなければ理由を出してもう 1 度押せる', async () => {
    const bodies = openPage(answeredOf([TIME.id], 'v1', 'month'), async (count) =>
      count === 1
        ? Response.json({ detail: 'データを読み直せません: s.csv がありません。' }, { status: 400 })
        : Response.json({ view: answeredOf([TIME.id], 'v2', null), changes: [] }),
    )
    const button = await screen.findByRole('button', { name: 'データを読み直す' })
    expect(bodies).toEqual([])
    fireEvent.click(button)
    expect(
      await screen.findByText('データを読み直せません: s.csv がありません。'),
    ).toBeInTheDocument()
    // 読めなかったら, 答えと合わない所の「直す」を出したままにする
    expect(screen.getAllByText(/日ごとの列で読み込んであります。/).length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'データを読み直す' }))
    expect(await screen.findByText(/変わった項目はありません。/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'データを読み直す' })).toBeNull()
  })

  it('読み直しても要るままなら, 同じ読み直しを自動で繰り返さない', async () => {
    const bodies = openPage(PROBLEM, async () =>
      Response.json({ view: answeredOf([TIME.id], 'v2', 'month'), changes: [] }),
    )
    await confirm(TIME.title)
    expect(await screen.findByRole('button', { name: 'データを読み直す' })).toBeInTheDocument()
    await waitFor(() => expect(bodies).toHaveLength(1))
  })

  it.each([
    ['関わらない答えでは繰り返さず, 理由を出したままにする', () => 'month', 1],
    ['関わる答えを直すと読む', (saved: string[]) => saved.join(' '), 2],
  ] as const)('読めなかった読み直しは, 読み方に%s', async (_name, keyOf, count) => {
    const bodies = openPage(
      PROBLEM,
      async () => Response.json({ detail: '歩数が多すぎます。' }, { status: 400 }),
      keyOf,
    )
    await confirm(TIME.title)
    expect(await screen.findByText(/歩数が多すぎます。/)).toBeInTheDocument()
    await confirm(REASON.title)
    await screen.findByText(new RegExp(`「${REASON.title}」を保存しました。`))
    expect(await screen.findByText(/歩数が多すぎます。/)).toBeInTheDocument()
    expect(bodies).toHaveLength(count)
  })
})
