import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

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

const LISTING = { path: '/home/u', parent: '/home', home: '/home/u', entries: [], truncated: false }

/** 一覧と Finder の API を答える (available は使えるか, chosen は対話で選んだ場所) */
function stubFinder(available: boolean, chosen: string | null) {
  const posts: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/finder') && init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)))
        return Promise.resolve(Response.json({ path: chosen }))
      }
      if (url.endsWith('/finder')) return Promise.resolve(Response.json({ available }))
      return Promise.resolve(Response.json(LISTING))
    }),
  )
  return posts
}

function renderPicker(props: { pickDirs?: boolean; pickFiles?: boolean } = {}) {
  const onPick = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PathPicker title="手元のデータを選ぶ" onClose={() => undefined} onPick={onPick} {...props} />
    </QueryClientProvider>,
  )
  return onPick
}

describe('PathPicker の Finder で選ぶ', () => {
  it('使えるときは種類ごとのボタンを出し, 選んだ場所をそのまま使う', async () => {
    const posts = stubFinder(true, '/Users/u/data.csv')
    const onPick = renderPicker()
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ (ファイル)' }))
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('/Users/u/data.csv'))
    expect(posts).toEqual([{ kind: 'file' }])
    expect(screen.getByRole('button', { name: 'Finder で選ぶ (フォルダ)' })).toBeInTheDocument()
  })

  it('1 つの種類だけを選べる対話では「Finder で選ぶ」の 1 つにする', async () => {
    const posts = stubFinder(true, '/Users/u/project')
    const onPick = renderPicker({ pickFiles: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ' }))
    await waitFor(() => expect(onPick).toHaveBeenCalledWith('/Users/u/project'))
    expect(posts).toEqual([{ kind: 'folder' }])
  })

  it('選ばずに閉じたら何もせず, 使えないときはボタンを出さない', async () => {
    stubFinder(true, null)
    const onPick = renderPicker({ pickDirs: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Finder で選ぶ' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Finder で選ぶ' })).toBeEnabled())
    expect(onPick).not.toHaveBeenCalled()
    cleanup()
    stubFinder(false, null)
    renderPicker()
    expect(await screen.findByRole('list', { name: 'フォルダの中身' })).toBeInTheDocument()
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/finder', expect.anything()))
    expect(screen.queryByRole('button', { name: /Finder で選ぶ/ })).toBeNull()
  })
})
