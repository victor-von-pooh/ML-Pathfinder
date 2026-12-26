import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Problem } from '../../api/types'
import { PartsPanel } from './PartsPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 段が 1 つの問題 (役割に答えてある) */
function problemOf(reason: string | null): Problem {
  return {
    id: 'aaaaaaaaaaaa',
    questions: [{ id: 'ml.parts.0.role', value: 'group' }],
    parts: [],
    add_part_error: reason,
  } as unknown as Problem
}

/** 段の欄を出す (info の問い合わせは空の応答) */
function renderPanel(problem: Problem) {
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(Response.json({}))),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PartsPanel
        problem={problem}
        selected={0}
        onSelect={() => undefined}
        onSaved={() => undefined}
        onExport={() => undefined}
      />
    </QueryClientProvider>,
  )
}

describe('PartsPanel', () => {
  it('段を足せないときは、足すボタンの代わりに理由を出す', () => {
    const reason =
      '役割が「クラスタリング」なので、後ろに段を足せません。段を足すと今の段が前の段になりますが、前の段にできるのは表の列を予測する段だけです。足したいときは、役割を「予測する」に変えてください。'
    renderPanel(problemOf(reason))
    expect(screen.getByText(reason)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '段を足す' })).toBeNull()
    expect(screen.queryByLabelText('足す段の名前')).toBeNull()
  })

  it('合う雛形の無い段には、書き出すボタンの代わりに書き出さないと出す', () => {
    const part = (index: number, name: string, own: boolean) => ({
      index,
      name,
      own,
      exportable: !own,
      export_error: null,
      project: null,
    })
    renderPanel({
      ...problemOf(null),
      parts: [part(0, '潜在空間', true), part(1, '分類', false)],
    } as unknown as Problem)
    expect(screen.getByText('合う雛形が無いので書き出さない')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '書き出す' })).toHaveLength(1)
  })

  it('最初の問いにも役割にも答えていなければ、答えると足せる問いの名前を出す', () => {
    renderPanel({
      ...problemOf(null),
      questions: [{ id: 'ml.parts.0.keeps', title: '何が手元に残りますか', value: null }],
    } as unknown as Problem)
    expect(screen.getByText('「何が手元に残りますか」に答えると、段を足せます。')).toBeVisible()
    expect(screen.queryByRole('button', { name: '段を足す' })).toBeNull()
  })

  it('足せるときは名前の欄と足すボタンを出す', () => {
    renderPanel(problemOf(null))
    expect(screen.getByLabelText('足す段の名前')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '段を足す' })).toBeInTheDocument()
  })
})
