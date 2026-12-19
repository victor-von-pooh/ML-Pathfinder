import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Info, Problem, ProblemItem, Question } from './api/types'
import { ThemeProvider } from './lib/theme'
import { useTheme } from './lib/themeContext'
import { StageApp, type StageAppProps } from './StageApp'

/** 文の欄に書いて「確定」を押す (確定した答えの欄は, 先に「修正」で開く) */
function confirmText(box: HTMLElement, value: string) {
  const field = within(box.closest<HTMLElement>('[id^="field-"]')!)
  if (box.hasAttribute('readonly')) fireEvent.click(field.getByRole('button', { name: '修正' }))
  fireEvent.change(box, { target: { value } })
  fireEvent.click(field.getByRole('button', { name: '確定' }))
}

/** 1 つの問題の設定 (問いの無い, 作ったばかりの形) */
function problemOf(id: string, name: string): Problem {
  const question: Question = {
    id: 'issue.pain',
    section: 1,
    kind: 'text',
    title: '何に困っていますか',
    help: '',
    required: true,
    choices: [],
    value: null,
    answered: false,
    applies: true,
    multiline: false,
  }
  return {
    id,
    name,
    created_at: null,
    updated_at: null,
    uses_ml: null,
    questions: [question],
    progress: {
      answered: 0,
      required: 0,
      sections: [{ number: 1, title: '課題', answered: 0, required: 0 }],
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
}

const INFO: Info = {
  format_version: 2,
  sections: [{ number: 1, title: '課題' }],
  home: '/Users/alice',
  projects_dir: '/Users/alice/ml-projects',
  splits: [],
  sensitivity_fields: {},
}

const ITEMS: ProblemItem[] = [
  {
    id: 'aaaaaaaaaaaa',
    name: '総菜を作る量',
    updated_at: null,
    uses_ml: null,
    progress: { answered: 0, required: 0, sections: [] },
    errors: 0,
    through: 0,
    left: 0,
    ready: false,
    finished: false,
  },
]

/** API の頭 `/api/problem` の下だけに答える fetch (他の場所を呼べば 404) */
/** answers と remove は答えの保存と消すの応答の状態 (既定は成功) */
function stubApi(status: { answers?: number; remove?: number } = {}) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (!url.startsWith('/api/problem/')) return new Response(null, { status: 404 })
    const path = url.slice('/api/problem'.length)
    if (path === '/info') return Response.json(INFO)
    if (path === '/problems' && method === 'GET') return Response.json(ITEMS)
    if (path === '/problems' && method === 'POST') {
      return Response.json(problemOf('bbbbbbbbbbbb', '新しい課題'))
    }
    if (/\/answers$/.test(path)) {
      if (status.answers) return new Response(null, { status: status.answers })
      return Response.json(problemOf('aaaaaaaaaaaa', '総菜を作る量'))
    }
    if (method === 'DELETE') return new Response(null, { status: status.remove ?? 204 })
    const match = /^\/problems\/(\w+)(\/version)?$/.exec(path)
    if (match?.[2]) return Response.json({ version: 'v1' })
    if (match) {
      const id = match[1] ?? ''
      return Response.json(problemOf(id, id === 'aaaaaaaaaaaa' ? '総菜を作る量' : '新しい課題'))
    }
    return new Response(null, { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

/** ML-Studio に載せたときの形 (パスの頭 `/problem`, API の頭 `/api/problem`) で描く */
function renderStage(props: Partial<StageAppProps> = {}) {
  const onProjectChange = vi.fn()
  const onProjectsChange = vi.fn()
  const onProgressChange = vi.fn()
  const view = render(
    <StageApp
      basename="/problem"
      apiBase="/api/problem"
      project={null}
      onProjectChange={onProjectChange}
      onProjectsChange={onProjectsChange}
      embedded
      onProgressChange={onProgressChange}
      {...props}
    />,
  )
  return { ...view, onProjectChange, onProjectsChange, onProgressChange }
}

beforeEach(() => {
  window.history.replaceState(null, '', '/problem')
  document.documentElement.classList.remove('dark')
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('StageApp', () => {
  it('API を全て apiBase の下に呼び, project が null なら一覧を出す', async () => {
    const fetchMock = stubApi()
    renderStage()
    expect(await screen.findByRole('link', { name: '総菜を作る量' })).toHaveAttribute(
      'href',
      '/problem/problems/aaaaaaaaaaaa',
    )
    const urls = fetchMock.mock.calls.map(([input]) => String(input))
    expect(urls.length).toBeGreaterThan(0)
    for (const url of urls) expect(url.startsWith('/api/problem/')).toBe(true)
  })

  it('project を渡すと, 一覧を経ずにその問題の設定を開き, 同じ値なら通知しない', async () => {
    stubApi()
    const { onProjectChange } = renderStage({ project: 'aaaaaaaaaaaa' })
    expect(await screen.findByRole('heading', { name: '総菜を作る量' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/problem/problems/aaaaaaaaaaaa')
    expect(onProjectChange).not.toHaveBeenCalled()
  })

  it('ML-Studio が project を替えると, その問題の設定を開き直す', async () => {
    stubApi()
    const { rerender, onProjectChange, onProjectsChange } = renderStage({
      project: 'aaaaaaaaaaaa',
    })
    await screen.findByRole('heading', { name: '総菜を作る量' })
    rerender(
      <StageApp
        basename="/problem"
        apiBase="/api/problem"
        project="bbbbbbbbbbbb"
        onProjectChange={onProjectChange}
        onProjectsChange={onProjectsChange}
        embedded
      />,
    )
    expect(await screen.findByRole('heading', { name: '新しい課題' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/problem/problems/bbbbbbbbbbbb')
    expect(onProjectChange).not.toHaveBeenCalled()
  })

  it('作ると一覧の変化と開いた問題の設定を通知する', async () => {
    stubApi()
    const { onProjectChange, onProjectsChange, onProgressChange } = renderStage()
    fireEvent.change(await screen.findByLabelText(/問題の名前/), {
      target: { value: '新しい課題' },
    })
    fireEvent.click(screen.getByRole('button', { name: '作る' }))
    expect(await screen.findByRole('heading', { name: '新しい課題' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/problem/problems/bbbbbbbbbbbb')
    expect(onProjectsChange).toHaveBeenCalledTimes(1)
    expect(onProgressChange).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(onProjectChange).toHaveBeenCalledWith('bbbbbbbbbbbb'))
  })

  it('ML-Studio が project を替えても履歴を増やさない', async () => {
    stubApi()
    const { rerender, onProjectChange, onProjectsChange } = renderStage({ project: 'aaaaaaaaaaaa' })
    await screen.findByRole('heading', { name: '総菜を作る量' })
    const before = window.history.length
    rerender(
      <StageApp
        basename="/problem"
        apiBase="/api/problem"
        project="bbbbbbbbbbbb"
        onProjectChange={onProjectChange}
        onProjectsChange={onProjectsChange}
        embedded
      />,
    )
    await screen.findByRole('heading', { name: '新しい課題' })
    expect(window.history.length).toBe(before)
  })

  describe('onProgressChange', () => {
    /** 開いた問題の設定の答えを書き換えて確定する */
    async function answer() {
      const box = await screen.findByRole('textbox', { name: '何に困っていますか' })
      confirmText(box, '作りすぎ')
    }

    it('答えの保存で呼び, 保存に失敗すれば呼ばない', async () => {
      stubApi()
      const ok = renderStage({ project: 'aaaaaaaaaaaa' })
      await answer()
      await waitFor(() => expect(ok.onProgressChange).toHaveBeenCalledTimes(1))
      cleanup()

      for (const code of [409, 500]) {
        stubApi({ answers: code })
        const ng = renderStage({ project: 'aaaaaaaaaaaa' })
        await answer()
        await screen.findByText(/保存できませんでした/)
        expect(ng.onProgressChange).not.toHaveBeenCalled()
        cleanup()
      }
    })

    it('消すと呼び, 消せなければ呼ばない', async () => {
      vi.stubGlobal('confirm', () => true)
      stubApi()
      // 消すのはたたんだ「調整する」の「…」のメニューの中
      const remove = async () => {
        fireEvent.click(await screen.findByRole('button', { name: /^調整する/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'その他の操作' }))
        fireEvent.click(screen.getByRole('menuitem', { name: 'この問題を消す' }))
      }
      const ok = renderStage({ project: 'aaaaaaaaaaaa' })
      await remove()
      await waitFor(() => expect(ok.onProgressChange).toHaveBeenCalledTimes(1))
      cleanup()

      stubApi({ remove: 500 })
      const ng = renderStage({ project: 'aaaaaaaaaaaa' })
      await remove()
      await screen.findByText(/500/)
      expect(ng.onProgressChange).not.toHaveBeenCalled()
    })
  })

  it('一覧から開くと, 開いた問題の設定を通知する', async () => {
    stubApi()
    const { onProjectChange } = renderStage()
    fireEvent.click(await screen.findByRole('link', { name: '総菜を作る量' }))
    await waitFor(() => expect(onProjectChange).toHaveBeenCalledWith('aaaaaaaaaaaa'))
  })

  it('embedded ではアプリの名前とライトモードとダークモードの切り替えを出さず, 一覧への移動は出す', async () => {
    stubApi()
    renderStage()
    await screen.findByRole('link', { name: '総菜を作る量' })
    expect(screen.queryByText('ML-Pathfinder')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /表示にする/ })).not.toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: '問題の設定' }).length).toBeGreaterThan(0)
  })

  it('読むだけの明暗は html のクラスを書き換えず, ML-Studio の切り替えを読み直す', async () => {
    function Shown() {
      return <p>{useTheme().theme}</p>
    }
    render(
      <ThemeProvider readOnly>
        <Shown />
      </ThemeProvider>,
    )
    expect(screen.getByText('light')).toBeInTheDocument()
    expect(document.documentElement.classList.contains('dark')).toBe(false)
    document.documentElement.classList.add('dark')
    expect(await screen.findByText('dark')).toBeInTheDocument()
  })

  it('単独では名前とライトモードとダークモードの切り替えを出し, 開いた URL のまま描く', async () => {
    stubApi()
    window.history.replaceState(null, '', '/problems/aaaaaaaaaaaa')
    render(
      <StageApp
        basename=""
        apiBase="/api/problem"
        project={null}
        onProjectChange={() => {}}
        onProjectsChange={() => {}}
        embedded={false}
      />,
    )
    expect(await screen.findByRole('heading', { name: '総菜を作る量' })).toBeInTheDocument()
    expect(window.location.pathname).toBe('/problems/aaaaaaaaaaaa')
    expect(screen.getAllByText('ML-Pathfinder').length).toBeGreaterThan(0)
    fireEvent.click(screen.getAllByRole('button', { name: 'ダークモードにする' })[0]!)
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })
})
