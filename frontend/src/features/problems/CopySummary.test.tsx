import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { CopySummary } from './CopySummary'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('CopySummary', () => {
  it('筋道の文を 1 行に 1 文でコピーし, コピーしたことを出す', async () => {
    const writeText = vi.fn(() => Promise.resolve())
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    render(<CopySummary sentences={['入力データ: 画像。', '手がかり: 数式。']} />)
    fireEvent.click(screen.getByRole('button', { name: 'コピーする' }))
    expect(await screen.findByRole('button', { name: 'コピーしました' })).toBeInTheDocument()
    expect(writeText).toHaveBeenCalledWith('入力データ: 画像。\n手がかり: 数式。')
  })

  it('コピーできなければ, 文を選んでコピーするよう案内する', async () => {
    vi.stubGlobal('navigator', {})
    render(<CopySummary sentences={['入力データ: 画像。']} />)
    fireEvent.click(screen.getByRole('button', { name: 'コピーする' }))
    expect(
      await screen.findByRole('button', { name: 'コピーできませんでした' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('文を選んで、コピーしてください。')
  })
})
