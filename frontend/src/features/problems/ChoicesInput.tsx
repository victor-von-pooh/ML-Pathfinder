import clsx from 'clsx'
import { Plus, X } from 'lucide-react'
import { useState, type KeyboardEvent, type MouseEvent } from 'react'

import type { Question } from '../../api/types'
import { Button } from '../../components/common'
import { describedBy } from '../../components/common-utils'
import {
  choiceWords,
  chosenName,
  orderedValues,
  searchChoices,
  typedValue,
} from '../../lib/choices'

/** 探す欄を出す選択肢の数 (これより少なければ, 並びを見るだけで探せる) */
const SEARCH_FROM = 11

/** 選んだもの 1 つの見た目 */
const CHIP = 'inline-flex max-w-full items-center gap-1 rounded-full border px-2.5 py-0.5 text-sm'

/**
 * 複数選ぶ問いの欄. 選んだものを上に並べ, その下で選択肢を押して選ぶ (もう一度押すと外れる). 選択肢に
 * 無いものは自分の言葉で足す. 確定した後は選んだものだけを出す (選択肢が 24 個ある問いもあり, 出したままだと
 * 次の問いが下へ離れるため). 確定と修正のボタンは親が下に置く
 *
 * @param question - 問い
 * @param values - 選んでいるもの (選択肢の値と自分の言葉)
 * @param typed - 自分の言葉を書く欄の, まだ足していない文
 * @param editing - 選べる形か
 * @param saving - 保存しているか
 * @param errorId - この問いの保存のエラーの id
 * @param nextId - 「次に答える問い」の印の id
 * @param onChange - 選んでいるものを変える
 * @param onType - 自分の言葉を書く欄の文を変える
 */
export function ChoicesInput({
  question,
  values,
  typed,
  editing,
  saving,
  errorId,
  nextId,
  onChange,
  onType,
}: {
  question: Question
  values: string[]
  typed: string
  editing: boolean
  saving: boolean
  errorId?: string
  nextId?: string
  onChange: (values: string[]) => void
  onType: (text: string) => void
}) {
  const [search, setSearch] = useState('')
  const { choices } = question
  const searchable = choices.length >= SEARCH_FROM
  const shown = searchable ? searchChoices(choices, search) : choices
  const fieldId = `q-${question.id}`
  const toggle = (value: string) =>
    onChange(
      values.includes(value)
        ? values.filter((v) => v !== value)
        : orderedValues(choices, [...values, value]),
    )
  // 外したものの隣へ focus を移す (押したボタンが消えるため. 隣が無ければ最初の入力へ)
  const drop = (event: MouseEvent, value: string) => {
    const item = event.currentTarget.closest('li')
    const beside = item?.nextElementSibling ?? item?.previousElementSibling
    const target = beside?.querySelector<HTMLElement>('button') ?? document.getElementById(fieldId)
    toggle(value)
    target?.focus()
  }
  const add = () => {
    const value = typedValue(choices, typed)
    if (value === '') return
    if (!values.includes(value)) onChange(orderedValues(choices, [...values, value]))
    onType('')
  }
  // 日本語の変換を確定する Enter では足さない (Safari で変換中の Enter は keyCode 229)
  const enter = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return
    event.preventDefault()
    add()
  }
  return (
    <div
      role="group"
      aria-labelledby={`t-${question.id}`}
      aria-describedby={describedBy(errorId, nextId)}
      aria-busy={saving}
      className="@container flex flex-col gap-2"
    >
      {values.length > 0 ? (
        <div className="flex flex-wrap items-baseline gap-2">
          <span id={`c-${question.id}`} className="text-xs text-ink-2">
            選んだもの
          </span>
          <ul
            aria-labelledby={`c-${question.id}`}
            className="flex min-w-0 flex-1 flex-wrap gap-1.5"
          >
            {values.map((value) => {
              const name = chosenName(choices, value)
              const own = !choices.some((choice) => choice.value === value)
              return (
                <li
                  key={value}
                  className={clsx(
                    CHIP,
                    'border-accent bg-accent-soft text-accent-text',
                    own && 'border-dashed',
                  )}
                >
                  <span className="min-w-0 break-words">{name}</span>
                  {editing && (
                    <button
                      type="button"
                      aria-label={`「${name}」を外す`}
                      onClick={(event) => drop(event, value)}
                      className="-mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full hover:bg-surface"
                    >
                      <X className="size-3.5" aria-hidden />
                    </button>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        !editing && <p className="text-sm text-ink-3">まだ選んでいません。</p>
      )}
      {editing && (
        <>
          {searchable && (
            <div className="flex flex-wrap items-center gap-2">
              <input
                id={fieldId}
                type="search"
                aria-label={`「${question.title}」の選択肢を探す`}
                placeholder="選択肢を探す"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                // 探す欄の Enter で, 外側の操作を動かさない
                onKeyDown={(event) => event.key === 'Enter' && event.preventDefault()}
                className="h-8 w-56 max-w-full rounded-lg border border-line bg-surface px-2 text-sm"
              />
              <span role="status" className="text-xs text-ink-3">
                {search.trim() !== '' && `${choices.length} 個のうち ${shown.length} 個`}
              </span>
            </div>
          )}
          {shown.length > 0 ? (
            <ul className="grid gap-1.5 @min-[28rem]:grid-cols-2">
              {shown.map((choice, index) => {
                const { name, hint } = choiceWords(choice.label)
                const checked = values.includes(choice.value)
                const id = `${question.id}-${choice.value}`
                return (
                  <li key={choice.value}>
                    <label
                      className={clsx(
                        'flex h-full cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-1.5 hover:border-accent',
                        checked ? 'border-accent bg-accent-soft' : 'border-line bg-surface',
                      )}
                    >
                      <input
                        type="checkbox"
                        id={!searchable && index === 0 ? fieldId : undefined}
                        // 読み上げの名前は選択肢の名前だけにし, 括弧の説明は後から読ませる
                        aria-labelledby={`cn-${id}`}
                        aria-describedby={describedBy(hint !== '' && `ch-${id}`)}
                        checked={checked}
                        onChange={() => toggle(choice.value)}
                        className="mt-1 shrink-0"
                      />
                      <span className="min-w-0">
                        <span id={`cn-${id}`} className="block text-sm">
                          {name}
                        </span>
                        {hint !== '' && (
                          <span id={`ch-${id}`} className="block text-xs text-ink-2">
                            {hint}
                          </span>
                        )}
                      </span>
                    </label>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="text-xs text-ink-2">
              当てはまる選択肢はありません。下の欄に、自分の言葉で書いて足せます。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor={`own-${question.id}`} className="text-xs text-ink-2">
              選択肢に無いもの
            </label>
            <input
              id={`own-${question.id}`}
              value={typed}
              placeholder="自分の言葉で書く"
              onChange={(event) => onType(event.target.value)}
              onKeyDown={enter}
              className="h-8 w-56 max-w-full flex-1 rounded-lg border border-line bg-surface px-2 text-sm"
            />
            <Button icon={Plus} disabled={typed.trim() === ''} onClick={add}>
              足す
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
