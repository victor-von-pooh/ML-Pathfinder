import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FormSupport } from '../../api/types'
import { DEFECT, POLICY, ROBOT, supportOf } from '../../test/supportSample'
import { SupportNote } from './SupportNote'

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

  it('段に分ければ学べる課題では, 段ごとに出すものと書き出せるかを文で出し, 段を足す欄へ移れる', () => {
    const { onParts } = show(DEFECT)
    const stages = within(screen.getByRole('list', { name: '段の分け方' })).getAllByRole('listitem')
    expect(stages.map((stage) => stage.textContent)).toEqual([
      '「クラス」を出す段（雛形は「予測する」）書き出せる',
      '「位置ごとのクラス」を出す段使える雛形がまだ無い',
    ])
    expect(screen.queryByRole('button', { name: '「どんな形で出しますか」を選び直す' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '段を足す欄へ' }))
    expect(onParts).toHaveBeenCalledOnce()
  })

  it('段に分けた後は, 出すものの形を選び直す問いへも移れる', () => {
    const onShapes = vi.fn()
    show(DEFECT, onShapes)
    fireEvent.click(screen.getByRole('button', { name: '「どんな形で出しますか」を選び直す' }))
    expect(onShapes).toHaveBeenCalledOnce()
  })
})
