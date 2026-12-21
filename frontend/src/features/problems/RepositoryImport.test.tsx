import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { RepositoryImport } from './RepositoryImport'

beforeAll(() => {
  // jsdom の dialog は showModal を持たない
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 選ぶダイアログが開くフォルダ (リポジトリ) */
const LISTING = {
  path: '/home/u/repo',
  parent: '/home/u',
  home: '/home/u',
  entries: [],
  truncated: false,
}

/** 読めるファイルと読めないファイル */
const ITEMS = [
  {
    file: 'broken.yml',
    path: '/home/u/repo/ml-studio/broken.yml',
    name: null,
    error: 'broken.yml の 2 行目 1 列目が YAML の書き方に合いません。',
  },
  {
    file: 'umbrella.yaml',
    path: '/home/u/repo/ml-studio/umbrella.yaml',
    name: '傘を持っていくか',
    error: null,
  },
]

/** 一覧と作る API の答え方 (exists は ml-studio があるか, 400 を返すときはその理由) */
interface Answers {
  exists?: boolean
  listingError?: string
  createError?: string
}

/** 一覧と作る API を答える (items は ml-studio の中身, errors は読めなかったデータ). 送った本文を返す */
function stubApi(items: unknown[], errors: string[] = [], answers: Answers = {}) {
  const { exists = true, listingError, createError } = answers
  const sent: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/finder')) return Promise.resolve(Response.json({ available: false }))
      if (url.includes('/repository?path=')) {
        if (listingError) {
          return Promise.resolve(Response.json({ detail: listingError }, { status: 400 }))
        }
        return Promise.resolve(
          Response.json({ path: LISTING.path, folder: `${LISTING.path}/ml-studio`, exists, items }),
        )
      }
      if (url.endsWith('/problems/repository')) {
        sent.push(JSON.parse(String(init?.body)))
        if (createError) {
          return Promise.resolve(Response.json({ detail: createError }, { status: 400 }))
        }
        return Promise.resolve(
          Response.json({ id: 'a'.repeat(12), name: '傘を持っていくか', data_errors: errors }),
        )
      }
      return Promise.resolve(Response.json(LISTING))
    }),
  )
  return sent
}

/** 欄を出して, 選ぶダイアログでリポジトリのフォルダを選ぶ. 作った通知と開く通知を返す */
async function pickRepository() {
  const onCreated = vi.fn()
  const onOpen = vi.fn()
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <RepositoryImport onCreated={onCreated} onOpen={onOpen} />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByRole('button', { name: 'リポジトリを選ぶ' }))
  fireEvent.click(await screen.findByRole('button', { name: 'このフォルダを選ぶ' }))
  fireEvent.click(screen.getByRole('button', { name: '選ぶ' }))
  return { onCreated, onOpen }
}

describe('RepositoryImport', () => {
  it('ml-studio の問題のファイルを並べ, 読めないファイルは理由を出し, 選ぶと問題を作って開く', async () => {
    const sent = stubApi(ITEMS)
    const { onCreated, onOpen } = await pickRepository()
    const list = await screen.findByRole('list', { name: '問題のファイル' })
    const [broken, umbrella] = within(list).getAllByRole('listitem') as [HTMLElement, HTMLElement]
    expect(broken).toHaveTextContent('broken.yml')
    expect(broken).toHaveTextContent('2 行目 1 列目が YAML の書き方に合いません')
    expect(within(broken).queryByRole('button')).toBeNull()
    fireEvent.click(within(umbrella).getByRole('button', { name: /この問題を作る/ }))
    await waitFor(() => expect(onOpen).toHaveBeenCalledTimes(1))
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(sent).toEqual([{ path: '/home/u/repo', file: 'umbrella.yaml' }])
  })

  it('ml-studio が無ければ, 置き場所と書き方の手引きを案内する', async () => {
    stubApi([], [], { exists: false })
    await pickRepository()
    expect(await screen.findByText(/ml-studio フォルダがありません/)).toBeInTheDocument()
    expect(screen.getByText(/リポジトリの直下に ml-studio フォルダを作り/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'ML-Studio の手引き' })).toHaveAttribute(
      'href',
      expect.stringContaining('docs/REPOSITORY.md'),
    )
    expect(screen.getByRole('button', { name: 'フォルダを選び直す' })).toBeInTheDocument()
  })

  it('ml-studio が空なら, ファイルが無いことを伝える', async () => {
    stubApi([])
    await pickRepository()
    expect(
      await screen.findByText(/問題のファイル（.yaml か .yml）がありません/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/ml-studio フォルダを作り/)).toBeNull()
    expect(screen.getByRole('link', { name: 'ML-Studio の手引き' })).toBeInTheDocument()
  })

  it('一覧を読めなければ, 理由を出す', async () => {
    stubApi([], [], { listingError: '/home/u/repo が見つかりません。' })
    await pickRepository()
    expect(await screen.findByText(/が見つかりません/)).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: '問題のファイル' })).toBeNull()
  })

  it('作れなければ, 理由を出して開かない', async () => {
    stubApi(ITEMS.slice(1), [], {
      createError: '問題の形が崩れていて取り込めません (ml は項目の辞書にしてください)。',
    })
    const { onCreated, onOpen } = await pickRepository()
    fireEvent.click(await screen.findByRole('button', { name: /この問題を作る/ }))
    expect(await screen.findByText(/問題の形が崩れていて取り込めません/)).toBeInTheDocument()
    expect(onCreated).not.toHaveBeenCalled()
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('書いてあったデータを読めなければ, 作った通知をしてから理由を見せ, 押してから開く', async () => {
    stubApi(ITEMS.slice(1), [
      '/home/u/repo/data/none.csv を読めなかったので、データは入れていません。',
    ])
    const { onCreated, onOpen } = await pickRepository()
    fireEvent.click(await screen.findByRole('button', { name: /この問題を作る/ }))
    expect(await screen.findByText(/データは入れていません/)).toBeInTheDocument()
    // 作れた時点で ML-Studio に通知し, 移るのは「問題を開く」を押してから
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '問題を開く' }))
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})
