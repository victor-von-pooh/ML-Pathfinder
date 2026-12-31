import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiContext, createApi } from '../../api/client'
import type { Advice, Question } from '../../api/types'
import { QuestionField } from './QuestionField'

afterEach(cleanup)

/** 迷っている問い (まだ答えていない) */
const ROLE: Question = {
  id: 'ml.parts.0.role',
  section: 5,
  kind: 'choice',
  title: 'モデルに何をさせますか',
  help: '',
  required: true,
  choices: [{ value: 'predict', label: '予測する' }],
  value: null,
  answered: false,
  applies: true,
  multiline: false,
}

/** 初めから入っている質問 */
const FIRST = 'この問題では、何を入れるとよいですか？'

const onAnswer = vi.fn()
const advise = vi.fn<(id: string, question: string, message: string) => Promise<Advice>>()

/** 相談の欄を開く */
function open() {
  render(
    <ApiContext value={{ ...createApi('/api'), advise }}>
      <QuestionField
        question={ROLE}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={onAnswer}
        problemId="p1"
      />
    </ApiContext>,
  )
  fireEvent.click(screen.getByRole('button', { name: '相談する' }))
}

const box = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '相談したいこと' })
const sendButton = () => screen.getByRole('button', { name: '送る' })

describe('AdviceBox', () => {
  beforeEach(() => {
    onAnswer.mockReset()
    advise.mockReset().mockResolvedValue({ text: '「予測する」を選びましょう。' })
  })

  it('開くと, 質問が入った欄に移り, そのまま送ると返事が出る. 答えには入れない', async () => {
    open()
    expect(box()).toHaveFocus()
    expect(box()).toHaveValue(FIRST)
    // 書き始めたら置き換わるように, 全て選んである
    expect([box().selectionStart, box().selectionEnd]).toEqual([0, FIRST.length])
    fireEvent.click(sendButton())
    expect(await screen.findByText('「予測する」を選びましょう。')).toBeVisible()
    expect(advise).toHaveBeenCalledExactlyOnceWith('p1', 'ml.parts.0.role', FIRST)
    expect(screen.getByRole('log', { name: '質問と返事' })).toHaveTextContent(FIRST)
    expect(box()).toHaveValue('')
    expect(onAnswer).not.toHaveBeenCalled()
    expect(screen.getByRole('radio', { name: /予測する/ })).not.toBeChecked()
  })

  it('返事を待つ間は待っていると出し, 次の質問を送らない', async () => {
    let reply: (advice: Advice) => void = () => undefined
    advise.mockReturnValue(new Promise((resolve) => (reply = resolve)))
    open()
    fireEvent.click(sendButton())
    expect(screen.getByText(/返事を書いています…/)).toBeVisible()
    fireEvent.change(box(), { target: { value: '次の質問' } })
    expect(sendButton()).toBeDisabled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(advise).toHaveBeenCalledOnce()
    await act(async () => reply({ text: '返事です。' }))
    expect(screen.queryByText(/返事を書いています…/)).toBeNull()
    expect(screen.getByText('返事です。')).toBeVisible()
    expect(sendButton()).toBeEnabled()
    expect(box()).toHaveValue('次の質問')
  })

  it('Enter で送る. 日本語の変換を確定する Enter と, 改行の Shift + Enter では送らない', async () => {
    open()
    fireEvent.keyDown(box(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box(), { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })
    expect(advise).not.toHaveBeenCalled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(await screen.findByText('「予測する」を選びましょう。')).toBeVisible()
    expect(advise).toHaveBeenCalledOnce()
  })

  it('空白だけの質問は送れない', () => {
    open()
    fireEvent.change(box(), { target: { value: '  ' } })
    expect(sendButton()).toBeDisabled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(advise).not.toHaveBeenCalled()
  })

  it('LLM が入っていないなどのエラーは文をそのまま出し, 質問を欄に戻す', async () => {
    advise.mockRejectedValue(new Error('相談に答える LLM が、この PC に入っていません。'))
    open()
    fireEvent.change(box(), { target: { value: 'どれを選べばいい？' } })
    fireEvent.click(sendButton())
    expect(await screen.findByText('相談に答える LLM が、この PC に入っていません。')).toBeVisible()
    expect(box()).toHaveValue('どれを選べばいい？')
    expect(screen.queryByText(/返事を書いています…/)).toBeNull()
  })

  it('続けて質問しても前のやりとりが残り, 失敗しても, 待つ間に書いた次の質問を残す', async () => {
    open()
    fireEvent.click(sendButton())
    await screen.findByText('「予測する」を選びましょう。')
    expect(box()).toHaveFocus()

    let fail: (error: Error) => void = () => undefined
    advise.mockReturnValue(new Promise((_, reject) => (fail = reject)))
    fireEvent.change(box(), { target: { value: '2 つ目の質問' } })
    fireEvent.click(sendButton())
    fireEvent.change(box(), { target: { value: '3 つ目の質問' } })
    await act(async () => fail(new Error('相談に失敗しました。')))
    const log = screen.getByRole('log', { name: '質問と返事' })
    for (const text of [
      FIRST,
      '「予測する」を選びましょう。',
      '2 つ目の質問',
      '相談に失敗しました。',
    ])
      expect(log).toHaveTextContent(text)
    expect(box()).toHaveValue('3 つ目の質問')
  })

  it('閉じてから開き直しても, 前の質問と返事が残る', async () => {
    open()
    fireEvent.click(sendButton())
    await screen.findByText('「予測する」を選びましょう。')
    fireEvent.click(screen.getByRole('button', { name: '相談を閉じる' }))
    expect(screen.queryByRole('textbox', { name: '相談したいこと' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '相談する' }))
    expect(screen.getByText('「予測する」を選びましょう。')).toBeVisible()
    expect(box()).toHaveFocus()
  })
})
