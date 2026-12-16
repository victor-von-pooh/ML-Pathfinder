import { afterEach, describe, expect, it, vi } from 'vitest'

import { FETCH_FAILED_TEXT } from '../components/common-utils'
import { ApiError, request } from './client'

/** エラーの応答を返す fetch を置き, 投げたエラーを返す */
async function failWith(response: Response): Promise<ApiError> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response),
  )
  try {
    await request('/api/x')
  } catch (error) {
    if (error instanceof ApiError) return error
    throw error
  }
  throw new Error('エラーになりませんでした')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('request のエラーの文 (ML-Studio の R12 の errorText)', () => {
  it('入力の検証のエラー (422) は欄ごとに 1 行にする', async () => {
    const error = await failWith(
      Response.json(
        {
          detail: [
            { loc: ['body', 'path'], msg: '要ります' },
            { loc: ['body', 'ranges', 'cost'], msg: '数ではありません' },
          ],
        },
        { status: 422, statusText: 'Unprocessable Content' },
      ),
    )
    expect(error.status).toBe(422)
    expect(error.message).toBe('path: 要ります\nranges.cost: 数ではありません')
  })

  it('既定の 404 はエンドポイントのエラーとして出し, 画面の文はそのまま出す', async () => {
    const route = await failWith(
      Response.json({ detail: 'Not Found' }, { status: 404, statusText: 'Not Found' }),
    )
    expect(route.message).toBe('API のエンドポイントが見つかりません (404)')
    const conflict = await failWith(
      Response.json({ detail: { message: '直すところが残っています' } }, { status: 409 }),
    )
    expect(conflict.message).toBe('直すところが残っています')
  })

  it('本文が JSON でなければ状態の番号と文を出す', async () => {
    const error = await failWith(new Response('oops', { status: 404, statusText: 'Not Found' }))
    expect(error.message).toBe('404 Not Found')
  })

  it('本文が JSON でない 500 以上の応答は, 英語の状態の文でなく日本語の文にする', async () => {
    const error = await failWith(new Response('oops', { status: 502, statusText: 'Bad Gateway' }))
    expect(error.message).toBe(
      'サーバーから読めない応答が返りました (ステータスコード 502)。' +
        'サーバーを起動した端末に出ているログを確認してください。',
    )
  })

  it('サーバーに接続できないときは, 英語の Failed to fetch でなく日本語の文にする', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    await expect(request('/api/x')).rejects.toThrow(FETCH_FAILED_TEXT)
  })
})
