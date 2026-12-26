import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { useState } from 'react'

import { useApi } from '../../api/client'
import type { Finding, PartType, PartTypePair, Problem } from '../../api/types'
import { Badge, Button, ErrorBox } from '../../components/common'
import { isTodo } from '../../lib/findings'

/** 答えを直した段で型を入れ直す前の確認の文 */
export const RESET_CONFIRM = '直した答えを、型の答えに戻します。よろしいですか。'

/** 後ろに段がある段で, 選べる型が少ない理由 */
const FORMER_NOTE = 'この段の結果を後ろの段が受け取るので、表の列を予測する型だけを選べます。'

/**
 * 問いの答えを, 型の答えの一覧と同じ「<短い名前>: <答え>」の形で書く. 短い名前は問いの題の
 * 括弧の中 (無ければ題), 答えは選択肢の文そのまま
 *
 * @param problem - 問題
 * @param id - 問いの識別子
 */
function answerText(problem: Problem, id: string): string {
  const question = problem.questions.find((q) => q.id === id)
  if (!question) return id
  const value = question.value
  const name = /\(([^()]+)\)$/.exec(question.title)?.[1] ?? question.title
  const label =
    value === null || value === undefined
      ? '（答えていません）'
      : (question.choices.find((c) => c.value === value)?.label ??
        (typeof value === 'boolean' ? (value ? 'はい' : 'いいえ') : String(value)))
  return `${name}: ${label}`
}

/**
 * 5 の節の段ごとの問いの頭 (手元に残したいものの問いの前) に出す「型」の欄. よくある答えの組み合わせを
 * カードで選ぶと, 役割から問題の種類までの答えがまとめて入る. 7 問ほどを 1 つずつ選ぶのは重いため.
 * どの型にも近くない人は, 選ばずに次の問いへ進む. 問いに答え始めたら, カードは 1 行に畳む
 */
export function PartTypeCard({
  problem,
  index,
  pair,
  former,
  opened,
  onOpen,
  onSaved,
  onJump,
}: {
  problem: Problem
  /** 段の番号 */
  index: number
  /** 段で選べる型と選んでいる型 */
  pair: PartTypePair
  /** 後ろに段がある段か */
  former: boolean
  /** 型が答えを入れた問いを開いているか */
  opened: boolean
  /** 「答えを直す」で, 型が答えを入れた問いを開く */
  onOpen: () => void
  /** 型を入れた後の問題 (新しく出たエラーがあれば「直すところ」に並べる) */
  onSaved: (view: Problem) => void
  /** 指摘された問いへ移る (指摘の識別子を渡す) */
  onJump: (findingId: string) => void
}) {
  const api = useApi()
  const { state, types } = pair
  // カードを並べ直しているか (「型を変える」と「型から選ぶ」)
  const [picking, setPicking] = useState(false)
  // 型を入れた後に新しく出たエラー
  const [raised, setRaised] = useState<Finding[]>([])
  const choose = useMutation({
    mutationFn: (type: string | null) => api.choosePartType(problem.id, index, type),
    onSuccess: (view) => {
      // まだ答えていない問いは問いの「必須」の印で分かるので, 直すところだけを並べる
      const before = new Set(
        problem.findings.filter((f) => f.level === 'error').map((f) => `${f.id}\n${f.message}`),
      )
      setRaised(
        view.findings.filter(
          (f) =>
            f.level === 'error' &&
            !isTodo(view.questions, f) &&
            !before.has(`${f.id}\n${f.message}`),
        ),
      )
      setPicking(false)
      onSaved(view)
    },
  })
  const pick = (type: string | null) => {
    // 直した答えは黙って型の答えに戻るので, 型を入れ直す前に確認する
    if (type !== null && state.changed.length > 0 && !window.confirm(RESET_CONFIRM)) return
    choose.mutate(type)
  }
  const chosen = state.value === null ? undefined : types.find((t) => t.value === state.value)
  // 型を選ばずに, 手元に残したいものか役割に自分で答えたか
  const answering = problem.questions.some(
    (q) =>
      (q.id === `ml.parts.${index}.keeps` || q.id === `ml.parts.${index}.role`) &&
      q.answered &&
      !q.derived,
  )
  const showCards = picking || (!chosen && !state.manual && !answering)
  return (
    <section
      aria-label="型"
      // カードを 2 列にするかは画面でなく欄の幅で決める (問いの列が狭い画面でカードが細くならないように)
      className="@container mt-3 rounded-lg border border-line bg-surface-2 px-3 py-3 text-sm"
    >
      <h4 className="font-medium">型</h4>
      {showCards ? (
        <>
          <p className="text-xs text-ink-2">
            近い型を選ぶと、この段の問いの答えがまとめて入ります。
            {!picking && 'どれにも近くなければ、選ばずに次の問いへ進んでください。'}
          </p>
          {former && <p className="mt-1 text-xs text-ink-2">{FORMER_NOTE}</p>}
          <ul aria-label="型の並び" className="mt-2 grid gap-2 @min-[26rem]:grid-cols-2">
            {types.map((type: PartType) => (
              <li key={type.value}>
                <button
                  type="button"
                  disabled={choose.isPending}
                  // 「型を変える」で並べ直したときは, 今の型に印を付ける
                  aria-pressed={chosen ? type.value === chosen.value : undefined}
                  onClick={() => pick(type.value)}
                  className={clsx(
                    'h-full w-full rounded-lg border bg-surface px-3 py-2 text-left hover:border-accent disabled:opacity-60',
                    type.value === chosen?.value ? 'border-2 border-accent' : 'border-line',
                  )}
                >
                  <span className="block font-medium">
                    {type.label}
                    {type.value === chosen?.value && (
                      <span className="ml-2 text-xs font-normal text-accent-text">今の型</span>
                    )}
                  </span>
                  <span className="block text-xs text-ink-2">{type.description}</span>
                </button>
              </li>
            ))}
            {/* 選んだ型が違ったときに, 型を外して, 手元に残したいものの問いから書く道 */}
            {chosen && (
              <li>
                <button
                  type="button"
                  disabled={choose.isPending}
                  onClick={() => pick(null)}
                  className="h-full w-full rounded-lg border border-dashed border-line px-3 py-2 text-left text-ink-2 hover:border-accent disabled:opacity-60"
                >
                  どれにも近くない（型を外して、1 つずつ答える）
                </button>
              </li>
            )}
          </ul>
          {picking && (
            <Button variant="ghost" className="mt-2" onClick={() => setPicking(false)}>
              やめる
            </Button>
          )}
        </>
      ) : chosen ? (
        <div className="mt-2 rounded-lg border border-accent bg-surface px-3 py-2">
          <p className="flex flex-wrap items-center gap-2 font-medium">
            {chosen.label}
            {state.changed.length > 0 && <Badge tone="warn">答えを直した</Badge>}
          </p>
          <ul aria-label="型の答え" className="mt-1 text-xs text-ink-2">
            {chosen.shown.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {state.changed.length > 0 && (
            <div className="mt-2 text-xs">
              <p className="text-ink-2">型と違う答え</p>
              <ul aria-label="型と違う答え" className="list-disc pl-5">
                {state.changed.map((id) => (
                  <li key={id}>{answerText(problem, id)}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            <Button onClick={() => setPicking(true)}>型を変える</Button>
            {!opened && <Button onClick={onOpen}>答えを直す</Button>}
          </div>
        </div>
      ) : (
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <p className="flex-1 text-xs text-ink-2">問いに 1 つずつ答えています。</p>
          <Button onClick={() => setPicking(true)}>型から選ぶ</Button>
        </div>
      )}
      {raised.length > 0 && (
        <div className="mt-2 text-xs">
          <p className="text-ink-2">型を選んだので、次の点を直してください。</p>
          <ul aria-label="型を入れて出た直すところ" className="mt-1 flex flex-col gap-1">
            {raised.map((f) => (
              <li key={`${f.id}:${f.message}`} className="flex flex-wrap items-center gap-2">
                <span className="flex-1">{f.message}</span>
                <Button variant="ghost" onClick={() => onJump(f.id)}>
                  問いへ
                </Button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {choose.error && <ErrorBox error={choose.error} />}
    </section>
  )
}
