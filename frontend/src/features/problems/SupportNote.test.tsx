import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FormSupport } from '../../api/types'
import { DEFECT, formState, formValue, ROBOT, supportOf } from '../../test/supportSample'
import { SupportNote } from './SupportNote'

afterEach(cleanup)

const ABSENT = '使える雛形がまだ無い答え'
const APART = '雛形はあるが、この組み合わせではまだ使えない答え'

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

/** 見出しのすぐ後の文 */
const under = (title: string) => screen.getByRole('heading', { name: title }).nextElementSibling

describe('SupportNote', () => {
  it('結論の文と, まだ無い答えと組み合わせて使えない答えを別の見出しで, 次にできることを出す', () => {
    const { note } = show(ROBOT)
    expect(note).toHaveTextContent('学習のコードの始点にできる雛形がまだありません。')
    expect(under(ABSENT)).toHaveTextContent(/^手がかりの「人の実演や好み」$/)
    expect(under(APART)).toHaveTextContent(
      /^手元に残したいものの「動き方」、材料の「画像」「テキスト」$/,
    )
    expect(
      within(screen.getByRole('list', { name: '次にできること' })).getByRole('listitem'),
    ).toHaveTextContent('課題の形を最後まで書けます。')
    // 段に分ける課題でなければ, 段の分け方を出さない
    expect(screen.queryByRole('list', { name: '段の分け方' })).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('無いものの見出しは出さない', () => {
    show(
      supportOf('partial', {
        values: [
          formState('clues', '正解がある', 'used'),
          formState('shapes', 'カメラの位置', 'own_words'),
        ],
        needs: [formValue('materials', '環境やシミュレータ')],
      }),
    )
    expect(screen.queryByRole('heading', { name: ABSENT })).toBeNull()
    expect(screen.queryByRole('heading', { name: APART })).toBeNull()
    expect(screen.queryByRole('heading', { name: '次にできること' })).toBeNull()
    expect(under('自分の言葉で書いたので、使えるかを判定できない答え')).toHaveTextContent(
      '出すものの形の「カメラの位置」',
    )
    expect(under('雛形を使うのに要るが、まだ答えに無いもの')).toHaveTextContent(
      '材料の「環境やシミュレータ」',
    )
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

  it('学習しない課題では, 雛形に足りないものを並べない', () => {
    show(supportOf('untrained', { values: [formState('materials', '表', 'apart')] }))
    expect(screen.queryByRole('heading', { name: APART })).toBeNull()
  })
})
