import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FormSupport } from '../../api/types'
import { DEFECT, PARTLY, POLICY, POSITION, ROBOT, supportOf } from '../../test/supportSample'
import { SupportNote, TemplateNotes } from './SupportNote'

afterEach(cleanup)

function show(support: FormSupport, onShapes?: () => void) {
  const onParts = vi.fn()
  render(
    <SupportNote
      id="note"
      support={support}
      shapesTitle="どんな形で出しますか"
      onParts={onParts}
      onShapes={onShapes}
    />,
  )
  return { onParts, note: screen.getByRole('region', { name: '学習のコードを書き出せるか' }) }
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

  it('雛形に要るのに答えに無いものは, 結論の文と次にできることで読める', () => {
    const { note } = show(POLICY)
    expect(note).toHaveTextContent('学習には、材料の「環境やシミュレータ」も要ります。')
    expect(screen.getByRole('list', { name: '次にできること' })).toHaveTextContent(
      '材料の「環境やシミュレータ」があれば、答えに足してください。',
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

  it('段に分ければ学べる課題では, 段ごとに出すものと学習できるかを文で出し, 段を足す欄へ移れる', () => {
    const { onParts, note } = show(DEFECT)
    expect(stageTexts()).toEqual([
      '「クラス」を出す段学習できる雛形は「予測する」です。',
      '「位置ごとのクラス」を出す段学習できる雛形は「予測する」です。',
    ])
    // 段ごとに選ぶものは, 次にできることの文だけが言う
    expect(note.textContent?.split('その段で出すものの形だけ')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: '「どんな形で出しますか」を選び直す' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '段を足す欄へ' }))
    expect(onParts).toHaveBeenCalledOnce()
  })

  it('段ごとに使うものが違えば添え, 段は返ってきた順のまま並べる', () => {
    show(PARTLY)
    expect(stageTexts()).toEqual([
      '「プログラムや数式」を出す段使える雛形がまだ無い',
      '「画像や動画」を出す段雛形の直しが要る残したいものは「生成物」、手がかりは「データ自身」、近い雛形は「生成する」です。',
      '「クラス」「スコア」を出す段学習できる残したいものは「1 件ごとの答え」、手がかりは「正解がある」「弱い正解」、雛形は「予測する」です。',
    ])
  })

  it('段に分けた後は, 出すものの形を選び直す問いへも移れる', () => {
    const onShapes = vi.fn()
    show(DEFECT, onShapes)
    fireEvent.click(screen.getByRole('button', { name: '「どんな形で出しますか」を選び直す' }))
    expect(onShapes).toHaveBeenCalledOnce()
  })
})

describe('TemplateNotes', () => {
  it('注意の文だけを出し, 無ければ何も出さない', () => {
    const { container, rerender } = render(<TemplateNotes notes={POSITION.notes ?? []} />)
    expect(container.textContent).toBe(POSITION.notes?.join(''))
    rerender(<TemplateNotes notes={[]} />)
    expect(container).toBeEmptyDOMElement()
  })
})
