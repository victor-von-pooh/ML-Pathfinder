import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import names from '../../test/names.json'
import { GraphDialog } from './GraphDialog'

/** 開いたダイアログ (showModal は jsdom に無いので足す) */
function open(current: Record<string, unknown> | null = null) {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true
  }
  const onSubmit = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(['names'], names)
  render(
    <QueryClientProvider client={client}>
      <GraphDialog
        fileName="pipes"
        tables={{ 'pipes.csv': ['区画', '上流', '下流'], 'points.csv': ['区画', '継ぎ目'] }}
        current={current}
        reason={null}
        busy={false}
        error={null}
        onClose={vi.fn()}
        onSubmit={onSubmit}
      />
    </QueryClientProvider>,
  )
  return onSubmit
}

const select = (name: string, value: string) =>
  fireEvent.change(screen.getByRole('combobox', { name }), { target: { value } })

describe('GraphDialog', () => {
  it('選んだ列だけを送る', () => {
    const onSubmit = open()
    select('辺の始まりの列', '上流')
    select('辺の終わりの列', '下流')
    fireEvent.click(screen.getByRole('button', { name: 'この列で読む' }))
    expect(onSubmit).toHaveBeenCalledWith({ from_column: '上流', to_column: '下流' })
  })

  it('辺の両端の片方だけや, 同じ列の 2 回は送れない', () => {
    open()
    select('辺の始まりの列', '上流')
    expect(screen.getByRole('button', { name: 'この列で読む' })).toBeDisabled()
    select('辺の終わりの列', '上流')
    expect(screen.getByRole('status')).toHaveTextContent('違う列を選んでください')
    expect(screen.getByRole('button', { name: 'この列で読む' })).toBeDisabled()
  })

  it('今の読み方を初めの値にして, 「自動で決める」に戻した欄は外す', () => {
    const onSubmit = open({ graph_column: '区画', node_column: '継ぎ目' })
    expect(screen.getByRole('combobox', { name: 'グラフの番号の列' })).toHaveValue('区画')
    select('頂点の名前の列', '')
    fireEvent.click(screen.getByRole('button', { name: 'この列で読む' }))
    expect(onSubmit).toHaveBeenCalledWith({ graph_column: '区画' })
  })
})
