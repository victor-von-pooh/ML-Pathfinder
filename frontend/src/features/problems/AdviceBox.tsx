import { Loader2 } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'

import { useApi } from '../../api/client'
import type { Question } from '../../api/types'
import { Button, ErrorBox } from '../../components/common'

/** 初めから入れておく質問 (何を聞けばよいか迷わず, そのまま送れるように) */
const FIRST_MESSAGE = 'この問題では、何を入れるとよいですか？'

/** 質問の長さの上限 (backend の MAX_MESSAGE と同じ) */
const MAX_MESSAGE = 500

/** 送った質問 1 つと, その返事かエラー (どちらも無ければ, 返事を待っている) */
interface Exchange {
  message: string
  text?: string
  error?: unknown
}

/**
 * 迷っている問いに何を入れるとよいかを, PC の中で動く LLM に質問する欄. 返事を見せるだけで,
 * 答えの欄には入れない (何を入れるかは, 使う人が決めるため)
 *
 * @param open - 欄を見せるか (閉じても, 前の質問と返事は残す)
 */
export function AdviceBox({
  problemId,
  question,
  open,
}: {
  problemId: string
  question: Question
  open: boolean
}) {
  const api = useApi()
  const inputId = useId()
  const [exchanges, setExchanges] = useState<Exchange[]>([])
  const [message, setMessage] = useState(FIRST_MESSAGE)
  const field = useRef<HTMLTextAreaElement>(null)
  const last = exchanges.at(-1)
  const waiting = last !== undefined && last.text === undefined && last.error === undefined
  // 開いたら, すぐに質問を書けるようにする. 初めから入れた質問は選んでおき, 書き始めたら置き換わるようにする
  useEffect(() => {
    if (!open || !field.current) return
    field.current.focus()
    if (field.current.value === FIRST_MESSAGE) field.current.select()
  }, [open])
  const send = async () => {
    const sent = message.trim()
    if (sent === '' || waiting) return
    setExchanges([...exchanges, { message: sent }])
    setMessage('')
    field.current?.focus()
    let result: Partial<Exchange>
    try {
      result = { text: (await api.advise(problemId, question.id, sent)).text }
    } catch (error) {
      result = { error }
      // 書き直さずに送り直せるように戻す (待つ間に次の質問を書いていれば, そちらを残す)
      setMessage((now) => (now === '' ? sent : now))
    }
    // 返事が返るまで次を送れないので, 最後の 1 つが今の質問
    setExchanges((now) => [...now.slice(0, -1), { message: sent, ...result }])
  }
  return (
    <div
      role="group"
      aria-label={`${question.title} の相談`}
      hidden={!open}
      className="mb-3 rounded-lg border border-line bg-surface-2 p-3 text-sm"
    >
      <div role="log" aria-label="質問と返事">
        {exchanges.map((exchange, index) => (
          // 質問は後ろに足すだけで並びは変わらないので, 順番を key にする
          <div key={index} className="mb-3 flex flex-col items-start gap-2">
            <p className="max-w-[85%] self-end rounded-lg bg-accent-soft px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
              <span className="sr-only">質問: </span>
              {exchange.message}
            </p>
            {exchange.error !== undefined ? (
              <ErrorBox live={false} error={exchange.error} />
            ) : (
              <p className="max-w-[85%] rounded-lg border border-line bg-surface px-3 py-2 whitespace-pre-wrap [overflow-wrap:anywhere]">
                <span className="sr-only">返事: </span>
                {exchange.text ?? (
                  <span className="flex items-center gap-2 text-ink-2">
                    <Loader2
                      className="size-4 shrink-0 animate-spin motion-reduce:animate-none"
                      aria-hidden
                    />
                    返事を書いています… (30 秒ほどかかることがあります)
                  </span>
                )}
              </p>
            )}
          </div>
        ))}
      </div>
      <label htmlFor={inputId} className="mb-1 block text-xs text-ink-2">
        相談したいこと
      </label>
      <div className="flex items-end gap-2">
        <textarea
          ref={field}
          id={inputId}
          rows={1}
          maxLength={MAX_MESSAGE}
          value={message}
          aria-describedby={`${inputId}-note`}
          onChange={(event) => setMessage(event.target.value)}
          // Enter で送り, Shift + Enter で改行する. 日本語の変換を確定する Enter では送らない (Safari で
          // 変換中の Enter は keyCode 229)
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.shiftKey) return
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            event.preventDefault()
            void send()
          }}
          className="min-h-8 w-full resize-none rounded-lg border border-line bg-surface px-2 py-1.5 text-sm [field-sizing:content]"
        />
        <Button
          className="shrink-0"
          disabled={waiting || message.trim() === ''}
          onClick={() => void send()}
        >
          送る
        </Button>
      </div>
      <p id={`${inputId}-note`} className="mt-2 text-xs text-ink-3">
        PC の中で動く LLM
        が、確定した答えを読んで返事を書きます。間違うこともあります。前の質問は覚えていないので、聞きたいことは
        1 回ごとに全て書いてください。
      </p>
    </div>
  )
}
