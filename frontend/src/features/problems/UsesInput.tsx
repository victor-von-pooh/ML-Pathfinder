import clsx from 'clsx'
import { Plus, Trash2 } from 'lucide-react'
import { useEffect, useRef, type KeyboardEvent } from 'react'

import type { Question } from '../../api/types'
import { Button, FieldError } from '../../components/common'
import { describedBy } from '../../components/common-utils'
import {
  BLANK_USE,
  blankUse,
  fieldId,
  receivedWords,
  type Missing,
  type UseRow,
} from '../../lib/uses'

/** 欄の見た目 */
const FIELD = 'h-8 w-full min-w-0 rounded-lg border border-line bg-surface px-2 text-sm'

/** 受け取るものを自分の言葉で書く選択肢の値 (ML-Quest の値と重ならないもの) */
const OWN_WORDS = '\u0000own'

/**
 * ほかの段から受け取るものの欄. 1 件ごとに, どの段の, 何を, どう使うか (任意) を選んで並べる. 受け取るものは
 * 選択肢に無ければ自分の言葉で書く. 確定した後は, 受け取るものを文で並べる. 確定と修正のボタンは親が下に置く
 *
 * @param question - 問い (parts は選べる段の名前)
 * @param rows - 書いている行
 * @param editing - 書ける形か
 * @param saving - 保存しているか
 * @param missing - 確定を押したときに足りなかった項目 (無ければ null)
 * @param errorId - この問いの保存のエラーの id
 * @param nextId - 「次に答える問い」の印の id
 * @param onChange - 行を変える
 * @param onSubmit - 確定する (1 行の欄で Enter を押したとき)
 */
export function UsesInput({
  question,
  rows,
  editing,
  saving,
  missing,
  errorId,
  nextId,
  onChange,
  onSubmit,
}: {
  question: Question
  rows: UseRow[]
  editing: boolean
  saving: boolean
  missing: Missing | null
  errorId?: string
  nextId?: string
  onChange: (rows: UseRow[]) => void
  onSubmit: () => void
}) {
  const { choices } = question
  const parts = question.parts ?? []
  // 行を足すか外した後と, 確定で足りない項目があったときに, focus を移す入力 (描いた後の effect で移す)
  const focusing = useRef<string | null>(null)
  useEffect(() => {
    if (focusing.current === null) return
    document.getElementById(focusing.current)?.focus()
    focusing.current = null
  })
  // 確定を押すたびに missing は新しい値になる (同じ項目が足りないままでも, もう一度移る)
  useEffect(() => {
    if (missing) document.getElementById(missing.target)?.focus()
  }, [missing])
  if (!editing)
    return (
      <ul
        aria-labelledby={`t-${question.id}`}
        aria-describedby={describedBy(errorId, nextId)}
        className="flex flex-col gap-1.5"
      >
        {rows.map((row, index) => (
          <li
            key={index}
            className="rounded-lg border border-line bg-surface-2 px-2.5 py-1.5 text-sm break-words"
          >
            {receivedWords(choices, row)}
          </li>
        ))}
      </ul>
    )
  // 何も書いていなければ, 空の 1 件を出しておく (足すボタンを押さずに書き始められるように)
  const only = parts.length === 1 ? (parts[0] ?? '') : ''
  // 段を選んでいない行は, 選べる段が 1 つならその段にする. 書いた後に段が無くなった行は, 別の段のものに
  // 替わらないように, 選んでいないまま出す
  const shown = (rows.length > 0 ? rows : [BLANK_USE]).map((row) =>
    blankUse(row, parts) ? { ...row, part: row.part || only } : row,
  )
  // 日本語の変換を確定する Enter では確定しない
  const submit = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    onSubmit()
  }
  const update = (index: number, patch: Partial<UseRow>) =>
    onChange(shown.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  const add = () => {
    // 空の行があれば, 増やさずにそこへ移る
    const blank = shown.findIndex((row) => blankUse(row, parts))
    const at = blank < 0 ? shown.length : blank
    const target = fieldId(question, at, only ? 'gives' : 'part')
    if (blank >= 0) {
      document.getElementById(target)?.focus()
      return
    }
    focusing.current = target
    onChange([...shown, { ...BLANK_USE, part: only }])
  }
  const drop = (index: number) => {
    // 押したボタンが消えるので, 同じ場所に来る行 (無ければ前の行) の最初の入力へ移る
    const at = Math.max(0, Math.min(index, shown.length - 2))
    focusing.current = fieldId(question, at, only ? 'gives' : 'part')
    onChange(shown.filter((_, i) => i !== index))
  }
  return (
    <div
      role="group"
      aria-labelledby={`t-${question.id}`}
      aria-describedby={describedBy(errorId, nextId)}
      aria-busy={saving}
      className="@container flex flex-col items-start gap-2"
    >
      <ol className="flex w-full flex-col gap-2" aria-labelledby={`t-${question.id}`}>
        {shown.map((row, index) => {
          const known = choices.some((choice) => choice.value === row.gives)
          const own = row.own || (row.gives !== '' && !known)
          const lacks = missing?.row === index ? missing.field : null
          const errorOf = `m-${question.id}-${index}`
          // 同じ名前の欄が行の数だけ並ぶので, 読み上げでは何件目かを添える
          const order = <span className="sr-only">{`（${index + 1} 件目）`}</span>
          return (
            <li key={index} className="flex items-start gap-1 rounded-lg border border-line p-2">
              <div className="grid min-w-0 flex-1 gap-2 @min-[26rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                <div>
                  <label htmlFor={fieldId(question, index, 'part')} className="text-xs text-ink-2">
                    どの段の{order}
                  </label>
                  <select
                    id={fieldId(question, index, 'part')}
                    value={row.part}
                    aria-invalid={lacks === 'part'}
                    aria-describedby={lacks === 'part' ? errorOf : undefined}
                    onChange={(event) => update(index, { part: event.target.value })}
                    className={FIELD}
                  >
                    {(!only || row.part === '') && <option value="">選ぶ</option>}
                    {parts.map((part) => (
                      <option key={part} value={part}>
                        {part}
                      </option>
                    ))}
                  </select>
                  {lacks === 'part' && (
                    <FieldError id={errorOf}>どの段から受け取るかを選んでください。</FieldError>
                  )}
                </div>
                <div>
                  <label htmlFor={fieldId(question, index, 'gives')} className="text-xs text-ink-2">
                    何を{order}
                  </label>
                  <select
                    id={fieldId(question, index, 'gives')}
                    value={own ? OWN_WORDS : row.gives}
                    aria-invalid={lacks === 'gives' && !own}
                    aria-describedby={lacks === 'gives' && !own ? errorOf : undefined}
                    onChange={(event) => {
                      const { value } = event.target
                      if (value !== OWN_WORDS) return update(index, { gives: value, own: false })
                      // 選んだら, すぐに書けるように書く欄へ移る
                      focusing.current = fieldId(question, index, 'own')
                      update(index, { gives: '', own: true })
                    }}
                    className={FIELD}
                  >
                    <option value="">選ぶ</option>
                    {choices.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                    <option value={OWN_WORDS}>自分の言葉で書く</option>
                  </select>
                  {own && (
                    <input
                      id={fieldId(question, index, 'own')}
                      aria-label={`受け取るもの（${index + 1} 件目）`}
                      aria-invalid={lacks === 'gives'}
                      aria-describedby={lacks === 'gives' ? errorOf : undefined}
                      value={row.gives}
                      placeholder="受け取るものを書く"
                      onChange={(event) => update(index, { gives: event.target.value, own: true })}
                      onKeyDown={submit}
                      className={clsx(FIELD, 'mt-1.5')}
                    />
                  )}
                  {lacks === 'gives' && (
                    <FieldError id={errorOf}>
                      {own
                        ? '何を受け取るかを書いてください。'
                        : '何を受け取るかを選んでください。'}
                    </FieldError>
                  )}
                </div>
                <div className="@min-[26rem]:col-span-2">
                  <label htmlFor={fieldId(question, index, 'how')} className="text-xs text-ink-2">
                    どう使うか（任意）{order}
                  </label>
                  <input
                    id={fieldId(question, index, 'how')}
                    value={row.how}
                    placeholder="例: 固定して入力に"
                    onChange={(event) => update(index, { how: event.target.value })}
                    onKeyDown={submit}
                    className={FIELD}
                  />
                </div>
              </div>
              {(shown.length > 1 || !blankUse(row, parts)) && (
                <Button
                  variant="ghost"
                  icon={Trash2}
                  aria-label={`${index + 1} 件目を消す`}
                  onClick={() => drop(index)}
                />
              )}
            </li>
          )
        })}
      </ol>
      <Button icon={Plus} onClick={add}>
        もう 1 つ足す
      </Button>
    </div>
  )
}
