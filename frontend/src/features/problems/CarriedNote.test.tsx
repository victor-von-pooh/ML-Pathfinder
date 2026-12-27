import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { CarriedNote } from './CarriedNote'

afterEach(cleanup)

describe('CarriedNote', () => {
  it('学習に使った env.py を引き継ぐことと, 使う人がコピーするファイルを出す', () => {
    const environment = { trained: true, others: 2, left: ['maps/big.bin', 'api_token.txt'] }
    const { container, rerender } = render(
      <CarriedNote environment={environment} written={false} />,
    )
    expect(container).toHaveTextContent(
      '書き出すプロジェクトには、前の問題で学習に使った env.py と、ほかのファイル 2 個が入ります。',
    )
    expect(container).toHaveTextContent(
      'maps/big.bin、api_token.txt は入りません。書き出した後に、前のプロジェクトから同じ場所にコピーしてください。',
    )
    rerender(<CarriedNote environment={environment} written />)
    expect(container).toHaveTextContent('env.py と、ほかのファイル 2 個を引き継いでいます。')
    expect(container).toHaveTextContent('maps/big.bin、api_token.txt は引き継いでいません。')
  })

  it('env.py だけのときと, 既にある env.py を残したときの文を分ける', () => {
    const environment = { trained: false, others: 0, left: [] }
    const { container, rerender } = render(<CarriedNote environment={environment} written />)
    expect(container).toHaveTextContent(
      '前の問題の env.py を引き継いでいます。報酬を変えるときは、env.py を書き換えてください。',
    )
    expect(container).toHaveTextContent('env.py がほかのファイルを読むときは、')
    rerender(<CarriedNote environment={environment} written kept />)
    expect(container.textContent).toBe('既にある env.py は、上書きせずに残しました。')
  })
})
