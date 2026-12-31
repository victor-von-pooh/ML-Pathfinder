import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Question } from '../../api/types'
import { QuestionField, type SaveResult } from './QuestionField'

/** 役割で絞られた出力の形の問い (保存した答えは今の選択肢に無い) */
const OUTPUT: Question = {
  id: 'ml.parts.0.output',
  section: 5,
  kind: 'choice',
  title: '出力の形は何ですか',
  help: '',
  required: true,
  choices: [{ value: 'ranking', label: '順位' }],
  value: 'shape',
  answered: true,
  applies: true,
  multiline: false,
}

/** まとめて予測する列の問い (保存した答えに候補でない列がある) */
const EXTRA: Question = {
  ...OUTPUT,
  id: 'ml.parts.0.target.extra',
  kind: 'columns',
  title: '目的変数の他にまとめて予測する列はありますか',
  required: false,
  choices: [],
  value: ['date'],
}

describe('QuestionField', () => {
  it('候補を渡すと, 使える列のうち候補だけを選ばせ, 候補でない答えは印を付けて出す', () => {
    render(
      <QuestionField
        question={EXTRA}
        columns={['date', 'temperature', 'humidity', 'weather']}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={vi.fn()}
        candidates={['temperature', 'humidity']}
      />,
    )
    const boxes = screen.getAllByRole('checkbox')
    expect(boxes.map((box) => box.parentElement?.textContent)).toEqual([
      'temperature',
      'humidity',
      'date（候補にありません）',
    ])
  })

  it('候補が空なら, 列を選ばせずに選べる列が無いと出す', () => {
    render(
      <QuestionField
        question={{ ...EXTRA, value: null, answered: false }}
        columns={['date', 'weather']}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={vi.fn()}
        candidates={[]}
      />,
    )
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(
      screen.getByText('入れたデータには、この問いで選べる列がありません。'),
    ).toBeInTheDocument()
  })

  it('保存のエラーは ErrorBox で欄に結び, 読み上げの alert にしない', () => {
    const question: Question = {
      ...OUTPUT,
      id: 'issue.pain',
      kind: 'text',
      title: '何に困っていますか',
      choices: [],
      value: null,
      answered: false,
    }
    render(
      <QuestionField
        question={question}
        columns={[]}
        findings={[]}
        saving={false}
        error="書けません"
        onAnswer={vi.fn()}
      />,
    )
    const box = screen.getByRole('textbox', { name: '何に困っていますか' })
    expect(box).toHaveAttribute('aria-invalid', 'true')
    expect(box).toHaveAccessibleDescription('保存できませんでした。書けません')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('今の選択肢に無い答えは印を付けて出し, 外せる', () => {
    const onAnswer = vi.fn()
    render(
      <QuestionField
        question={OUTPUT}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={onAnswer}
      />,
    )
    expect(screen.getByLabelText(/shape（今の答えに合いません/)).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '答えを外す' }))
    expect(onAnswer).toHaveBeenCalledWith(null)
  })

  it('古い答えは, 名前 (value_label) があれば英字の値でなく名前で出す', () => {
    render(
      <QuestionField
        question={{
          ...OUTPUT,
          id: 'ml.parts.0.evaluation.metric',
          value: 'success_rate',
          value_label: '成功率',
        }}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={vi.fn()}
      />,
    )
    expect(
      screen.getByLabelText('成功率（今の答えに合いません。選び直してください）'),
    ).toBeChecked()
    expect(screen.queryByText(/success_rate/)).toBeNull()
  })

  it('指標の選択肢は, 名前の下に説明の文を出し, 選択肢の説明として結ぶ', () => {
    const note =
      '正解のアイテムのうち、上位 K 件に入った割合。0 から 1。正解のアイテムが K 件より多い問いでは、上位 K 件に正解のアイテムの全ては入りきらないので、1 に届きません。'
    render(
      <QuestionField
        question={{
          ...OUTPUT,
          id: 'ml.parts.0.evaluation.metric',
          choices: [
            { value: 'recall_at_k', label: 'Recall@K (大きいほど良い)', note },
            { value: 'other', label: 'その他' },
          ],
          value: 'recall_at_k',
        }}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={vi.fn()}
      />,
    )
    const recall = screen.getByRole('radio', { name: /Recall@K \(大きいほど良い\)$/ })
    expect(recall).toHaveAccessibleDescription(note)
    expect(screen.getByText(note)).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'その他' })).not.toHaveAttribute('aria-describedby')
  })

  it('文の問いは, 問いの欄の形 (multiline) で 1 行の欄か複数行の欄にする', () => {
    const text = (id: string, multiline: boolean): Question => ({
      id,
      section: 5,
      kind: 'text',
      title: id,
      help: '',
      required: false,
      choices: [],
      value: null,
      answered: false,
      applies: true,
      multiline,
    })
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    // 欄の形は問いの名前でなく multiline で決まる
    const { rerender } = render(
      <QuestionField question={text('ml.parts.0.what', false)} {...props} />,
    )
    expect(screen.getByRole('textbox').tagName).toBe('INPUT')
    rerender(<QuestionField question={text('ml.parts.0.env_id', true)} {...props} />)
    expect(screen.getByRole('textbox').tagName).toBe('TEXTAREA')
  })

  it('数の並びの問いは 1 行の欄にカンマで区切って書き, そろえた文で送り, 保存した並びもカンマで出す', () => {
    const levels: Question = {
      id: 'ml.parts.0.demand.levels',
      section: 5,
      kind: 'numbers',
      title: '学ぶ分位点の水準は何ですか',
      help: '',
      required: false,
      choices: [],
      value: [0.1, 0.9],
      answered: true,
      applies: true,
      multiline: false,
    }
    const onAnswer = vi.fn()
    const props = { columns: [], findings: [], saving: false, onAnswer }
    const { rerender } = render(<QuestionField question={levels} {...props} error={null} />)
    const input = screen.getByRole('textbox')
    expect(input.tagName).toBe('INPUT')
    expect(input).toHaveValue('0.1, 0.9')
    expect(input).toHaveAttribute('placeholder', '数をカンマで区切って並べる')
    // 答えた問いは読むだけの形で出し, 「修正」で書ける形に戻す
    expect(input).toHaveAttribute('readonly')
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    expect(input).not.toHaveAttribute('readonly')
    // 空白だけの違いは送らない (確定すると読むだけの形に戻る)
    fireEvent.change(input, { target: { value: '0.1,0.9' } })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(onAnswer).not.toHaveBeenCalled()
    expect(input).toHaveAttribute('readonly')
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    fireEvent.change(input, { target: { value: ' 0.1,0.5 ,0.9 ' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAnswer).toHaveBeenLastCalledWith('0.1, 0.5, 0.9')
    // 末尾のカンマは消さずに送り, ML-Quest のエラーを欄の下に出す (書いた文を残し, 書ける形に戻す)
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    fireEvent.change(input, { target: { value: '0.1, 0.9,' } })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(onAnswer).toHaveBeenLastCalledWith('0.1, 0.9, ')
    rerender(
      <QuestionField
        question={levels}
        {...props}
        error="「学ぶ分位点の水準は何ですか」に空の要素があります。"
      />,
    )
    expect(screen.getByText(/空の要素があります/)).toBeInTheDocument()
    expect(screen.getByRole('textbox')).toHaveValue('0.1, 0.9,')
    expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
    // 空にすると答えを消す
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' ' } })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(onAnswer).toHaveBeenLastCalledWith(null)
  })

  it('文の欄は「確定」で保存し, 欄の外へ出ただけでは保存しない. 確定した答えは「修正」で直す', () => {
    const pain: Question = {
      ...OUTPUT,
      id: 'issue.pain',
      kind: 'text',
      title: '何に困っていますか',
      choices: [],
      value: null,
      answered: false,
      multiline: true,
    }
    const onAnswer = vi.fn()
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer }
    const { rerender } = render(<QuestionField question={pain} {...props} />)
    const box = screen.getByRole('textbox')
    expect(box.tagName).toBe('TEXTAREA')
    // 何も書いていない間は確定できない. 「やめる」は確定した答えがあるときだけ
    expect(screen.getByRole('button', { name: '確定' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'やめる' })).not.toBeInTheDocument()
    fireEvent.change(box, { target: { value: '雨の日に\n傘を忘れる' } })
    expect(screen.getByText('未保存')).toBeInTheDocument()
    fireEvent.blur(box)
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(onAnswer).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(onAnswer).toHaveBeenLastCalledWith('雨の日に\n傘を忘れる')
    expect(box).toHaveAttribute('readonly')
    expect(screen.queryByText('未保存')).not.toBeInTheDocument()

    // 保存した後も同じ欄のまま (focus を残すため作り直さない)
    rerender(
      <QuestionField
        question={{ ...pain, value: '雨の日に\n傘を忘れる', answered: true }}
        {...props}
      />,
    )
    expect(screen.getByRole('textbox')).toBe(box)
    expect(box).toHaveAttribute('readonly')
    // 「修正」で開き, 「やめる」で確定した答えに戻す
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    expect(box).not.toHaveAttribute('readonly')
    expect(box).toHaveFocus()
    fireEvent.change(box, { target: { value: '書きかけ' } })
    // 書きかけが確定した答えと違うときは確認し, 断れば書きかけを残す
    const ask = vi.fn(() => false)
    vi.stubGlobal('confirm', ask)
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    expect(ask).toHaveBeenCalledWith('書いた文を捨てて、確定した答えに戻しますか。')
    expect(box).toHaveValue('書きかけ')
    ask.mockReturnValue(true)
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    expect(box).toHaveValue('雨の日に\n傘を忘れる')
    expect(box).toHaveAttribute('readonly')
    // 書きかけが無ければ確認しない
    ask.mockClear()
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
    expect(ask).not.toHaveBeenCalled()
    expect(box).toHaveAttribute('readonly')
    expect(onAnswer).toHaveBeenCalledTimes(1)
    vi.unstubAllGlobals()
  })

  describe('決めることを打ち手から選ぶ', () => {
    const what: Question = {
      ...OUTPUT,
      id: 'action.what',
      section: 4,
      kind: 'text',
      title: '課題を解くために、何を決めますか',
      choices: [],
      value: null,
      answered: false,
      multiline: false,
    }
    const LEVERS = [
      '3 日後の天気を予測して傘が要るかを決める',
      '前の日の天気予報を見る習慣を付ける',
    ]
    const props = { columns: [], findings: [], saving: false, error: null }
    const box = () => screen.getByRole('textbox', { name: what.title })
    const checked = () =>
      screen
        .getAllByRole('radio')
        .filter((r) => (r as HTMLInputElement).checked)
        .map((r) => r.parentElement?.textContent)

    afterEach(() => {
      localStorage.clear()
      vi.unstubAllGlobals()
    })

    it('打ち手が無ければ, 文の欄だけを出す', () => {
      render(<QuestionField question={what} {...props} onAnswer={vi.fn()} levers={[]} />)
      expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
      expect(box()).toHaveValue('')
    })

    it('打ち手と「自分で書く」を並べ, 選ぶと書きかけとして欄に入れ, 「確定」で保存する', () => {
      const onAnswer = vi.fn()
      render(<QuestionField question={what} {...props} onAnswer={onAnswer} levers={LEVERS} />)
      const radios = screen.getAllByRole('radio')
      expect(radios.map((r) => r.parentElement?.textContent)).toEqual([...LEVERS, '自分で書く'])
      expect(checked()).toEqual([])
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[0] }))
      // 選んだだけでは保存しない
      expect(box()).toHaveValue(LEVERS[0])
      expect(box()).not.toHaveAttribute('readonly')
      expect(screen.getByText('未保存')).toBeInTheDocument()
      expect(onAnswer).not.toHaveBeenCalled()
      expect(checked()).toEqual([LEVERS[0]])
      // 入った文を短く直すと, どれも選ばない形になる
      fireEvent.change(box(), { target: { value: '3 日後に折り畳み傘を持っていくか' } })
      expect(checked()).toEqual([])
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(onAnswer).toHaveBeenCalledTimes(1)
      expect(onAnswer).toHaveBeenLastCalledWith('3 日後に折り畳み傘を持っていくか')
      expect(checked()).toEqual([])
    })

    it('打ち手の文のまま確定すると, 確定した後も, その打ち手を選んだ形にする', () => {
      const onAnswer = vi.fn()
      const { rerender } = render(
        <QuestionField question={what} {...props} onAnswer={onAnswer} levers={LEVERS} />,
      )
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[1] }))
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(onAnswer).toHaveBeenLastCalledWith(LEVERS[1])
      rerender(
        <QuestionField
          question={{ ...what, value: LEVERS[1], answered: true }}
          {...props}
          onAnswer={onAnswer}
          levers={LEVERS}
        />,
      )
      expect(box()).toHaveAttribute('readonly')
      expect(checked()).toEqual([LEVERS[1]])
    })

    it('「自分で書く」は, 打ち手の文を空にし, 自分で書いた文は残して欄にフォーカスを移す', () => {
      render(<QuestionField question={what} {...props} onAnswer={vi.fn()} levers={LEVERS} />)
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[1] }))
      expect(box()).toHaveValue(LEVERS[1])
      fireEvent.click(screen.getByRole('radio', { name: '自分で書く' }))
      expect(box()).toHaveValue('')
      expect(box()).toHaveFocus()
      expect(checked()).toEqual(['自分で書く'])
      fireEvent.change(box(), { target: { value: '自分の文' } })
      expect(checked()).toEqual(['自分で書く'])
      fireEvent.click(screen.getByRole('radio', { name: '自分で書く' }))
      expect(box()).toHaveValue('自分の文')
    })

    it('自分で書いた文があるときに打ち手を選ぶと, 確認してから替える', () => {
      const ask = vi.fn(() => false)
      vi.stubGlobal('confirm', ask)
      render(<QuestionField question={what} {...props} onAnswer={vi.fn()} levers={LEVERS} />)
      fireEvent.change(box(), { target: { value: '自分の文' } })
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[0] }))
      expect(ask).toHaveBeenCalledWith('書いた文を捨てて、打ち手の文に替えますか。')
      expect(box()).toHaveValue('自分の文')
      expect(checked()).toEqual([])
      ask.mockReturnValue(true)
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[0] }))
      expect(box()).toHaveValue(LEVERS[0])
      // 打ち手の文から別の打ち手へ替えるときは確認しない
      ask.mockClear()
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[1] }))
      expect(ask).not.toHaveBeenCalled()
      expect(box()).toHaveValue(LEVERS[1])
    })

    it('答えがあれば今の答えを出し, 打ち手と同じ文のときだけ, その打ち手を選んだ形にする', () => {
      render(
        <QuestionField
          question={{ ...what, value: '傘を持っていくか', answered: true }}
          {...props}
          onAnswer={vi.fn()}
          levers={LEVERS}
        />,
      )
      expect(box()).toHaveValue('傘を持っていくか')
      expect(checked()).toEqual([])
      cleanup()
      // 改行の入った打ち手の答えも, 1 行の欄では空白にそろえて同じ文と見る
      render(
        <QuestionField
          question={{ ...what, value: '前の日の天気予報を\n見る習慣を付ける', answered: true }}
          {...props}
          onAnswer={vi.fn()}
          levers={['前の日の天気予報を 見る習慣を付ける']}
        />,
      )
      expect(checked()).toEqual(['前の日の天気予報を 見る習慣を付ける'])
      cleanup()
      render(
        <QuestionField
          question={{ ...what, value: LEVERS[1], answered: true }}
          {...props}
          onAnswer={vi.fn()}
          levers={LEVERS}
        />,
      )
      expect(checked()).toEqual([LEVERS[1]])
      // 確定した答えから別の打ち手を選ぶと, 書きかけとして欄に入れる (保存は「確定」で)
      fireEvent.click(screen.getByRole('radio', { name: LEVERS[0] }))
      expect(box()).toHaveValue(LEVERS[0])
      expect(checked()).toEqual([LEVERS[0]])
      expect(screen.getByRole('button', { name: '確定' })).toBeEnabled()
      // 「やめる」で確定した答えに戻すと, 選んだ形も戻る
      vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
      )
      fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
      expect(box()).toHaveValue(LEVERS[1])
      expect(checked()).toEqual([LEVERS[1]])
    })

    it('「自分で書く」は, やめたときと, 外で答えが変わったときに外れる', () => {
      vi.stubGlobal(
        'confirm',
        vi.fn(() => true),
      )
      const answered = { ...what, value: '傘を持っていくか', answered: true }
      const { rerender } = render(
        <QuestionField question={answered} {...props} onAnswer={vi.fn()} levers={LEVERS} />,
      )
      fireEvent.click(screen.getByRole('radio', { name: '自分で書く' }))
      expect(checked()).toEqual(['自分で書く'])
      fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
      expect(checked()).toEqual([])
      fireEvent.click(screen.getByRole('radio', { name: '自分で書く' }))
      expect(checked()).toEqual(['自分で書く'])
      rerender(
        <QuestionField
          question={{ ...answered, value: LEVERS[0] }}
          {...props}
          onAnswer={vi.fn()}
          levers={LEVERS}
        />,
      )
      expect(box()).toHaveValue(LEVERS[0])
      expect(checked()).toEqual([LEVERS[0]])
    })

    it('残した書きかけが打ち手の文なら, 開き直したときに, その打ち手を選んだ形にする', () => {
      localStorage.setItem(
        'pathfinder-draft:aaaaaaaaaaaa:action.what',
        JSON.stringify({ text: LEVERS[0], base: '' }),
      )
      render(
        <QuestionField
          question={what}
          {...props}
          problemId="aaaaaaaaaaaa"
          onAnswer={vi.fn()}
          levers={LEVERS}
        />,
      )
      expect(box()).toHaveValue(LEVERS[0])
      expect(screen.getByText('未保存')).toBeInTheDocument()
      expect(checked()).toEqual([LEVERS[0]])
    })
  })

  describe('書きかけ', () => {
    const pain: Question = {
      ...OUTPUT,
      id: 'issue.pain',
      kind: 'text',
      title: '何に困っていますか',
      choices: [],
      value: '傘を忘れる',
      answered: true,
      multiline: true,
    }
    const onAnswer = vi.fn()
    const props = {
      columns: [],
      findings: [],
      saving: false,
      error: null,
      onAnswer,
      problemId: 'aaaaaaaaaaaa',
    }
    const KEY = 'pathfinder-draft:aaaaaaaaaaaa:issue.pain'
    afterEach(() => {
      localStorage.clear()
      onAnswer.mockClear()
      vi.unstubAllGlobals()
    })
    /** 画面を離れる前の確認を出すか (beforeunload を止めるか) */
    const warns = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    /** 「修正」で開いて書く */
    const write = (text: string) => {
      if (screen.queryByRole('button', { name: '修正' }))
        fireEvent.click(screen.getByRole('button', { name: '修正' }))
      fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })
    }

    it('書きかけは開き直すと戻り, 「未保存」を出す. 保存できたら消える', () => {
      const first = render(<QuestionField question={pain} {...props} />)
      write('傘を忘れて濡れる')
      first.unmount()
      const { rerender } = render(<QuestionField question={pain} {...props} />)
      const box = screen.getByRole('textbox')
      expect(box).toHaveValue('傘を忘れて濡れる')
      expect(box).not.toHaveAttribute('readonly')
      expect(screen.getByText('未保存')).toBeInTheDocument()
      expect(screen.queryByText(/確定した答えが変わりました/)).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(onAnswer).toHaveBeenLastCalledWith('傘を忘れて濡れる')
      // 送っている間は書きかけを残す
      rerender(<QuestionField question={pain} {...props} saving />)
      expect(localStorage.getItem(KEY)).not.toBeNull()
      rerender(<QuestionField question={{ ...pain, value: '傘を忘れて濡れる' }} {...props} />)
      expect(localStorage.getItem(KEY)).toBeNull()
      expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
    })

    it('保存に失敗したら書きかけを残して書ける形に戻し, 送っている間に開き直しても戻る', () => {
      const { rerender, unmount } = render(<QuestionField question={pain} {...props} />)
      write('一度目')
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      rerender(<QuestionField question={pain} {...props} saving />)
      expect(warns()).toBe(true)
      rerender(<QuestionField question={pain} {...props} error="書けません" />)
      const box = screen.getByRole('textbox')
      expect(box).toHaveValue('一度目')
      expect(box).not.toHaveAttribute('readonly')
      expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')?.text).toBe('一度目')
      // もう一度確定して, また失敗する
      write('二度目')
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      rerender(<QuestionField question={pain} {...props} saving />)
      rerender(<QuestionField question={pain} {...props} error="書けません" />)
      expect(screen.getByRole('textbox')).toHaveValue('二度目')
      expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
      // 送っている間に画面を離れても, 開き直すと戻る
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      unmount()
      render(<QuestionField question={pain} {...props} />)
      expect(screen.getByRole('textbox')).toHaveValue('二度目')
      expect(screen.getByText('未保存')).toBeInTheDocument()
    })

    it('書きかけがある間と送っている間だけ, 画面を離れる前の確認を出す', () => {
      const { rerender } = render(<QuestionField question={pain} {...props} />)
      expect(warns()).toBe(false)
      write('書きかけ')
      expect(warns()).toBe(true)
      // 確定した答えと同じ文に戻すと出さない
      write('傘を忘れる')
      expect(warns()).toBe(false)
      write('書きかけ')
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(warns()).toBe(true)
      rerender(<QuestionField question={pain} {...props} saving />)
      rerender(<QuestionField question={{ ...pain, value: '書きかけ' }} {...props} />)
      expect(warns()).toBe(false)
      // 答えの無い新しい欄も出さない
      cleanup()
      render(<QuestionField question={{ ...pain, value: null, answered: false }} {...props} />)
      expect(warns()).toBe(false)
    })

    it('問題を替えると, 前の問題の書きかけを出さない', () => {
      const { rerender } = render(<QuestionField question={pain} {...props} />)
      write('A の書きかけ')
      rerender(
        <QuestionField
          question={{ ...pain, value: 'B の答え' }}
          {...props}
          problemId="bbbbbbbbbbbb"
        />,
      )
      expect(screen.getByRole('textbox')).toHaveValue('B の答え')
      expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
      expect(screen.queryByText(/確定した答えが変わりました/)).not.toBeInTheDocument()
      expect(localStorage.getItem('pathfinder-draft:bbbbbbbbbbbb:issue.pain')).toBeNull()
      expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')?.text).toBe('A の書きかけ')
    })

    it('他の問いの保存の間と後も書きかけは残り, 外で答えが変わったら書きかけを残して通知する', () => {
      const { rerender } = render(<QuestionField question={pain} {...props} />)
      write('書きかけ')
      const box = screen.getByRole('textbox')
      // 他の問いを確定した (保存の間と後で描き直す. この問いの答えは同じ)
      rerender(<QuestionField question={{ ...pain }} {...props} saving />)
      expect(box).toHaveValue('書きかけ')
      rerender(<QuestionField question={{ ...pain, answered: true }} {...props} />)
      expect(box).toHaveValue('書きかけ')
      expect(box).not.toHaveAttribute('readonly')
      expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')?.text).toBe('書きかけ')
      // 別のタブなどで答えが書き換えられた
      rerender(<QuestionField question={{ ...pain, value: '他で書いた答え' }} {...props} />)
      expect(box).toHaveValue('書きかけ')
      expect(
        screen.getByText(
          '書いている間に、確定した答えが変わりました。「やめる」を押すと、書いた文を捨てて、変わった答えに替わります。',
        ),
      ).toBeInTheDocument()
      // 開き直しても, 変わったことを出す
      cleanup()
      render(<QuestionField question={{ ...pain, value: '他で書いた答え' }} {...props} />)
      expect(screen.getByRole('textbox')).toHaveValue('書きかけ')
      expect(screen.getByText(/確定した答えが変わりました/)).toBeInTheDocument()
      // 「やめる」で変わった答えを出す
      vi.stubGlobal('confirm', () => true)
      fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
      expect(screen.getByRole('textbox')).toHaveValue('他で書いた答え')
      expect(screen.queryByText(/確定した答えが変わりました/)).not.toBeInTheDocument()
    })

    it('確定した文は, この問いの保存の結果が来るまで書きかけを残し, 結果が成功か失敗かで扱いを分ける', () => {
      const ok = (n: number) => ({ n, failed: false, message: null })
      const { rerender } = render(<QuestionField question={pain} {...props} />)
      write('A の書きかけ')
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      rerender(<QuestionField question={pain} {...props} saving />)
      // 別の問いの保存が始まって saving が外れても, 結果が来るまでは書きかけを残す
      rerender(<QuestionField question={pain} {...props} />)
      expect(localStorage.getItem(KEY)).not.toBeNull()
      expect(warns()).toBe(true)
      // 結果 (成功) が先に来て, 答えは後の描画で変わる
      rerender(<QuestionField question={pain} {...props} result={ok(1)} />)
      expect(localStorage.getItem(KEY)).toBeNull()
      expect(warns()).toBe(false)
      rerender(
        <QuestionField question={{ ...pain, value: 'A の書きかけ' }} {...props} result={ok(1)} />,
      )
      expect(screen.getByRole('textbox')).toHaveValue('A の書きかけ')
      expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
      expect(screen.queryByText(/確定した答えが変わりました/)).not.toBeInTheDocument()
    })

    it('別の問いの保存の後に, この問いの保存の失敗が来たら書ける形に戻してエラーを出す', () => {
      const { rerender } = render(<QuestionField question={pain} {...props} />)
      write('A の書きかけ')
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      rerender(<QuestionField question={pain} {...props} saving />)
      rerender(<QuestionField question={pain} {...props} />)
      rerender(
        <QuestionField
          question={pain}
          {...props}
          error="書けません"
          result={{ n: 3, failed: true, message: '書けません' }}
        />,
      )
      expect(screen.getByText(/保存できませんでした。書けません/)).toBeInTheDocument()
      expect(screen.getByRole('textbox')).toHaveValue('A の書きかけ')
      expect(screen.getByRole('textbox')).not.toHaveAttribute('readonly')
      expect(JSON.parse(localStorage.getItem(KEY) ?? 'null')?.text).toBe('A の書きかけ')
      expect(warns()).toBe(true)
    })

    it('データからの候補を選んで答えが変わったときは書きかけを上書きし, 保存に失敗したら上書きしない', () => {
      const positive: Question = { ...pain, id: 'ml.parts.0.positive', multiline: false }
      const suggestion = { id: positive.id, values: ['yes'], reason: '列の値' }
      const field = (
        question: Question,
        extra: { saving?: boolean; error?: string; result?: SaveResult } = {},
      ) => (
        <QuestionField
          question={question}
          {...props}
          suggestion={suggestion}
          saving={extra.saving ?? false}
          error={extra.error ?? null}
          result={extra.result}
        />
      )
      const { rerender } = render(field(positive))
      write('書きかけ')
      // 候補を選んだが保存に失敗した. その後に外で答えが変わっても, 書きかけは残す
      fireEvent.click(screen.getByRole('button', { name: 'yes' }))
      rerender(field(positive, { saving: true }))
      const failed = { n: 1, failed: true, message: '書けません' }
      rerender(field(positive, { error: '書けません', result: failed }))
      rerender(field({ ...positive, value: '他で書いた答え' }, { result: failed }))
      expect(screen.getByRole('textbox')).toHaveValue('書きかけ')
      expect(screen.getByText(/確定した答えが変わりました/)).toBeInTheDocument()
      // 候補を選んで保存できたら, その答えで上書きする (保存を終えた描画が, 答えが変わる描画より先に来ても)
      fireEvent.click(screen.getByRole('button', { name: 'yes' }))
      expect(onAnswer).toHaveBeenLastCalledWith('yes')
      const other = { ...positive, value: '他で書いた答え' }
      rerender(field(other, { saving: true, result: failed }))
      const ok = { n: 2, failed: false, message: null }
      rerender(field(other, { result: ok }))
      rerender(field({ ...positive, value: 'yes' }, { result: ok }))
      expect(screen.getByRole('textbox')).toHaveValue('yes')
      expect(screen.getByRole('textbox')).toHaveAttribute('readonly')
      expect(screen.queryByText(/確定した答えが変わりました/)).not.toBeInTheDocument()
      expect(localStorage.length).toBe(0)
      // 選んだ候補には, 節の一覧の印の読み上げとそろえて「(回答済み)」を付ける
      expect(screen.getByRole('button', { name: 'yes (回答済み)' })).toBeInTheDocument()
    })
  })

  it('日本語の変換を確定する Enter では保存せず, 変換の後の Enter で保存する', () => {
    const name: Question = {
      ...OUTPUT,
      id: 'problem.pain',
      kind: 'text',
      title: '何に困っていますか',
      choices: [],
      value: null,
      answered: false,
    }
    const onAnswer = vi.fn()
    render(
      <QuestionField
        question={name}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={onAnswer}
      />,
    )
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '傘を' } })
    // 変換中の Enter (isComposing か, Safari の keyCode 229)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(onAnswer).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '傘を持っていくか' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onAnswer).toHaveBeenLastCalledWith('傘を持っていくか')
  })

  it('手元のデータはファイルの名前だけを出し, 全体のパスはたたんだ「場所」の中に出す', () => {
    const source: Question = {
      id: 'data.source',
      section: 5,
      kind: 'source',
      title: '手元のデータはどこにありますか',
      help: '',
      required: false,
      choices: [],
      value: '/work/data/sales.csv',
      answered: true,
      applies: true,
      multiline: false,
    }
    render(
      <QuestionField
        question={source}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={vi.fn()}
        onAttach={vi.fn()}
      />,
    )
    const place = screen.getByText('場所').closest('details')!
    expect(place.open).toBe(false)
    expect(within(place).getByText('/work/data/sales.csv')).toBeInTheDocument()
    // 欄の本体はファイルの名前だけ (全体のパスは「場所」の中の 1 か所だけ)
    expect(screen.getByText('sales.csv')).toBeInTheDocument()
    expect(screen.getAllByText('/work/data/sales.csv')).toHaveLength(1)
  })

  it('画像か音声の組として読んだら, 式の名前がどのフォルダのものかを出す', () => {
    const source: Question = {
      ...OUTPUT,
      id: 'data.source',
      kind: 'source',
      title: '手元のデータはどこにありますか',
      choices: [],
      value: '/work/photos',
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    const { rerender } = render(
      <QuestionField
        question={source}
        {...props}
        pairs={{
          kind: 'image',
          count: 1400,
          items: [
            { name: 'image', folder: 'blur' },
            { name: 'sharp', folder: 'sharp' },
          ],
        }}
      />,
    )
    expect(
      screen.getByText(
        '画像の組として読みました（1,400 組）。式では、image が「blur」、sharp が「sharp」の画像です。',
      ),
    ).toBeInTheDocument()

    // 組でないデータには出さない
    rerender(<QuestionField question={source} {...props} />)
    expect(screen.queryByText(/組として読みました/)).not.toBeInTheDocument()
  })

  it('種類の違う組では, 式の名前ごとに種類を添える. 種類を渡さないバックエンドでも出せる', () => {
    const source: Question = {
      ...OUTPUT,
      id: 'data.source',
      kind: 'source',
      title: '手元のデータはどこにありますか',
      choices: [],
      value: '/work/stereo',
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    const { rerender } = render(
      <QuestionField
        question={source}
        {...props}
        pairs={{
          kind: 'image',
          count: 240,
          items: [
            { name: 'image', folder: 'left', kind: 'image' },
            { name: 'right', folder: 'right', kind: 'image' },
            { name: 'cloud', folder: 'cloud', kind: 'pointcloud' },
          ],
        }}
      />,
    )
    expect(
      screen.getByText(
        '画像と点群の組として読みました（240 組）。式では、image が「left」の画像、right が「right」の画像、cloud が「cloud」の点群です。',
      ),
    ).toBeInTheDocument()

    // 種類の無い項目は, 組の種類とみなす
    rerender(
      <QuestionField
        question={source}
        {...props}
        pairs={{ kind: 'audio', count: 60, items: [{ name: 'audio', folder: 'mix' }] }}
      />,
    )
    expect(
      screen.getByText('音声の組として読みました（60 組）。式では、audio が「mix」の音声です。'),
    ).toBeInTheDocument()
  })

  it('数値の配列は, 中の配列の名前と 1 件の形を出す. 多ければ残りの数にする', () => {
    const source: Question = {
      ...OUTPUT,
      id: 'data.source',
      kind: 'source',
      title: '手元のデータはどこにありますか',
      choices: [],
      value: '/work/arm.npz',
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    const arrays = [
      { name: 'observations', shape: [7] },
      { name: 'images', shape: [64, 64, 3] },
      { name: 'rewards', shape: [1] },
    ]
    const { rerender } = render(<QuestionField question={source} {...props} arrays={arrays} />)
    expect(
      screen.getByText('1 件の形は、observations が 7、images が 64 × 64 × 3、rewards が 1 です。'),
    ).toBeInTheDocument()

    // 一覧が長いデータ
    rerender(
      <QuestionField
        question={source}
        {...props}
        arrays={Array.from({ length: 9 }, (_, i) => ({ name: `v${i}`, shape: [i + 2] }))}
      />,
    )
    expect(
      screen.getByText(
        '1 件の形は、v0 が 2、v1 が 3、v2 が 4、v3 が 5、v4 が 6、v5 が 7 です（ほかに 3 つ）。',
      ),
    ).toBeInTheDocument()
  })

  it('画像や数値の配列は件で数え, 表だけを行と列で数える', () => {
    const source: Question = {
      ...OUTPUT,
      id: 'data.source',
      kind: 'source',
      title: '手元のデータはどこにありますか',
      choices: [],
      value: '/work/photos',
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    const overview = {
      rows: 4000,
      columns: 10,
      sampled: false,
      sample_rows: 4000,
      start: null,
      end: null,
      interval_seconds: null,
    }
    const client = new QueryClient()
    const shown = (kind: string) => (
      <QueryClientProvider client={client}>
        <QuestionField question={source} {...props} overview={{ ...overview, kind }} />
      </QueryClientProvider>
    )
    const { rerender } = render(shown('array'))
    expect(screen.getByText(/^4,000 件（array）$/)).toBeInTheDocument()
    rerender(shown('table'))
    expect(screen.getByText(/^4,000 行、10 列（table）$/)).toBeInTheDocument()
  })

  it('手元のデータの場所が誤っている間も, 欄にエラーを出して外せる', () => {
    const onDetach = vi.fn()
    vi.stubGlobal('confirm', () => true)
    const source: Question = {
      id: 'data.source',
      section: 5,
      kind: 'source',
      title: '手元のデータはどこにありますか',
      help: '',
      required: false,
      choices: [],
      value: 123,
      answered: true,
      applies: true,
      multiline: false,
    }
    const props = { columns: [], saving: false, error: null, onAnswer: vi.fn(), onDetach }
    const broken = { level: 'error' as const, id: 'data.source', message: '場所の形のエラー' }
    const { rerender } = render(
      <QuestionField question={source} findings={[broken]} onAttach={vi.fn()} {...props} />,
    )
    expect(screen.getByText(/場所が誤っています/)).toBeInTheDocument()
    expect(screen.getByText(/場所の形のエラー/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'データを入れ直す' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'データを外す' }))
    expect(onDetach).toHaveBeenCalled()

    // エラーが無く入れていなければ, 外す道は出さない
    rerender(
      <QuestionField
        question={{ ...source, value: null, answered: false }}
        findings={[]}
        onAttach={vi.fn()}
        {...props}
      />,
    )
    expect(screen.getByRole('group', { name: '手元のデータはどこにありますか' })).toHaveTextContent(
      /^-$/,
    )
    expect(screen.queryByRole('button', { name: 'データを外す' })).not.toBeInTheDocument()
    vi.unstubAllGlobals()
  })

  it('1 行の欄は, 前の答えの改行を空白にして出し, 直すと空白のまま保存する', () => {
    const onAnswer = vi.fn()
    const owner: Question = {
      id: 'issue.owner',
      section: 1,
      kind: 'text',
      title: '誰の課題ですか',
      help: '',
      required: true,
      choices: [],
      value: '店長\n副店長',
      answered: true,
      applies: true,
      multiline: false,
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer }
    const { rerender } = render(<QuestionField question={owner} {...props} />)
    const box = screen.getByRole('textbox')
    expect(box).toHaveValue('店長 副店長')
    // 直さずに確定すると保存しない
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(onAnswer).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '修正' }))
    fireEvent.change(box, { target: { value: '店長 副店長 と本部' } })
    fireEvent.click(screen.getByRole('button', { name: '確定' }))
    expect(onAnswer).toHaveBeenCalledWith('店長 副店長 と本部')

    // 複数行の欄は改行のまま出す
    rerender(
      <QuestionField question={{ ...owner, id: 'issue.pain', multiline: true }} {...props} />,
    )
    expect(screen.getByRole('textbox')).toHaveValue('店長\n副店長')
  })

  it('直すところが残る答えには回答済みの印を出さず, 見直すところだけなら出す', () => {
    const props = { columns: [], saving: false, error: null, onAnswer: vi.fn() }
    const finding = { id: OUTPUT.id, message: '出力の形を見直してください。' }
    const { rerender } = render(
      <QuestionField question={OUTPUT} findings={[{ ...finding, level: 'error' }]} {...props} />,
    )
    expect(screen.queryByText('回答済み')).not.toBeInTheDocument()

    rerender(
      <QuestionField question={OUTPUT} findings={[{ ...finding, level: 'warning' }]} {...props} />,
    )
    expect(screen.getByText('回答済み')).toBeInTheDocument()
  })

  it('確認の一覧を作れないときは, 答えた問いに回答済みの印を出さない', () => {
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    render(<QuestionField question={OUTPUT} unchecked {...props} />)
    expect(screen.queryByText('回答済み')).not.toBeInTheDocument()
  })

  it('式を書く欄は, 使える名前と見本を出し, 写すで見本の行を欄に書き足す', () => {
    const question: Question = {
      ...OUTPUT,
      id: 'ml.parts.0.compose.terms',
      kind: 'text',
      choices: [],
      value: '力: sum(a^2)',
      multiline: true,
      examples: [{ write: '費用: sum(c * p^2)', means: '小さくするもの。' }],
      known: [
        { name: 'a', text: 'a: 求める 9' },
        { name: 'x', text: 'x, t: 0..1' },
        { name: 't', text: 'x, t: 0..1' },
        { name: 'f', text: 'f = a * 2' },
        { name: 'c', text: 'データの列' },
        { name: 'p', text: 'データの列' },
      ],
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <QuestionField
          question={question}
          columns={[]}
          findings={[]}
          saving={false}
          error={null}
          onAnswer={vi.fn()}
        />
      </QueryClientProvider>,
    )
    const names = screen.getByRole('list', { name: '使える名前' })
    expect(
      within(names)
        .getAllByRole('listitem')
        .map((item) => item.textContent),
    ).toEqual(['a: 求める 9', 'x, t: 0..1', 'f = a * 2', 'cデータの列', 'pデータの列'])
    const box = screen.getByRole('textbox')
    expect(box).toHaveAttribute('rows', '6')
    expect(screen.getByText('a: 求める 9')).toBeInTheDocument()

    fireEvent.click(screen.getByText('書き方の見本'))
    fireEvent.click(screen.getByRole('button', { name: '「費用: sum(c * p^2)」を欄に写す' }))

    expect(box).toHaveValue('力: sum(a^2)\n費用: sum(c * p^2)')
  })

  it('答えた問いには回答済みの印 (読み上げは「回答済み」) を出し, 答えていない問いには出さない', () => {
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer: vi.fn() }
    const { rerender } = render(<QuestionField question={OUTPUT} {...props} />)
    expect(screen.getByText('回答済み')).toHaveClass('sr-only')
    expect(screen.queryByText('答えた')).not.toBeInTheDocument()
    rerender(<QuestionField question={{ ...OUTPUT, value: null, answered: false }} {...props} />)
    expect(screen.queryByText('回答済み')).not.toBeInTheDocument()
  })

  it('任意のはいかいいえの問いは, 答えた後に外せる (答えていなければ出さない)', () => {
    const onAnswer = vi.fn()
    const gpu: Question = {
      id: 'ml.gpu',
      section: 7,
      kind: 'boolean',
      title: 'GPU (CUDA) が必要ですか',
      help: '',
      required: false,
      choices: [],
      value: true,
      answered: true,
      applies: true,
      multiline: false,
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer }
    const { rerender } = render(<QuestionField question={gpu} {...props} />)
    expect(screen.getByLabelText('はい')).toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '答えを外す' }))
    expect(onAnswer).toHaveBeenCalledWith(null)
    rerender(<QuestionField question={{ ...gpu, value: null, answered: false }} {...props} />)
    expect(screen.queryByRole('button', { name: '答えを外す' })).not.toBeInTheDocument()
  })

  it('今のやり方の書き方は問いの選択肢と欄で描き, 使えない保存した書き方は印を付けて残す', () => {
    const onAnswer = vi.fn()
    const periods = [{ key: 'periods', label: '期の数 k (1 以上の整数)', required: true }]
    const baseline: Question = {
      id: 'action.current',
      section: 7,
      kind: 'baseline',
      title: '今のやり方をデータでどう書きますか',
      help: '',
      required: false,
      choices: [
        { value: 'lag', label: 'k 期前と同じ', fields: periods },
        {
          value: 'column',
          label: '今のやり方の値の列',
          fields: [{ key: 'column', label: '今のやり方の値の列', required: true }],
        },
      ],
      value: { type: 'lag', periods: 7 },
      answered: true,
      applies: true,
      multiline: false,
    }
    const props = { columns: [], findings: [], saving: false, error: null, onAnswer }
    const { rerender } = render(<QuestionField question={baseline} {...props} />)
    const select = screen.getByRole('combobox')
    expect(select).toHaveValue('lag')
    // 選ばない選択肢は「-」で, 保存で答えが消える注意は見える文で欄につなぐ
    expect(screen.getByRole('option', { name: '-' })).toHaveValue('')
    expect(screen.getByText('「-」を選んで保存すると、答えが消えます。')).toBeVisible()
    expect(select).toHaveAccessibleDescription(/答えが消えます/)
    // 期の数の欄の名前は ML-Quest の欄から. 変えると保存できる
    const box = screen.getByLabelText('期の数 k (1 以上の整数)')
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    fireEvent.change(box, { target: { value: '14' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    expect(onAnswer).toHaveBeenCalledWith({ type: 'lag', periods: '14' })

    // 選ぶと振り分けの型では lag は選択肢に無い. 保存した値は「(使えません)」で残す
    rerender(
      <QuestionField
        question={{
          ...baseline,
          value: { type: 'lag', periods: 3 },
          choices: baseline.choices.slice(1),
        }}
        {...props}
      />,
    )
    expect(screen.getByRole('option', { name: 'lag（使えません）' })).toBeInTheDocument()
    expect(screen.getByRole('combobox')).toHaveValue('lag')
    expect(screen.getByText(/今の意思決定の型では使えません/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存' })).toBeDisabled()
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'column' } })
    expect(screen.getByLabelText('今のやり方の値の列')).toBeInTheDocument()
  })

  describe('複数選ぶ問い', () => {
    const SHAPES: Question = {
      ...OUTPUT,
      id: 'ml.parts.0.shapes',
      kind: 'choices',
      title: 'どんな形で出しますか',
      required: false,
      choices: [
        { value: 'class', label: 'クラス' },
        { value: 'three_d', label: '3D の形 (点群、メッシュ、Gaussian)' },
        { value: 'text', label: 'テキスト' },
      ],
      value: null,
      answered: false,
    }
    const show = (question: Question) => {
      const onAnswer = vi.fn()
      const view = render(
        <QuestionField
          question={question}
          columns={[]}
          findings={[]}
          saving={false}
          error={null}
          onAnswer={onAnswer}
        />,
      )
      return { onAnswer, ...view }
    }
    const chosen = () =>
      within(screen.getByRole('list', { name: '選んだもの' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    afterEach(() => localStorage.clear())

    it('押すと選び, もう一度押すと外れ, 確定するまで保存しない', () => {
      const { onAnswer } = show(SHAPES)
      const shape = screen.getByRole('checkbox', { name: '3D の形' })
      // 括弧の中の説明は, 名前の下に出して選択肢の説明として結ぶ
      expect(shape).toHaveAccessibleDescription('点群、メッシュ、Gaussian')
      expect(screen.getByRole('button', { name: '確定' })).toBeDisabled()
      fireEvent.click(screen.getByRole('checkbox', { name: 'テキスト' }))
      fireEvent.click(shape)
      fireEvent.click(screen.getByRole('checkbox', { name: 'クラス' }))
      fireEvent.click(screen.getByRole('checkbox', { name: 'クラス' }))
      // 選んだものは, 値 (英字) でなく名前で, 選択肢の順に並ぶ
      expect(chosen()).toEqual(['3D の形', 'テキスト'])
      expect(onAnswer).not.toHaveBeenCalled()
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(onAnswer).toHaveBeenCalledTimes(1)
      expect(onAnswer).toHaveBeenCalledWith(['three_d', 'text'])
    })

    it('選択肢に無いものを自分の言葉で足せ, 消せる. 足し忘れたものも確定で送る', () => {
      const { onAnswer } = show(SHAPES)
      const box = screen.getByLabelText('選択肢に無いもの')
      fireEvent.change(box, { target: { value: 'カメラの位置' } })
      // 日本語の変換を確定する Enter では足さない
      fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
      expect(screen.queryByRole('list', { name: '選んだもの' })).toBeNull()
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(chosen()).toEqual(['カメラの位置'])
      expect(box).toHaveValue('')
      // 選択肢の名前を書いたら, 自分の言葉でなく選択肢を選ぶ
      fireEvent.change(box, { target: { value: 'クラス' } })
      fireEvent.click(screen.getByRole('button', { name: '足す' }))
      expect(screen.getByRole('checkbox', { name: 'クラス' })).toBeChecked()
      fireEvent.click(screen.getByRole('button', { name: '「カメラの位置」を外す' }))
      expect(chosen()).toEqual(['クラス'])
      // 外したボタンが消えても, 隣の選んだものに focus が残る
      expect(screen.getByRole('button', { name: '「クラス」を外す' })).toHaveFocus()
      fireEvent.change(box, { target: { value: 'におい' } })
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(onAnswer).toHaveBeenCalledWith(['class', 'におい'])
    })

    it('確定した後は選んだものだけを出し, 「修正」で開いて, 全て外すと答えを消す', () => {
      const { onAnswer } = show({ ...SHAPES, value: ['three_d', 'におい'], answered: true })
      expect(chosen()).toEqual(['3D の形', 'におい'])
      expect(screen.queryByRole('checkbox')).toBeNull()
      expect(screen.queryByRole('button', { name: /を外す$/ })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '修正' }))
      expect(screen.getByRole('checkbox', { name: '3D の形' })).toBeChecked()
      fireEvent.click(screen.getByRole('button', { name: '「3D の形」を外す' }))
      fireEvent.click(screen.getByRole('button', { name: '「におい」を外す' }))
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(onAnswer).toHaveBeenCalledWith(null)
    })

    it('足していない自分の言葉も書きかけとして残し, 開き直すと戻り, 確定か「やめる」で消す', () => {
      const answered = { ...SHAPES, value: ['three_d'], answered: true }
      const page = (
        <QuestionField
          question={answered}
          columns={[]}
          findings={[]}
          saving={false}
          error={null}
          onAnswer={vi.fn()}
          problemId="aaaaaaaaaaaa"
        />
      )
      const typed = () => screen.getByLabelText('選択肢に無いもの')
      const leaving = () => {
        const event = new Event('beforeunload', { cancelable: true })
        window.dispatchEvent(event)
        return event.defaultPrevented
      }
      const first = render(page)
      fireEvent.click(screen.getByRole('button', { name: '修正' }))
      expect(leaving()).toBe(false)
      fireEvent.change(typed(), { target: { value: 'におい' } })
      expect(leaving()).toBe(true)
      first.unmount()
      // 開き直すと, 書ける形のまま文が戻る
      const second = render(page)
      expect(typed()).toHaveValue('におい')
      expect(screen.getByText('未保存')).toBeInTheDocument()
      // 選んだものを変えていなくても, 文を消す前に確認する
      const confirm = vi.fn(() => false)
      vi.stubGlobal('confirm', confirm)
      fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
      expect(typed()).toHaveValue('におい')
      confirm.mockReturnValue(true)
      fireEvent.click(screen.getByRole('button', { name: 'やめる' }))
      expect(confirm).toHaveBeenCalledTimes(2)
      vi.unstubAllGlobals()
      second.unmount()
      const third = render(page)
      expect(screen.queryByLabelText('選択肢に無いもの')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '修正' }))
      fireEvent.change(typed(), { target: { value: 'におい' } })
      fireEvent.click(screen.getByRole('button', { name: '確定' }))
      expect(
        localStorage.getItem('pathfinder-draft:aaaaaaaaaaaa:ml.parts.0.shapes#typed'),
      ).toBeNull()
      third.unmount()
    })

    it('選択肢が多い問いだけに探す欄を出し, 名前と説明から探せる', () => {
      const { unmount } = show(SHAPES)
      expect(screen.queryByRole('searchbox')).toBeNull()
      unmount()
      const many = Array.from({ length: 24 }, (_, i) => ({
        value: `v${i}`,
        label: `形 ${i} (説明 ${i})`,
      }))
      show({ ...SHAPES, choices: many })
      const search = screen.getByRole('searchbox', {
        name: '「どんな形で出しますか」の選択肢を探す',
      })
      fireEvent.change(search, { target: { value: '説明 23' } })
      expect(screen.getAllByRole('checkbox')).toHaveLength(1)
      expect(screen.getByText('24 個のうち 1 個')).toBeInTheDocument()
      fireEvent.change(search, { target: { value: '無い言葉' } })
      expect(screen.getByText(/当てはまる選択肢はありません。/)).toBeInTheDocument()
    })
  })

  describe('ほかの段から受け取るものの問い', () => {
    const USES: Question = {
      ...OUTPUT,
      id: 'ml.parts.1.uses',
      kind: 'uses',
      title: 'ほかの段から何を受け取りますか',
      required: false,
      choices: [
        { value: 'representation', label: '表現 (潜在ベクトル、埋め込み)' },
        { value: 'model', label: '学習済みのモデル (固定して使う)' },
      ],
      parts: ['潜在空間'],
      value: null,
      answered: false,
    }
    const show = (question: Question, extra: { problemId?: string } = {}) => {
      const onAnswer = vi.fn()
      const view = render(
        <QuestionField
          question={question}
          columns={[]}
          findings={[]}
          saving={false}
          error={null}
          onAnswer={onAnswer}
          {...extra}
        />,
      )
      return { onAnswer, ...view }
    }
    const pick = (box: HTMLElement, value: string) => fireEvent.change(box, { target: { value } })
    const confirm = () => fireEvent.click(screen.getByRole('button', { name: '確定' }))
    afterEach(() => localStorage.clear())

    it('選べる段が 1 つなら選んでおき, 何をとどう使うかを書いて確定で保存する', () => {
      const { onAnswer } = show(USES)
      expect(screen.getByRole('group', { name: USES.title })).toBeInTheDocument()
      expect(screen.getByLabelText('どの段の（1 件目）')).toHaveValue('潜在空間')
      // 段を選んであるだけなら, 確定するものも消すものも無い
      expect(screen.getByRole('button', { name: '確定' })).toBeDisabled()
      expect(screen.queryByRole('button', { name: '1 件目を消す' })).toBeNull()
      pick(screen.getByLabelText('何を（1 件目）'), 'representation')
      pick(screen.getByLabelText('どう使うか（任意）（1 件目）'), '固定して入力に')
      expect(onAnswer).not.toHaveBeenCalled()
      confirm()
      expect(onAnswer).toHaveBeenCalledTimes(1)
      expect(onAnswer).toHaveBeenCalledWith([
        { part: '潜在空間', gives: 'representation', how: '固定して入力に' },
      ])
    })

    it('段が 2 つ以上なら選ばせ, 足りない項目があれば保存せずにそこへ移る', () => {
      const { onAnswer } = show({ ...USES, parts: ['潜在空間', '教師'] })
      const part = screen.getByLabelText('どの段の（1 件目）')
      expect(part).toHaveValue('')
      pick(screen.getByLabelText('何を（1 件目）'), 'model')
      confirm()
      expect(onAnswer).not.toHaveBeenCalled()
      expect(part).toHaveFocus()
      expect(part).toBeInvalid()
      expect(part).toHaveAccessibleDescription('どの段から受け取るかを選んでください。')
      pick(part, '教師')
      expect(part).toBeValid()
      confirm()
      expect(onAnswer).toHaveBeenCalledWith([{ part: '教師', gives: 'model' }])
    })

    it('選択肢に無いものは自分の言葉で書く. 書いていなければ保存せずに書く欄へ移る', () => {
      const { onAnswer } = show(USES)
      const gives = screen.getByLabelText('何を（1 件目）')
      const own = within(gives).getByRole('option', { name: '自分の言葉で書く' })
      pick(gives, (own as HTMLOptionElement).value)
      const box = screen.getByLabelText('受け取るもの（1 件目）')
      expect(box).toHaveFocus()
      confirm()
      expect(onAnswer).not.toHaveBeenCalled()
      expect(box).toHaveAccessibleDescription('何を受け取るかを書いてください。')
      pick(box, '話者の平均')
      confirm()
      expect(onAnswer).toHaveBeenCalledWith([{ part: '潜在空間', gives: '話者の平均' }])
    })

    it('足すと足した行へ, 消すと残った行へ移り, 空の行は送らない', () => {
      const { onAnswer } = show(USES)
      const add = screen.getByRole('button', { name: 'もう 1 つ足す' })
      // 空の行があるうちは増やさない
      fireEvent.click(add)
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
      expect(screen.getByLabelText('何を（1 件目）')).toHaveFocus()
      pick(screen.getByLabelText('何を（1 件目）'), 'representation')
      fireEvent.click(add)
      expect(screen.getByLabelText('何を（2 件目）')).toHaveFocus()
      pick(screen.getByLabelText('何を（2 件目）'), 'model')
      fireEvent.click(screen.getByRole('button', { name: '1 件目を消す' }))
      expect(screen.getAllByRole('listitem')).toHaveLength(1)
      expect(screen.getByLabelText('何を（1 件目）')).toHaveFocus()
      fireEvent.click(add)
      confirm()
      expect(onAnswer).toHaveBeenCalledWith([{ part: '潜在空間', gives: 'model' }])
    })

    it('確定した後は言葉で並べ, 「修正」で開いて, 全て消すと答えを消す', () => {
      const { onAnswer } = show({
        ...USES,
        value: [
          { part: '潜在空間', gives: 'representation', how: '固定して入力に' },
          { part: '潜在空間', gives: '話者の平均' },
        ],
        answered: true,
      })
      expect(screen.getAllByRole('listitem').map((item) => item.textContent)).toEqual([
        '「潜在空間」の表現 (固定して入力に)',
        '「潜在空間」の話者の平均',
      ])
      expect(screen.queryByRole('combobox')).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '修正' }))
      expect(screen.getByLabelText('受け取るもの（2 件目）')).toHaveValue('話者の平均')
      fireEvent.click(screen.getByRole('button', { name: '2 件目を消す' }))
      fireEvent.click(screen.getByRole('button', { name: '1 件目を消す' }))
      confirm()
      expect(onAnswer).toHaveBeenCalledWith(null)
    })

    it('「自分の言葉で書く」に替えると前に選んだ値は消え, 1 行の欄の Enter で確定する', () => {
      const { onAnswer } = show(USES)
      const gives = screen.getByLabelText('何を（1 件目）')
      pick(gives, 'model')
      const own = within(gives).getByRole('option', { name: '自分の言葉で書く' })
      pick(gives, (own as HTMLOptionElement).value)
      const box = screen.getByLabelText('受け取るもの（1 件目）')
      expect(box).toHaveValue('')
      pick(box, '話者の平均')
      fireEvent.keyDown(box, { key: 'Enter' })
      expect(onAnswer).toHaveBeenCalledWith([{ part: '潜在空間', gives: '話者の平均' }])
    })

    it('使い方の欄の Enter でも確定する. 日本語の変換中と, 何も書いていない欄では確定しない', () => {
      const { onAnswer } = show(USES)
      const how = screen.getByLabelText('どう使うか（任意）（1 件目）')
      fireEvent.keyDown(how, { key: 'Enter' })
      expect(how).toBeInTheDocument()
      expect(onAnswer).not.toHaveBeenCalled()
      pick(screen.getByLabelText('何を（1 件目）'), 'model')
      fireEvent.keyDown(how, { key: 'Enter', isComposing: true })
      expect(onAnswer).not.toHaveBeenCalled()
      fireEvent.keyDown(how, { key: 'Enter' })
      expect(onAnswer).toHaveBeenCalledWith([{ part: '潜在空間', gives: 'model' }])
    })

    it('選んだものを全て空に戻すと, 未保存の印が消える', () => {
      show(USES, { problemId: 'aaaaaaaaaaaa' })
      const gives = screen.getByLabelText('何を（1 件目）')
      pick(gives, 'model')
      expect(screen.getByText('未保存')).toBeInTheDocument()
      pick(gives, '')
      expect(screen.queryByText('未保存')).toBeNull()
      expect(localStorage.length).toBe(0)
    })

    it('1 件目を空に戻しても, 足した 2 件目の欄は残る', () => {
      show(USES)
      pick(screen.getByLabelText('何を（1 件目）'), 'model')
      fireEvent.click(screen.getByRole('button', { name: /もう 1 つ足す/ }))
      pick(screen.getByLabelText('何を（1 件目）'), '')
      expect(screen.getByLabelText('何を（2 件目）')).toBeInTheDocument()
    })

    it('足りない項目のエラーは, 「やめる」で消える', () => {
      vi.stubGlobal('confirm', () => true)
      show({ ...USES, parts: ['潜在空間', '教師'] })
      pick(screen.getByLabelText('何を（1 件目）'), 'model')
      confirm()
      expect(screen.getByText('どの段から受け取るかを選んでください。')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '1 件目を消す' }))
      expect(screen.queryByText('どの段から受け取るかを選んでください。')).toBeNull()
      vi.unstubAllGlobals()
    })

    describe('書いている間に段が変わったとき', () => {
      const field = (parts: string[], onAnswer = vi.fn()) => (
        <QuestionField
          question={{ ...USES, parts }}
          columns={[]}
          findings={[]}
          saving={false}
          error={null}
          onAnswer={onAnswer}
          problemId="aaaaaaaaaaaa"
        />
      )

      it('段の名前を変えると, 書きかけも新しい名前になり, そのまま確定できる', () => {
        const onAnswer = vi.fn()
        const { rerender } = render(field(['1 段目', '教師'], onAnswer))
        pick(screen.getByLabelText('どの段の（1 件目）'), '1 段目')
        pick(screen.getByLabelText('何を（1 件目）'), 'model')
        rerender(field(['潜在空間', '教師'], onAnswer))
        expect(screen.getByLabelText('どの段の（1 件目）')).toHaveValue('潜在空間')
        confirm()
        expect(onAnswer).toHaveBeenCalledWith([{ part: '潜在空間', gives: 'model' }])
      })

      it('段だけを選んで, その段を消すと, 未保存の印が消える', () => {
        const { rerender } = render(field(['潜在空間', '教師']))
        pick(screen.getByLabelText('どの段の（1 件目）'), '教師')
        expect(screen.getByText('未保存')).toBeInTheDocument()
        rerender(field(['潜在空間']))
        expect(screen.queryByText('未保存')).toBeNull()
      })

      it('受け取り元の段を消すと, 別の段に替えずに選び直させる. 書いた使い方は残す', () => {
        const onAnswer = vi.fn()
        const { rerender } = render(field(['潜在空間', '教師'], onAnswer))
        pick(screen.getByLabelText('どの段の（1 件目）'), '教師')
        pick(screen.getByLabelText('何を（1 件目）'), 'model')
        pick(screen.getByLabelText('どう使うか（任意）（1 件目）'), '蒸留する')
        rerender(field(['潜在空間'], onAnswer))
        const part = screen.getByLabelText('どの段の（1 件目）')
        expect(part).toHaveValue('')
        expect(within(part).queryByRole('option', { name: '教師' })).toBeNull()
        confirm()
        expect(onAnswer).not.toHaveBeenCalled()
        expect(part).toHaveFocus()
        pick(part, '潜在空間')
        confirm()
        expect(onAnswer).toHaveBeenCalledWith([
          { part: '潜在空間', gives: 'model', how: '蒸留する' },
        ])
      })
    })

    it('確定していない行は, 開き直しても残る', () => {
      const { unmount } = show(USES, { problemId: 'aaaaaaaaaaaa' })
      pick(screen.getByLabelText('何を（1 件目）'), 'model')
      unmount()
      show(USES, { problemId: 'aaaaaaaaaaaa' })
      expect(screen.getByLabelText('何を（1 件目）')).toHaveValue('model')
      expect(screen.getByText('未保存')).toBeInTheDocument()
    })
  })

  it('知らない形の問いは, 答えを読むだけにして, 押せる欄を出さない', () => {
    const onAnswer = vi.fn()
    render(
      <QuestionField
        question={{
          ...OUTPUT,
          kind: 'map' as unknown as Question['kind'],
          value: { left: 1 },
        }}
        columns={[]}
        findings={[]}
        saving={false}
        error={null}
        onAnswer={onAnswer}
      />,
    )
    const box = screen.getByRole('textbox', { name: '出力の形は何ですか' })
    expect(box).toHaveAttribute('readonly')
    expect((box as HTMLTextAreaElement).value).toContain('"left": 1')
    expect(screen.getByText(/この問いの答え方にまだ対応していません。/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  describe('使えるデータの列の読み込み', () => {
    const COLUMNS: Question = {
      ...OUTPUT,
      id: 'information.columns',
      kind: 'list',
      title: '使えるデータの列はどれですか',
      choices: [],
      value: null,
      answered: false,
    }
    /** ファイルを選ぶダイアログの一覧は返らないまま待たせる */
    const show = (dataAttached: boolean, onReadColumns: (path?: string) => void) => {
      vi.stubGlobal(
        'fetch',
        vi.fn(() => new Promise<Response>(() => {})),
      )
      render(
        <QueryClientProvider client={new QueryClient()}>
          <QuestionField
            question={COLUMNS}
            columns={[]}
            findings={[]}
            saving={false}
            error={null}
            onAnswer={vi.fn()}
            onReadColumns={onReadColumns}
            dataAttached={dataAttached}
          />
        </QueryClientProvider>,
      )
    }
    const original = HTMLDialogElement.prototype.showModal
    beforeAll(() => {
      // jsdom の dialog は showModal を持たない
      HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
        this.setAttribute('open', '')
      }
    })
    afterAll(() => {
      HTMLDialogElement.prototype.showModal = original
    })
    afterEach(() => vi.unstubAllGlobals())

    it('手元のデータが入っていれば, ダイアログを開かず入れたデータから直に読む', () => {
      const onRead = vi.fn()
      show(true, onRead)
      expect(screen.queryByRole('button', { name: 'データのファイルから読む' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '入れたデータから読む' }))
      expect(onRead).toHaveBeenCalledWith()
      expect(screen.queryByRole('dialog')).toBeNull()
    })

    it('手元のデータが入っていても, 別のファイルから読む道が残る', () => {
      const onRead = vi.fn()
      show(true, onRead)
      const other = screen.getByRole('button', { name: '別のファイルから読む' })
      expect(other).toHaveAccessibleDescription(/別の表のファイル/)
      fireEvent.click(other)
      expect(screen.getByRole('dialog', { name: 'データのファイルを選ぶ' })).toBeInTheDocument()
      expect(onRead).not.toHaveBeenCalled()
    })

    it('手元のデータが入っていなければ, ファイルを選ぶダイアログを開く', () => {
      const onRead = vi.fn()
      show(false, onRead)
      expect(screen.queryByRole('button', { name: '別のファイルから読む' })).toBeNull()
      expect(screen.queryByRole('button', { name: '入れたデータから読む' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'データのファイルから読む' }))
      expect(screen.getByRole('dialog', { name: 'データのファイルを選ぶ' })).toBeInTheDocument()
      expect(onRead).not.toHaveBeenCalled()
    })
  })
})
