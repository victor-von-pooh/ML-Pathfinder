import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PartType, PartTypePair, PartTypeState, Problem } from '../../api/types'
import { PartTypeCard, RESET_CONFIRM } from './PartTypeCard'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** 型の並び (ML-Quest の PART_TYPES の一部) */
const TYPES: PartType[] = [
  {
    value: 'forecasting',
    label: '時系列予測',
    description: '時刻の順に並んだ過去の値から、表の列の将来の値を予測する。',
    shown: ['役割: 予測する', '問題の種類: 時系列予測'],
  },
  {
    value: 'classification',
    label: 'クラス分類',
    description: '表の行を、決まったクラスのどれかに分ける。',
    shown: ['役割: 予測する', '問題の種類: クラス分類'],
  },
]

/** 何も選んでいない値 */
const NONE: PartTypeState = { value: null, chosen: false, manual: false, keys: [], changed: [] }

/** 型の答えを入れた問題 (作り方だけ型と違う答えにできる) */
function problemOf(): Problem {
  return {
    id: 'aaaaaaaaaaaa',
    findings: [],
    questions: [
      {
        id: 'ml.parts.0.method',
        title: 'どう作りますか (作り方)',
        value: 'finetune',
        choices: [{ value: 'finetune', label: '全体を微調整' }],
      },
    ],
    parts: [],
  } as unknown as Problem
}

/** 型の欄を出す. fetch は渡した問題を返す */
function renderCard(
  state: PartTypeState,
  options: {
    former?: boolean
    opened?: boolean
    response?: Problem
    /** 問題に足す問い (答えたか) */
    answers?: { id: string; answered: boolean }[]
  } = {},
) {
  const fetcher = vi.fn((_url: string, _init?: RequestInit) =>
    Promise.resolve(Response.json(options.response ?? problemOf())),
  )
  vi.stubGlobal('fetch', fetcher)
  const onOpen = vi.fn()
  const onSaved = vi.fn()
  const pair: PartTypePair = { types: TYPES, state }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PartTypeCard
        problem={
          {
            ...problemOf(),
            questions: [...problemOf().questions, ...(options.answers ?? [])],
          } as unknown as Problem
        }
        index={0}
        pair={pair}
        former={options.former ?? false}
        opened={options.opened ?? false}
        onOpen={onOpen}
        onSaved={onSaved}
        onJump={() => undefined}
      />
    </QueryClientProvider>,
  )
  return { fetcher, onOpen, onSaved }
}

/** 送った本文 */
function sentBody(fetcher: ReturnType<typeof renderCard>['fetcher']): unknown {
  const init = fetcher.mock.calls[0]?.[1]
  return JSON.parse(String(init?.body))
}

describe('PartTypeCard', () => {
  it('まだ選んでいない段は、型のカードと 1 つずつ答えるカードを並べる', async () => {
    const { fetcher, onSaved } = renderCard(NONE)
    expect(screen.getByRole('button', { name: /時系列予測/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /クラス分類/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /時系列予測/ }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(fetcher.mock.calls[0]?.[0]).toBe('/api/problems/aaaaaaaaaaaa/parts/0/type')
    expect(sentBody(fetcher)).toEqual({ type: 'forecasting' })
  })

  it('まだ選んでいない段は、カードを押さずに次の問いへ進めると伝え、押すカードにはしない', () => {
    renderCard(NONE)
    expect(
      screen.getByText(/どれにも近くなければ、選ばずに次の問いへ進んでください。/),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /どれにも近くない/ })).toBeNull()
  })

  it('型を選んだ後の「どれにも近くない」は、型を外す null を送る', async () => {
    const { fetcher, onSaved } = renderCard({ ...NONE, value: 'forecasting', chosen: true })
    fireEvent.click(screen.getByRole('button', { name: '型を変える' }))
    fireEvent.click(
      screen.getByRole('button', { name: 'どれにも近くない（型を外して、1 つずつ答える）' }),
    )
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(sentBody(fetcher)).toEqual({ type: null })
  })

  it('手元に残したいものに自分で答えた段は、カードを畳み、型から選ぶ道だけを残す', () => {
    renderCard(NONE, { answers: [{ id: 'ml.parts.0.keeps', answered: true }] })
    expect(screen.queryByRole('button', { name: /時系列予測/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '型から選ぶ' }))
    expect(screen.getByRole('button', { name: /時系列予測/ })).toBeInTheDocument()
  })

  it('型を選んだ段は、選んだカードと答えの一覧、型を変えると答えを直すを出す', () => {
    const { onOpen } = renderCard({
      ...NONE,
      value: 'forecasting',
      chosen: true,
      keys: ['ml.parts.0.role'],
    })
    expect(screen.getByText('時系列予測')).toBeInTheDocument()
    expect(screen.getByText('問題の種類: 時系列予測')).toBeInTheDocument()
    expect(screen.queryByText('クラス分類')).toBeNull()
    expect(screen.queryByText('答えを直した')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '答えを直す' }))
    expect(onOpen).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '型を変える' }))
    expect(screen.getByRole('button', { name: /クラス分類/ })).toHaveAttribute(
      'aria-pressed',
      'false',
    )
    // 並べ直したときは, 今の型に印を付ける
    expect(screen.getByRole('button', { name: /時系列予測/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.getByText('今の型')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    expect(screen.queryByRole('button', { name: /クラス分類/ })).toBeNull()
  })

  it('開いた後は「答えを直す」を出さない', () => {
    renderCard({ ...NONE, value: 'forecasting', chosen: true }, { opened: true })
    expect(screen.queryByRole('button', { name: '答えを直す' })).toBeNull()
  })

  it('答えを直した段は、外れた問いを並べ、入れ直す前に確認する', async () => {
    const { fetcher, onSaved } = renderCard({
      ...NONE,
      value: 'forecasting',
      chosen: true,
      keys: ['ml.parts.0.method'],
      changed: ['ml.parts.0.method'],
    })
    expect(screen.getByText('答えを直した')).toBeInTheDocument()
    expect(screen.getByText('作り方: 全体を微調整')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '型を変える' }))
    // 確認で取り消すと送らない
    const confirm = vi.fn(() => false)
    vi.stubGlobal('confirm', confirm)
    fireEvent.click(screen.getByRole('button', { name: /クラス分類/ }))
    expect(confirm).toHaveBeenCalledWith(RESET_CONFIRM)
    expect(fetcher).not.toHaveBeenCalled()
    // 確認で進むと送る
    confirm.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: /クラス分類/ }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(sentBody(fetcher)).toEqual({ type: 'classification' })
  })

  it('1 つずつ答える段は、型から選ぶボタンだけを出す', () => {
    renderCard({ ...NONE, manual: true })
    expect(screen.queryByRole('button', { name: /時系列予測/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '型から選ぶ' }))
    expect(screen.getByRole('button', { name: /時系列予測/ })).toBeInTheDocument()
  })

  it('後ろに段がある段は、選べる型が少ない理由を出す', () => {
    renderCard(NONE, { former: true })
    expect(
      screen.getByText('この段の結果を後ろの段が受け取るので、表の列を予測する型だけを選べます。'),
    ).toBeInTheDocument()
  })

  it('型を入れて新しく出た直すところだけを並べ、まだ答えていない問いは並べない', async () => {
    const response = {
      ...problemOf(),
      questions: [
        ...problemOf().questions,
        { id: 'information.columns', required: true, applies: true, answered: false },
      ],
      findings: [
        { level: 'error', id: 'information.columns', message: '使える列に答えてください。' },
        { level: 'error', id: 'action.decision', message: '判断の型が予測と合いません。' },
      ],
    } as unknown as Problem
    const { onSaved } = renderCard(NONE, { response })
    fireEvent.click(screen.getByRole('button', { name: /時系列予測/ }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    const list = screen.getByRole('list', { name: '型を入れて出た直すところ' })
    expect(list).toHaveTextContent('判断の型が予測と合いません。')
    expect(list).not.toHaveTextContent('使える列に答えてください。')
  })
})
