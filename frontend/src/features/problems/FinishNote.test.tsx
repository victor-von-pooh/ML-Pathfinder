import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Problem, ProblemPart } from '../../api/types'
import type { ExportAction } from './exportAndGo'
import { FinishNote } from './FinishNote'

afterEach(cleanup)

/** 機械学習を使い, 全ての問いに答えた問題 (段は 1 つ) */
const PROBLEM = {
  id: 'aaaaaaaaaaaa',
  name: '総菜を作る量',
  uses_ml: true,
  finished: false,
  exportable: true,
  export_error: null,
  parts: [],
} as unknown as Problem

/** ML-Studio の下の主なボタンの動き */
function goOf(state: 'none' | 'done' | 'stale'): ExportAction {
  return {
    label:
      state === 'done'
        ? 'データの分析の段階へ'
        : state === 'stale'
          ? '書き出し直す'
          : '書き出して次の段階へ',
    run: () => undefined,
    busy: false,
    stage: 'data',
    writes: state === 'none',
    path: '/tmp/p',
    choose: state !== 'stale',
  }
}

function show(props: Partial<Parameters<typeof FinishNote>[0]> = {}) {
  const onJump = vi.fn()
  const onExport = vi.fn()
  render(
    <MemoryRouter>
      <FinishNote
        problem={PROBLEM}
        pending={null}
        errorCount={0}
        openErrorCount={0}
        firstError={null}
        go={null}
        onJump={onJump}
        onExport={onExport}
        {...props}
      />
    </MemoryRouter>,
  )
  return { onJump, onExport }
}

describe('FinishNote', () => {
  it('ML-Studio の下でまだ書き出していなければ, 次の段階の名前を添えて書き出すボタンを出す', () => {
    const { onExport } = show({ go: goOf('none') })
    expect(
      screen.getByText(
        '全ての問いに答えました。これで学習のプロジェクトを書き出せます。書き出した後はデータの分析の段階へ進めます。',
      ),
    ).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(onExport).toHaveBeenCalledWith(true)
  })

  it('直すところが残っていても書き出せるときは, 書き出すときに一覧を見られると出す', () => {
    show({ openErrorCount: 2, errorCount: 2, firstError: 'issue.pain' })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 2 件残っているので、書き出すときに一覧を見て、続けるかを選べます。',
    )
    expect(screen.getByRole('button', { name: '書き出す' })).toBeEnabled()
  })

  it('書き出し済みで新しければ, ボタンを重ねずに主なボタンを案内する', () => {
    show({ go: goOf('done') })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答え、学習のプロジェクトも書き出し済みです。上の「データの分析の段階へ」で次の段階へ進めます。',
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('書き出した後に答えが変わっていれば, 書き出し直せると出してダイアログを開く', () => {
    const { onExport } = show({ go: goOf('stale') })
    expect(screen.getByRole('group')).toHaveTextContent(
      '書き出し直すと後続の段階が新しい答えを使えます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(onExport).toHaveBeenCalledWith(true)
  })

  it('雛形を組めず直すところが残れば, 直すところへ移るボタンを出す', () => {
    const { onJump } = show({
      problem: { ...PROBLEM, exportable: false },
      errorCount: 1,
      firstError: 'issue.kpi.name',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えましたが、直すところが 1 件残っています。直すと、学習のプロジェクトを書き出せます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '直すところへ' }))
    expect(onJump).toHaveBeenCalledWith('issue.kpi.name')
  })

  it('雛形を組めない理由だけが残れば, 理由の文を出してボタンは出さない', () => {
    show({ problem: { ...PROBLEM, exportable: false, export_error: 'この型はまだ書き出せません' } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えましたが、まだ書き出せません。この型はまだ書き出せません。',
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('段に分けた問題は, 段ごとに書き出すボタンを出す', () => {
    const parts = [
      { index: 0, name: '天気', exportable: true, export_error: null },
      { index: 1, name: '傘', exportable: false, export_error: '答えがそろっていません' },
    ] as unknown as ProblemPart[]
    const { onExport } = show({ problem: { ...PROBLEM, exportable: false, parts } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '学習のプロジェクトは段ごとに書き出します。',
    )
    fireEvent.click(screen.getByRole('button', { name: '「天気」の段を書き出す' }))
    expect(onExport).toHaveBeenCalledWith(0)
    expect(screen.getByRole('button', { name: '「傘」の段を書き出す' })).toBeDisabled()
  })

  it('機械学習を使わないで直すところが残れば, 直すと終えられると出す', () => {
    show({
      problem: { ...PROBLEM, uses_ml: false, exportable: false },
      errorCount: 1,
      firstError: 'issue.pain',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '問いは全て済みましたが、直すところが 1 件残っています。直すと、問題の設定を終えられます。',
    )
    expect(screen.getByRole('button', { name: '直すところへ' })).toBeInTheDocument()
  })
})
