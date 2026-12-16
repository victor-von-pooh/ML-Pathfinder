import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import names from '../../test/names.json'
import { JMA_SHAPE } from '../../test/shapeSample'
import { ShapeDialog } from './ShapeDialog'

/** 開いたダイアログ (showModal は jsdom に無いので足す) */
function open(props: Partial<Parameters<typeof ShapeDialog>[0]> = {}) {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true
  }
  const onSubmit = vi.fn()
  // 欄の名前は /api/names から引くので, 名前の表 (/api/names と同じ中身) を入れておく
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } })
  client.setQueryData(['names'], names)
  render(
    <QueryClientProvider client={client}>
      <ShapeDialog
        fileName="jma.csv"
        shape={JMA_SHAPE}
        current={null}
        fromPart={null}
        changing={false}
        reason={null}
        busy={false}
        error={null}
        onClose={vi.fn()}
        onSubmit={onSubmit}
        {...props}
      />
    </QueryClientProvider>,
  )
  return onSubmit
}

describe('ShapeDialog', () => {
  it('案のまま「この読み方で読む」を押すと, 案の読み方を送る', () => {
    const onSubmit = open()
    expect(screen.getByText(/そのままでは表として読めません/)).toBeInTheDocument()
    // 見えている行は上から数えた番号で選ぶ
    expect(screen.getByRole('combobox', { name: '列の名前の行' })).toHaveDisplayValue(
      /^3 行目：年月日/,
    )
    fireEvent.click(screen.getByRole('button', { name: 'この読み方で読む' }))
    expect(onSubmit).toHaveBeenCalledWith({
      header_row: 2,
      data_start: 4,
      columns: [0, 1],
      names: ['年月日', '降水量の合計(mm)'],
      headers: ['年月日', '降水量の合計(mm)'],
    })
  })

  it('名前を変えて作る列を足すと, 付けた名前で作る列を送る', () => {
    const onSubmit = open()
    fireEvent.change(screen.getByRole('textbox', { name: '2 列目（降水量の合計(mm)）の名前' }), {
      target: { value: 'rain' },
    })
    fireEvent.click(screen.getByRole('button', { name: '作る列を足す' }))
    // 足りない間は読めない
    expect(screen.getByRole('button', { name: 'この読み方で読む' })).toBeDisabled()
    const rule = screen.getByRole('group', { name: '1 番目の作る列' })
    fireEvent.change(rule.querySelector('input[aria-label="作る列の名前"]')!, {
      target: { value: 'umbrella' },
    })
    fireEvent.change(rule.querySelector('select[aria-label="元の列"]')!, {
      target: { value: '1' },
    })
    fireEvent.change(rule.querySelector('input[aria-label="比べる値"]')!, {
      target: { value: '1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'この読み方で読む' }))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        names: ['年月日', 'rain'],
        derive: [{ name: 'umbrella', column: 'rain', compare: '>=', value: '1' }],
      }),
    )
  })

  it('使わない列は, 見ると決めたときだけ並べる', () => {
    open()
    expect(screen.queryByText('3 列目')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('checkbox', { name: '使わない列（2 列）も見る' }))
    expect(screen.getByText('3 列目')).toBeInTheDocument()
    // 先頭の行の表と, 列の表の補足の行の 2 か所
    expect(screen.getAllByText('現象なし情報', { selector: 'td' })).toHaveLength(2)
  })

  it('他の段の読み方で開くと, その段の名前を出す', () => {
    open({
      current: { header_row: 2, columns: [0, 1], names: ['date', 'rain'] },
      fromPart: '1 段目',
    })
    expect(screen.getByText(/「1 段目」の段で決めた読み方を入れてあります/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '2 列目（降水量の合計(mm)）の名前' })).toHaveValue(
      'rain',
    )
  })

  it('読み方を決めずに入れた CSV の読み方を変えるときは, 案で開くと書く', () => {
    open({ changing: true })
    expect(screen.getByText(/アプリが選んだ読み方が入っています/)).toBeInTheDocument()
  })
})
