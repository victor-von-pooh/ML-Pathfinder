import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FormSupport, Problem } from '../../api/types'
import { ROBOT, supportOf } from '../../test/supportSample'
import { PartsPanel } from './PartsPanel'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 段が 1 つの問題 (役割に答えてある) */
const PROBLEM = {
  id: 'aaaaaaaaaaaa',
  questions: [{ id: 'ml.parts.0.role', value: 'group' }],
  parts: [],
} as unknown as Problem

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
  it('どの役割の段の後ろにも、名前を書いて段を足せる', () => {
    renderPanel(PROBLEM)
    expect(screen.getByRole('button', { name: '段を足す' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('足す段の名前'), { target: { value: '生徒' } })
    expect(screen.getByRole('button', { name: '段を足す' })).toBeEnabled()
  })

  it('合うテンプレートの無い段には、書き出すボタンの代わりに書き出さないと出す', () => {
    const part = (index: number, name: string, own: boolean, support?: FormSupport) => ({
      index,
      name,
      own,
      support,
      exportable: !own,
      export_error: null,
      project: null,
    })
    renderPanel({
      ...PROBLEM,
      parts: [
        part(0, '潜在空間', true, ROBOT),
        part(1, '分類', false),
        part(2, '予測', true, supportOf('ready')),
      ],
    } as unknown as Problem)
    expect(screen.getByText('合うテンプレートが無いので')).toBeInTheDocument()
    // 合うテンプレートがあるのに選ばなかった段では, 合うテンプレートが無いとは言わない
    expect(screen.getByText('「合うテンプレートは無い」を選んだので')).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: '書き出す' })).toHaveLength(1)
  })

  it('最初の問いにも役割にも答えていなければ、答えると足せる問いの名前を出す', () => {
    renderPanel({
      ...PROBLEM,
      questions: [{ id: 'ml.parts.0.keeps', title: '何が手元に残りますか', value: null }],
    } as unknown as Problem)
    expect(screen.getByText('「何が手元に残りますか」に答えると、段を足せます。')).toBeVisible()
    expect(screen.queryByRole('button', { name: '段を足す' })).toBeNull()
  })

  it('足せるときは名前の欄と足すボタンを出す', () => {
    renderPanel(PROBLEM)
    expect(screen.getByLabelText('足す段の名前')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '段を足す' })).toBeInTheDocument()
  })
})
