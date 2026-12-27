import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { RereadNote } from './RereadNote'

afterEach(cleanup)

const IDLE = {
  reading: false,
  changes: null,
  error: null,
  stale: false,
  onRead: () => {},
  onClose: () => {},
}

describe('RereadNote', () => {
  it('読み直しが要らなければ何も出さない', () => {
    render(<RereadNote {...IDLE} />)
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })

  it('読み直している途中は, ボタンを出さずに続けて答えられると伝える', () => {
    render(<RereadNote {...IDLE} reading stale />)
    expect(screen.getByRole('status')).toHaveTextContent('入れたデータを読み直しています。')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('変わった項目が 1 つなら文を出し, 2 つ以上なら数だけを出して, 押すと並べる', () => {
    const changes = ['時刻の間隔: 1 日 → 31 日', 'データの読み方: 表 → 数値の配列']
    const { rerender } = render(<RereadNote {...IDLE} changes={changes.slice(0, 1)} />)
    expect(screen.getByText('時刻の間隔: 1 日 → 31 日')).toBeVisible()
    rerender(<RereadNote {...IDLE} changes={changes} />)
    expect(screen.getByText(changes[1]!)).not.toBeVisible()
    fireEvent.click(screen.getByText(/2 件の項目が変わりました。/))
    expect(screen.getByText(changes[1]!)).toBeVisible()
    const onClose = vi.fn()
    rerender(<RereadNote {...IDLE} changes={[]} onClose={onClose} />)
    expect(screen.getByRole('status')).toHaveTextContent('変わった項目はありません。')
    fireEvent.click(screen.getByRole('button', { name: '閉じる' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('読み直せなかったときと, 読み直していない問題を開いたときは, ボタンで読み直せる', () => {
    const onRead = vi.fn()
    const { rerender } = render(<RereadNote {...IDLE} stale onRead={onRead} />)
    expect(screen.getByRole('status')).toHaveTextContent('自分で変えた答えは残ります。')
    rerender(
      <RereadNote
        {...IDLE}
        stale
        error="データを読み直せません: sales.csv がありません。"
        onRead={onRead}
      />,
    )
    expect(screen.getByText('データを読み直せません: sales.csv がありません。')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'データを読み直す' }))
    expect(onRead).toHaveBeenCalledOnce()
  })
})
