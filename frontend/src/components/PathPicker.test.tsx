import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { PickedCheck } from '../lib/dataCheck'
import { PathPicker } from './PathPicker'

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

const LISTING = {
  path: '/home/u',
  parent: '/home',
  home: '/home/u',
  entries: [{ name: 'a.csv', path: '/home/u/a.csv', is_dir: false, size: 1 }],
  truncated: false,
}

/**
 * 一覧と Finder の API を答える (available は使えるか, answer は POST の応答). 送った POST の
 * 中身と DELETE の数を返す
 */
function stubFinder(available: boolean, answer: () => Promise<Response>) {
  const sent = { posts: [] as unknown[], deletes: 0 }
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/finder') && init?.method === 'POST') {
        sent.posts.push(JSON.parse(String(init.body)))
        return answer()
      }
      if (url.endsWith('/finder') && init?.method === 'DELETE') {
        sent.deletes += 1
        return Promise.resolve(Response.json({ stopped: true }))
      }
      if (url.endsWith('/finder')) return Promise.resolve(Response.json({ available }))
      return Promise.resolve(Response.json(LISTING))
    }),
  )
  return sent
}

/** 選んだ場所を返す POST の応答 */
const chosen = (path: string | null) => () => Promise.resolve(Response.json({ path }))

/** 返すまで待たせる POST の応答 (finish で返す) */
function held() {
  let finish: (path: string | null) => void = () => undefined
  const answer = () =>
    new Promise<Response>((resolve) => {
      finish = (path) => resolve(Response.json({ path }))
    })
  return { answer, finish: (path: string | null) => finish(path) }
}

function renderPicker(props: { pickDirs?: boolean; pickFiles?: boolean } = {}) {
  const onPick = vi.fn()
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <PathPicker title="手元のデータを選ぶ" onClose={() => undefined} onPick={onPick} {...props} />
    </QueryClientProvider>,
  )
  return { onPick, ...view }
}

describe('PathPicker の上の行', () => {
  it('「上へ」と「ホーム」は文字を折り返さず縮めない (狭い幅でも 1 文字ずつ折り返さない)', async () => {
    stubFinder(false, chosen(null))
    renderPicker()
    for (const name of ['上へ', 'ホーム']) {
      const button = await screen.findByRole('button', { name })
      expect(button.className).toContain('whitespace-nowrap')
      expect(button.className).toContain('shrink-0')
    }
  })
})

describe('PathPicker の Finder で選ぶ', () => {
  it('使えるときは種類ごとのボタンを出し, 選んだ場所をそのまま使う', async () => {
    const sent = stubFinder(true, chosen('/Users/u/data.csv'))
    const { onPick } = renderPicker()
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ (ファイル)' }))
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('/Users/u/data.csv'))
    expect(sent.posts).toEqual([{ kind: 'file' }])
    expect(screen.getByRole('button', { name: 'Finder で選ぶ (フォルダ)' })).toBeInTheDocument()
  })

  it('1 つの種類だけを選べるダイアログでは「Finder で選ぶ」の 1 つにする', async () => {
    const sent = stubFinder(true, chosen('/Users/u/project'))
    const { onPick } = renderPicker({ pickFiles: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ' }))
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('/Users/u/project'))
    expect(sent.posts).toEqual([{ kind: 'folder' }])
  })

  it('待っている間は文と「やめる」を出し, ボタンは focus を残して押せず, 一覧の「選ぶ」も止める', async () => {
    const pending = held()
    const sent = stubFinder(true, pending.answer)
    const { onPick } = renderPicker({ pickDirs: false })
    const button = await screen.findByRole('button', { name: 'Finder で選ぶ' })
    button.focus()
    fireEvent.click(button)
    expect(
      await screen.findByText('Finder のダイアログが開いています。選ぶか閉じてください。'),
    ).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toBeEnabled()
    expect(document.activeElement).toBe(button)
    fireEvent.click(button)
    expect(sent.posts).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: /a\.csv/ }))
    expect(screen.getByRole('button', { name: '選ぶ' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    await waitFor(() => expect(sent.deletes).toBe(1))
    await act(async () => pending.finish(null))
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'))
    expect(onPick).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: '選ぶ' })).toBeEnabled()
  })

  it('待っている間にダイアログを閉じると Finder も閉じ, 後で返った場所は使わない', async () => {
    const pending = held()
    const sent = stubFinder(true, pending.answer)
    const { onPick, unmount } = renderPicker({ pickDirs: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ' }))
    await screen.findByText('Finder のダイアログが開いています。選ぶか閉じてください。')
    unmount()
    expect(sent.deletes).toBe(1)
    await act(async () => pending.finish('/Users/u/late.csv'))
    expect(onPick).not.toHaveBeenCalled()
  })

  it.each([
    [409, 'Finder のダイアログがもう開いています'],
    [504, '時間内に選ばれなかったので, Finder のダイアログを閉じました'],
    [400, 'Finder のダイアログを開けません. 一覧かパスで選んでください'],
  ])('%i のエラーは文をそのまま出す', async (status, detail) => {
    stubFinder(true, () => Promise.resolve(Response.json({ detail }, { status })))
    const { onPick } = renderPicker({ pickDirs: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ' }))
    expect(await screen.findByText(detail)).toBeInTheDocument()
    expect(onPick).not.toHaveBeenCalled()
  })

  it('選ばずに閉じたら何もせず, 使えないときはボタンを出さない', async () => {
    stubFinder(true, chosen(null))
    const { onPick } = renderPicker({ pickDirs: false })
    const button = await screen.findByRole('button', { name: 'Finder で選ぶ' })
    fireEvent.click(button)
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'))
    expect(onPick).not.toHaveBeenCalled()
    cleanup()
    stubFinder(false, chosen(null))
    renderPicker()
    expect(await screen.findByRole('list', { name: 'フォルダの中身' })).toBeInTheDocument()
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/finder', expect.anything()))
    expect(screen.queryByRole('button', { name: /Finder で選ぶ/ })).toBeNull()
  })
})

describe('PathPicker の選んだ場所の確認', () => {
  function renderChecked(checkPicked: (path: string) => Promise<PickedCheck>) {
    const onPick = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <PathPicker
          title="手元のデータを選ぶ"
          onClose={() => undefined}
          onPick={onPick}
          checkPicked={checkPicked}
        />
      </QueryClientProvider>,
    )
    return { onPick }
  }

  it('読めない場所は理由を出し, 「選ぶ」を押せない', async () => {
    stubFinder(false, chosen(null))
    const reason =
      'a.csv のデータは 0 行です (見出しの行しかありません)。データの行を足してから選んでください。'
    const { onPick } = renderChecked(() =>
      Promise.resolve({ blocked: true, messages: [{ tone: 'error', text: reason }] }),
    )
    fireEvent.click(await screen.findByText('a.csv'))
    expect(await screen.findByText(reason)).toBeTruthy()
    const pick = screen.getByRole('button', { name: '選ぶ' }) as HTMLButtonElement
    expect(pick.disabled).toBe(true)
    fireEvent.click(pick)
    expect(onPick).not.toHaveBeenCalled()
  })

  it('読める場所は通知と目安を出し, 「選ぶ」で選べる', async () => {
    stubFinder(false, chosen(null))
    const { onPick } = renderChecked(() =>
      Promise.resolve({
        blocked: false,
        messages: [{ tone: 'info', text: '入れるのに 1〜5 分ほどかかります。' }],
      }),
    )
    fireEvent.click(await screen.findByText('a.csv'))
    expect(await screen.findByText('入れるのに 1〜5 分ほどかかります。')).toBeTruthy()
    const pick = screen.getByRole('button', { name: '選ぶ' }) as HTMLButtonElement
    await waitFor(() => expect(pick.disabled).toBe(false))
    fireEvent.click(pick)
    expect(onPick).toHaveBeenCalledWith('/home/u/a.csv')
  })

  it('Finder で選んだ場所も, すぐには選ばず確認を出す', async () => {
    stubFinder(true, chosen('/Users/u/images.zip'))
    const reason =
      'images.zip は圧縮ファイルなので読めません。展開して、できたフォルダを選んでください。'
    const { onPick } = renderChecked(() =>
      Promise.resolve({ blocked: true, messages: [{ tone: 'error', text: reason }] }),
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ (ファイル)' }))
    expect(await screen.findByText(reason)).toBeTruthy()
    expect(onPick).not.toHaveBeenCalled()
  })
})

describe('PathPicker のこのフォルダを選ぶ', () => {
  it('移った先の一覧が届くまでは押せず, 届いたら移った先のフォルダを選ぶ', async () => {
    // 下のフォルダの一覧は finish まで返さない
    let finish: () => void = () => undefined
    const sub = { ...LISTING, path: '/home/u/sub', parent: '/home/u', entries: [] }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = decodeURIComponent(String(input))
        if (url.endsWith('/finder')) return Promise.resolve(Response.json({ available: false }))
        if (url.includes('/home/u/sub'))
          return new Promise<Response>((resolve) => {
            finish = () => resolve(Response.json(sub))
          })
        return Promise.resolve(
          Response.json({
            ...LISTING,
            entries: [{ name: 'sub', path: '/home/u/sub', is_dir: true, size: 0 }],
          }),
        )
      }),
    )
    const { onPick } = renderPicker({ pickDirs: true })
    fireEvent.click(await screen.findByRole('button', { name: 'sub を開く' }))
    const here = screen.getByRole('button', { name: 'このフォルダを選ぶ' }) as HTMLButtonElement
    await waitFor(() => expect(here.disabled).toBe(true))
    act(() => finish())
    await waitFor(() => expect(here.disabled).toBe(false))
    fireEvent.click(here)
    fireEvent.click(screen.getByRole('button', { name: '選ぶ' }))
    expect(onPick).toHaveBeenCalledWith('/home/u/sub')
  })

  it('「移動」で打った場所を調べている間も押せない', async () => {
    // 打った場所の最初の問い合わせだけを finish まで待たせる
    let finish: () => void = () => undefined
    let held = false
    const sub = { ...LISTING, path: '/home/u/sub', parent: '/home/u', entries: [] }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = decodeURIComponent(String(input))
        if (url.endsWith('/finder')) return Promise.resolve(Response.json({ available: false }))
        if (url.includes('/home/u/sub')) {
          if (held) return Promise.resolve(Response.json(sub))
          held = true
          return new Promise<Response>((resolve) => {
            finish = () => resolve(Response.json(sub))
          })
        }
        return Promise.resolve(Response.json(LISTING))
      }),
    )
    const { onPick } = renderPicker({ pickDirs: true })
    const here = (await screen.findByRole('button', {
      name: 'このフォルダを選ぶ',
    })) as HTMLButtonElement
    await waitFor(() => expect(here.disabled).toBe(false))
    fireEvent.change(screen.getByLabelText('パス'), { target: { value: '/home/u/sub' } })
    fireEvent.click(screen.getByRole('button', { name: '移動' }))
    await waitFor(() => expect(here.disabled).toBe(true))
    act(() => finish())
    await waitFor(() => expect(here.disabled).toBe(false))
    await waitFor(() => expect(screen.getAllByText('/home/u/sub').length).toBeGreaterThan(0))
    fireEvent.click(here)
    fireEvent.click(screen.getByRole('button', { name: '選ぶ' }))
    expect(onPick).toHaveBeenCalledWith('/home/u/sub')
  })
})
