import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { BaseNote } from './BaseNote'

const BASE = {
  text: 'someone/speech の 6 番目の層の後 (層 6)',
  revision: 'abc123',
  kind_name: '音声',
  example: 'pretrained_layer_audio_classifier',
  drafted: true,
}

describe('元にする公開のモデル', () => {
  it('モデルと層, データの種類, バージョンを出し, 使うときは何が層に合うかを伝える', () => {
    render(<BaseNote base={BASE} />)
    const note = screen.getByRole('region', { name: '元にする公開のモデル' })
    expect(note).toHaveTextContent('someone/speech の 6 番目の層の後 (層 6)')
    expect(note).toHaveTextContent('音声を受け取るモデルです。バージョンは abc123 です。')
    expect(note).toHaveTextContent(
      'データの分析の手順の下書きと、モデルのテンプレートは、この層に合わせて作ります。',
    )
  })

  it('使わないときは, 層に合わせると言わない. バージョンが無ければ出さない', () => {
    render(<BaseNote base={{ ...BASE, revision: null, example: null, drafted: false }} />)
    const note = screen.getByRole('region', { name: '元にする公開のモデル' })
    expect(note).toHaveTextContent('音声を受け取るモデルです。')
    expect(note).not.toHaveTextContent(/バージョン|この層に合わせて/)
  })

  it('レシピを反映してあれば, 下書きを層に合わせて作るとは言わない', () => {
    render(<BaseNote base={{ ...BASE, drafted: false }} />)
    const note = screen.getByRole('region', { name: '元にする公開のモデル' })
    expect(note).toHaveTextContent('モデルのテンプレートは、この層に合わせて作ります。')
    expect(note).not.toHaveTextContent('下書き')
  })
})
