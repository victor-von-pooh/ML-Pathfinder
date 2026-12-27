import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Problem, ProblemPart } from '../../api/types'
import { DEFECT, ROBOT, supportOf } from '../../test/supportSample'
import type { ExportAction } from './exportAndGo'
import { FinishNote } from './FinishNote'

afterEach(cleanup)

/** 機械学習を使い, 全ての問いに答えた問題 (段は 1 つ) */
const PROBLEM = {
  id: 'aaaaaaaaaaaa',
  progress: { answered: 0, required: 0, sections: [{ number: 5, title: '作るもの' }] },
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
  const onSection = vi.fn()
  const onSupport = vi.fn()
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
        onSection={onSection}
        onSupport={onSupport}
        onExport={onExport}
        {...props}
      />
    </MemoryRouter>,
  )
  return { onJump, onSection, onSupport, onExport }
}

describe('FinishNote', () => {
  it('ML-Studio の下でまだ書き出していなければ, 次の段階の名前を添えて書き出すボタンを出す', () => {
    const { onExport } = show({ go: goOf('none') })
    expect(
      screen.getByText(
        '全ての問いに答えました。これで学習のプロジェクトを書き出せます。書き出した後はデータの分析の段階へ進めます。',
      ),
    ).toBeInTheDocument()
    // 要点の欄のボタンと並ぶので, 緑 (主なボタン) にしない
    expect(screen.getByRole('button', { name: '書き出す' }).className).not.toContain(
      'bg-primary-bg',
    )
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(onExport).toHaveBeenCalledWith(true)
  })

  it('直すところが残っていても書き出せるときは, 書き出すときに一覧を見られると出す', () => {
    show({ openErrorCount: 2, errorCount: 2, firstError: 'issue.pain' })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 2 件残っています。書き出すときに一覧が出るので、直さずに書き出すかを選べます。',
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

  it('書き出し済みで直すところが残れば, 数と直すところへ移るボタンを出す', () => {
    const { onJump } = show({ go: goOf('done'), errorCount: 1, firstError: 'issue.pain' })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答え、学習のプロジェクトも書き出し済みです。直すところが 1 件残っています。上の「データの分析の段階へ」で次の段階へ進めます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '直すところへ' }))
    expect(onJump).toHaveBeenCalledWith('issue.pain')
  })

  it('書き出した後に答えが変わっていれば, 書き出し直せると出してダイアログを開く', () => {
    const { onExport } = show({ go: goOf('stale') })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えました。書き出した後で答えが変わっています。書き出し直すと、後続の段階が新しい答えを使えます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '書き出し直す' }))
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

  it('直すところが問いに結べなければ, 確認の欄から開くよう案内する', () => {
    show({ problem: { ...PROBLEM, exportable: false }, errorCount: 1, firstError: null })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 1 件残っています。直すと、学習のプロジェクトを書き出せます。直すところは、確認の欄の一覧から開けます。',
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('雛形を組めない理由だけが残れば, 理由の文と, 答えを見直す 5 の節へ移るボタンを出す', () => {
    const { onSection } = show({
      problem: { ...PROBLEM, exportable: false, export_error: 'この型はまだ書き出せません' },
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えましたが、まだ書き出せません。この型はまだ書き出せません。書き出せる形にするには、5 の「作るもの」の節で、雛形や作り方などの答えを見直します。',
    )
    fireEvent.click(screen.getByRole('button', { name: '「作るもの」の節へ' }))
    expect(onSection).toHaveBeenCalledWith(5)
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
    // 押せない段の理由は, ボタンの下に文で出す
    const blocked = screen.getByRole('button', { name: '「傘」の段を書き出す' })
    expect(blocked).toBeDisabled()
    expect(blocked).toHaveAccessibleDescription(
      '「傘」の段は、まだ書き出せません。答えがそろっていません。',
    )
    expect(screen.getByRole('listitem')).toBeVisible()
  })

  it('段に分けた問題で直すところが残れば, 段のボタンの前に数と直すところへ移るボタンを出す', () => {
    const parts = [
      { index: 0, name: '天気', exportable: true, export_error: null },
    ] as unknown as ProblemPart[]
    const { onJump } = show({
      problem: { ...PROBLEM, exportable: false, parts },
      errorCount: 2,
      firstError: 'ml.parts.0.task',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えました。直すところが 2 件残っています。学習のプロジェクトは段ごとに書き出します。',
    )
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['直すところへ', '「天気」の段を書き出す'])
    fireEvent.click(buttons[0]!)
    expect(onJump).toHaveBeenCalledWith('ml.parts.0.task')
  })

  it('機械学習を使わないで終えれば, データで確かめていないことと確かめ方を添えて一覧へのリンクを出す', () => {
    show({ problem: { ...PROBLEM, uses_ml: false, exportable: false, finished: true } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '使わない判断は、データでは確かめていません。今のやり方で足りるかを確かめるなら、5 の「機械学習を使いますか」を「使う」に戻し、「機械学習を使わない比べる相手は何ですか」に今のやり方を書いてください。',
    )
    expect(screen.getByRole('link', { name: '問題の一覧へ' })).toBeInTheDocument()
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

  /** 合う雛形の無い課題を書き終えた問題 (近い雛形の有無は役割の問いの選択肢で決まる) */
  const ownOf = (near: boolean): Problem =>
    ({
      ...PROBLEM,
      exportable: false,
      own: true,
      written: true,
      summary: ['作りたいもの: 3D を出すモデル。', '手がかり: 数式や観測の仕組み。'],
      questions: [
        {
          id: 'ml.parts.0.role',
          title: 'どの雛形から始めますか',
          value: 'own',
          choices: [
            ...(near ? [{ value: 'predict', label: '予測する' }] : []),
            { value: 'own', label: '合う雛形は無い' },
          ],
        },
      ],
    }) as unknown as Problem

  it('合う雛形の無い課題を書き終えたら, 書き出しを促さずに終わりを伝え, 書いた形を読ませる', () => {
    const { onJump } = show({ problem: ownOf(true) })
    const note = screen.getByRole('group')
    expect(note).toHaveTextContent('課題の形を書き終えました。問題の設定はこれで終わりです。')
    expect(note).toHaveTextContent('合う雛形が無いので、学習のコードは書き出しません。')
    expect(screen.queryByRole('button', { name: /書き出す/ })).toBeNull()
    const written = screen.getByRole('list', { name: '書いた課題の形' })
    expect(within(written).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'コピーする' })).toBeInTheDocument()
    // 近い雛形から始めたいときは, 役割の問いで選び直せる
    fireEvent.click(screen.getByRole('button', { name: '雛形を選び直す' }))
    expect(onJump).toHaveBeenCalledWith('ml.parts.0.role')
  })

  it('近い雛形が無ければ, 選び直す案内を出さない', () => {
    show({ problem: ownOf(false) })
    expect(screen.getByRole('group')).not.toHaveTextContent('選び直せます')
    expect(screen.queryByRole('button', { name: '雛形を選び直す' })).toBeNull()
  })

  it('書き出さない理由は一番のものだけを言い, 足りないものの全ては 5 の節の案内へ移って読む', () => {
    const { onSupport } = show({ problem: { ...ownOf(false), support: ROBOT } })
    const note = screen.getByRole('group')
    expect(note).toHaveTextContent(
      '手がかりの「人の実演や好み」に合う雛形がまだ無いので、学習のコードは書き出しません。',
    )
    // 案内と同じ文と, 組み合わせて使えない答えは繰り返さない
    expect(note).not.toHaveTextContent(ROBOT.text)
    expect(note).not.toHaveTextContent('動き方')
    fireEvent.click(screen.getByRole('button', { name: '足りないものを見る' }))
    expect(onSupport).toHaveBeenCalledWith(0)
  })

  it('段に分ければ学べる課題では, 分けると学べることを言い, 段の分け方へ移れる', () => {
    const { onSupport } = show({ problem: { ...ownOf(true), support: DEFECT } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '出すものの全てを 1 つの段で学べる雛形が無いので、学習のコードは書き出しません。段に分けると、出すものの全てを学べます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '段の分け方を見る' }))
    expect(onSupport).toHaveBeenCalledWith(0)
    cleanup()
    show({ problem: { ...ownOf(true), support: supportOf('some_stages') } })
    expect(screen.getByRole('group')).toHaveTextContent('段に分けると、出すものの一部を学べます。')
  })

  it('学習しない課題と, 合う雛形があるのに選ばなかった課題では, 足りないものへ案内しない', () => {
    show({ problem: { ...ownOf(false), support: supportOf('untrained') } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '学習をしないので、学習のコードは書き出しません。',
    )
    expect(screen.queryByRole('button', { name: '足りないものを見る' })).toBeNull()
    cleanup()
    show({ problem: { ...ownOf(true), support: supportOf('ready') } })
    expect(screen.getByRole('group')).toHaveTextContent('合う雛形から始めるときは')
    expect(screen.queryByRole('button', { name: '足りないものを見る' })).toBeNull()
  })

  it('全ての段に合う雛形が無ければ, 段ごとの理由を添える', () => {
    const parts = [
      { index: 0, name: '潜在空間', own: true, support: null },
      { index: 1, name: '動作', own: true, support: ROBOT },
    ] as unknown as ProblemPart[]
    show({ problem: { ...ownOf(false), parts, support: null } })
    expect(
      screen.getByText('「潜在空間」の段は、合う雛形が無いので、書き出しません。'),
    ).toBeVisible()
    expect(
      screen.getByText(
        '「動作」の段は、手がかりの「人の実演や好み」に合う雛形がまだ無いので、書き出しません。',
      ),
    ).toBeVisible()
  })

  it('合う雛形の無い課題に直すところが残れば, 直すと終えられると出す', () => {
    show({
      problem: { ...ownOf(true), written: false },
      errorCount: 1,
      firstError: 'ml.parts.0.keeps',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 1 件残っています。直すと、問題の設定を終えられます。',
    )
    expect(screen.queryByRole('list', { name: '書いた課題の形' })).toBeNull()
  })

  it('段の中に合う雛形の無い段があれば, その段の書き出すボタンを出さず, 理由だけを書く', () => {
    const parts = [
      { index: 0, name: '潜在空間', exportable: false, export_error: '出さない理由', own: true },
      { index: 1, name: '分類', exportable: true, export_error: null },
    ] as unknown as ProblemPart[]
    show({ problem: { ...PROBLEM, exportable: false, parts } })
    expect(screen.queryByRole('button', { name: '「潜在空間」の段を書き出す' })).toBeNull()
    expect(screen.getByRole('button', { name: '「分類」の段を書き出す' })).toBeEnabled()
    expect(screen.getByRole('listitem')).toHaveTextContent(
      '「潜在空間」の段は、合う雛形が無いので、書き出しません。',
    )
  })
})
