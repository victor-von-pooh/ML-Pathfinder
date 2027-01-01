import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FormSupport } from '../../api/types'
import {
  DEFECT,
  NEAR,
  ORDER,
  PARTLY,
  POLICY,
  POSITION,
  ROBOT,
  supportOf,
} from '../../test/supportSample'
import { SupportNote, TemplateNotes } from './SupportNote'

afterEach(cleanup)

function show(support: FormSupport, onShapes?: () => void, part?: string) {
  const onParts = vi.fn()
  render(
    <SupportNote
      id="note"
      support={support}
      shapesTitle="どんな形で出しますか"
      part={part}
      onParts={onParts}
      onShapes={onShapes}
    />,
  )
  return { onParts, note: screen.getByRole('region', { name: /学習のコードを書き出せるか$/ }) }
}

describe('SupportNote', () => {
  it('結論の文と, 次にできることだけを, 1 回ずつ出す', () => {
    const { note } = show(ROBOT)
    expect(screen.getByText(ROBOT.text)).toBeVisible()
    const next = within(screen.getByRole('list', { name: '次にできること' }))
    expect(next.getAllByRole('listitem').map((item) => item.textContent)).toEqual(ROBOT.next)
    expect(note.textContent?.split('人の実演や好み')).toHaveLength(2)
    // 段に分ける課題でなければ, 段の分け方を出さない
    expect(screen.queryByRole('list', { name: '段の分け方' })).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('テンプレートに要るのに答えに無いものは, 結論の文と次にできることで読める', () => {
    const { note } = show(POLICY)
    expect(note).toHaveTextContent(
      '「環境やシミュレータ」が無いと、このテンプレートでは学べません。',
    )
    expect(screen.getByRole('list', { name: '次にできること' })).toHaveTextContent(
      '入力データの「環境やシミュレータ」が実際にあるなら、答えに足してください。',
    )
  })

  it('次にできることが無ければ, 見出しも出さない', () => {
    show(supportOf('partial'))
    expect(screen.queryByRole('heading', { name: '次にできること' })).toBeNull()
  })

  /** 段の分け方の一覧の, 段ごとの文 */
  const stageTexts = () =>
    within(screen.getByRole('list', { name: '段の分け方' }))
      .getAllByRole('listitem')
      .map((stage) => stage.textContent)

  it('段に分ければ学べる課題では, 段ごとに出すものと学習できるかを出し, 段を足す欄へ移れる', () => {
    const { onParts, note } = show(DEFECT)
    expect(stageTexts()).toEqual([
      '「クラス」を出す段学習できるテンプレート: 予測する',
      '「位置ごとのクラス」を出す段学習できるテンプレート: 予測する',
    ])
    // 段ごとに選ぶものは, 次にできることの文だけが言う
    expect(note.textContent?.split('その段で出すものの形だけ')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: '「どんな形で出しますか」を選び直す' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '段を足す欄へ' }))
    expect(onParts).toHaveBeenCalledOnce()
  })

  it('段によって使うものが違えば添え, 段は返ってきた順のまま並べる', () => {
    show(ORDER)
    expect(stageTexts()).toEqual([
      '「順列やルート」を出す段学習できる成果物: 1 件ごとの答え手がかり: 正解があるテンプレート: ランキング',
      '「分布」を出す段学習できる成果物: 良い解手がかり: 「正解がある」か「報酬や目的関数」テンプレート: 予測する',
    ])
  })

  it('どの段も同じ手がかりは, 選び直さなくてよいので添えない', () => {
    const stages = ORDER.stages.map((stage) => ({ ...stage, clues: ORDER.stages[0]!.clues }))
    show({ ...ORDER, stages })
    expect(stageTexts()).toEqual([
      '「順列やルート」を出す段学習できる成果物: 1 件ごとの答えテンプレート: ランキング',
      '「分布」を出す段学習できる成果物: 良い解テンプレート: 予測する',
    ])
  })

  it('学習できない段は, 近いテンプレートがあるか, 使えるテンプレートが無いかを言い分ける', () => {
    show(NEAR)
    expect(stageTexts()[1]).toBe(
      '「動作の系列」を出す段まだ学習できない成果物: 方策手がかり: 報酬や目的関数近いテンプレート: 強化学習',
    )
    cleanup()
    show(PARTLY)
    expect(stageTexts()).toEqual([
      '「クラス」を出す段学習できるテンプレート: 予測する',
      '「時系列や波形」を出す段この答えで使えるテンプレートがまだ無い',
    ])
  })

  it('段に分けた後は, 見出しと欄の名前に段の名前を入れ, 見出しを段の見出しの下の階層にする', () => {
    const level = (name: string, at: number) => screen.getByRole('heading', { name, level: at })
    show(DEFECT)
    expect(level('学習のコードを書き出せるか', 3)).toBeVisible()
    expect(level('段の分け方', 4)).toBeVisible()
    cleanup()
    const { note } = show(DEFECT, () => undefined, '傷の領域')
    expect(note).toHaveAccessibleName('「傷の領域」の段で、学習のコードを書き出せるか')
    expect(level('「傷の領域」の段で、学習のコードを書き出せるか', 4)).toBeVisible()
    expect(level('段の分け方', 5)).toBeVisible()
    expect(level('次にできること', 5)).toBeVisible()
  })

  it('段に分けた後は, 出すものの形を選び直す問いへ移るボタンを, 段を足すボタンより先に出す', () => {
    const onShapes = vi.fn()
    show(DEFECT, onShapes)
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      '「どんな形で出しますか」を選び直す',
      '段を足す欄へ',
    ])
    fireEvent.click(screen.getByRole('button', { name: '「どんな形で出しますか」を選び直す' }))
    expect(onShapes).toHaveBeenCalledOnce()
  })
})

describe('TemplateNotes', () => {
  it('注意の文だけを出し, 無ければ何も出さない', () => {
    const { container, rerender } = render(<TemplateNotes notes={POSITION.notes} />)
    expect(container.textContent).toBe(POSITION.notes.join(''))
    rerender(<TemplateNotes notes={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
