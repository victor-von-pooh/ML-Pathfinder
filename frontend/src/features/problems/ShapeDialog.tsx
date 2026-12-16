import clsx from 'clsx'
import { Plus, Trash2 } from 'lucide-react'
import { useId, useState } from 'react'

import type { Shape } from '../../api/types'
import { Badge, Button, Dialog, ErrorBox } from '../../components/common'
import { useNameOf } from '../../lib/useNames'
import {
  COMPARES,
  draftOptions,
  draftProblems,
  headerText,
  initialDraft,
  isShaped,
  noteText,
  sampleValues,
  widthOf,
  withHeaderRow,
  type DeriveDraft,
  type ShapeDraft,
} from '../../lib/shape'

const INPUT = 'rounded-lg border border-line bg-surface px-2 text-sm'

/** 見えている行の 1 行の短い文 (先頭のセルから) */
function rowPreview(row: string[]): string {
  if (row.length === 0) return '（空の行）'
  const text = row
    .map((cell) => cell.trim())
    .filter((cell) => cell !== '')
    .slice(0, 4)
    .join('、')
  return text === '' ? '（空の欄だけの行）' : text.length > 40 ? `${text.slice(0, 40)}…` : text
}

/** 見えている行の役目 (列の名前の行, データの行, 読まない行) */
function rowRole(draft: ShapeDraft, index: number): 'header' | 'data' | 'skip' {
  if (index === draft.headerRow) return 'header'
  return index >= draft.dataStart ? 'data' : 'skip'
}

/**
 * 「読み方を決める」: そのままでは表として読めない CSV (気象庁の CSV など) の, 列の名前の行,
 * データの始まる行, 使う列, 列の名前, 作る列を選ぶダイアログ. 最初は ML-EDA の案 (入れたデータ
 * の読み方を変えるときは今の読み方) を入れておき, そのまま「この読み方で読む」で読める
 */
export function ShapeDialog({
  fileName,
  shape,
  current,
  fromPart,
  changing,
  reason,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  /** ファイルの名前 */
  fileName: string
  shape: Shape
  /** 入れたデータの今の読み方 (読み方を変えるとき) か他の段の読み方 (新しく入れるときは null) */
  current: Record<string, unknown> | null
  /** current を取った他の段の名前 (他の段の読み方でなければ null) */
  fromPart: string | null
  /** 入れたデータの読み方を変えるか (「読み方を変える」で開いたか) */
  changing: boolean
  /** 開いた理由 (読めなかったエラーの文. 案で開いたときと読み方を変えるときは null) */
  reason: string | null
  busy: boolean
  error: unknown
  onClose: () => void
  onSubmit: (options: Record<string, unknown>) => void
}) {
  // 読み込みの設定と作る列の欄の名前は ML-EDA の表 (/api/names) から引く
  const optionName = useNameOf('options')
  const paramName = useNameOf('params')
  const [draft, setDraft] = useState(() => initialDraft(shape, current))
  const [showAll, setShowAll] = useState(false)
  const base = useId()
  const width = widthOf(shape)
  const problems = draftProblems(draft, paramName)
  const unused = draft.used.filter((on) => !on).length
  const usedPositions = draft.used.flatMap((on, p) => (on ? [p] : []))
  const shown = Array.from({ length: width }, (_, p) => p).filter((p) => showAll || draft.used[p])
  const setRule = (index: number, rule: Partial<DeriveDraft>) =>
    setDraft({
      ...draft,
      derive: draft.derive.map((r, i) => (i === index ? { ...r, ...rule } : r)),
    })
  // 列の名前の行より後の行だけを, データの始まる行に選べる
  const starts = shape.rows
    .map((_, i) => i)
    .filter((i) => draft.headerRow === null || i > draft.headerRow)

  return (
    <Dialog title={`読み方を決める: ${fileName}`} onClose={onClose} busy={busy} wide>
      <div className="flex flex-col gap-5 text-sm">
        {fromPart ? (
          <p>
            {`「${fromPart}」の段で決めた読み方を入れてあります。` +
              'このままでよければ、一番下の「この読み方で読む」を押してください。'}
          </p>
        ) : changing ? (
          <p>
            {(isShaped(current) ? '今の読み方です。' : 'アプリが選んだ読み方が入っています。') +
              '選び直して「この読み方で読む」を押すと、データを読み直します。'}
          </p>
        ) : (
          <div className="flex flex-col gap-1">
            <p>
              {'このファイルは、先頭に説明の行があるなど、そのままでは表として読めません。' +
                'ファイルを直さなくても、ここで読み方を決めれば読み込めます。'}
            </p>
            <p>
              下には、アプリが選んだ読み方が最初から入っています。このままでよければ、一番下の「この読み方で読む」を押してください。
            </p>
          </div>
        )}
        {reason && <ErrorBox error={reason} live={false} />}

        <section aria-labelledby={`${base}-rows`} className="flex flex-col gap-2">
          <h3 id={`${base}-rows`} className="font-medium">
            {`1. ${optionName('header')}と${optionName('data_start')}`}
          </h3>
          <p className="text-xs text-ink-2">
            ファイルの先頭の {shape.rows.length}{' '}
            行を出しています。左の番号は、ファイルの上から何行目かを表します。
          </p>
          <div className="flex flex-wrap gap-4">
            <label className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
              {optionName('header')}
              <select
                value={draft.headerRow ?? ''}
                onChange={(event) =>
                  setDraft(
                    withHeaderRow(
                      shape,
                      draft,
                      event.target.value === '' ? null : Number(event.target.value),
                    ),
                  )
                }
                className={clsx(INPUT, 'h-8 max-w-full min-w-0 sm:max-w-[24rem]')}
              >
                <option value="">無し（列の名前は自分で付ける）</option>
                {shape.rows.map((row, i) =>
                  row.length === 0 ? null : (
                    <option key={i} value={i}>
                      {i + 1} 行目：{rowPreview(row)}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label className="flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
              {optionName('data_start')}
              <select
                value={draft.dataStart}
                onChange={(event) => setDraft({ ...draft, dataStart: Number(event.target.value) })}
                className={clsx(INPUT, 'h-8 max-w-full min-w-0 sm:max-w-[24rem]')}
              >
                {starts.map((i) => (
                  <option key={i} value={i}>
                    {i + 1} 行目：{rowPreview(shape.rows[i] ?? [])}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="max-h-72 relative overflow-auto rounded-lg border border-line">
            <table className="text-xs">
              <caption className="sr-only">ファイルの先頭の行</caption>
              <tbody>
                {shape.rows.map((row, i) => {
                  const role = rowRole(draft, i)
                  return (
                    <tr
                      key={i}
                      className={clsx(
                        'border-b border-line/60',
                        role === 'header' && 'bg-accent/10 font-medium',
                        role === 'skip' && 'text-ink-3',
                      )}
                    >
                      <th scope="row" className="px-2 py-1 text-right font-normal text-ink-3">
                        {i + 1}
                      </th>
                      <td className="px-2 py-1 whitespace-nowrap">
                        {role === 'header' ? (
                          <Badge tone="done" mark={false}>
                            {optionName('columns')}
                          </Badge>
                        ) : role === 'data' ? (
                          <Badge tone="todo" mark={false}>
                            データ
                          </Badge>
                        ) : (
                          <span>読まない</span>
                        )}
                      </td>
                      {row.length === 0 ? (
                        <td className="px-2 py-1 text-ink-3">（空の行）</td>
                      ) : (
                        row.map((cell, j) => (
                          <td key={j} className="max-w-40 truncate px-2 py-1 whitespace-nowrap">
                            {cell}
                          </td>
                        ))
                      )}
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby={`${base}-columns`} className="flex flex-col gap-2">
          <h3 id={`${base}-columns`} className="font-medium">
            {`2. 使う列と${optionName('columns')}`}
          </h3>
          <p className="text-xs text-ink-2">
            {`名前は、${optionName('header')}の文字のままでも、rain のような短い英字の名前に変えてもかまいません。` +
              'この後の問いや学習では、ここで付けた名前で列を選びます。'}
          </p>
          {unused > 0 && (
            <label className="flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={showAll}
                onChange={(event) => setShowAll(event.target.checked)}
              />
              使わない列（{unused} 列）も見る
            </label>
          )}
          <div className="max-h-80 relative overflow-auto rounded-lg border border-line">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-surface-2 text-left">
                <tr>
                  <th scope="col" className="px-2 py-1">
                    使う
                  </th>
                  <th scope="col" className="px-2 py-1">
                    列
                  </th>
                  <th scope="col" className="px-2 py-1">
                    {`${optionName('header')}の文字`}
                  </th>
                  <th scope="col" className="px-2 py-1">
                    補足の行の文字
                  </th>
                  <th scope="col" className="px-2 py-1">
                    値の見本
                  </th>
                  <th scope="col" className="px-2 py-1">
                    名前
                  </th>
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => {
                  const header = headerText(shape, draft.headerRow, p)
                  const label = `${p + 1} 列目（${header || '名前なし'}）`
                  return (
                    <tr
                      key={p}
                      className={clsx('border-t border-line/60', !draft.used[p] && 'text-ink-3')}
                    >
                      <td className="px-2 py-1">
                        <input
                          type="checkbox"
                          aria-label={`${label}を使う`}
                          checked={draft.used[p] ?? false}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              used: draft.used.map((on, i) =>
                                i === p ? event.target.checked : on,
                              ),
                            })
                          }
                        />
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap">{p + 1} 列目</td>
                      <td className="px-2 py-1">{header || '-'}</td>
                      <td className="px-2 py-1">
                        {noteText(shape, draft.headerRow, draft.dataStart, p) || '-'}
                      </td>
                      <td className="px-2 py-1 whitespace-nowrap">
                        {sampleValues(shape, draft.dataStart, p).join('、') || '-'}
                      </td>
                      <td className="px-2 py-1">
                        <input
                          aria-label={`${label}の名前`}
                          value={draft.names[p] ?? ''}
                          disabled={!draft.used[p]}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              names: draft.names.map((n, i) => (i === p ? event.target.value : n)),
                            })
                          }
                          className={clsx(INPUT, 'h-7 w-full min-w-32')}
                        />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby={`${base}-derive`} className="flex flex-col gap-2">
          <h3 id={`${base}-derive`} className="font-medium">
            3. 作る列（無くても読めます）
          </h3>
          <p className="text-xs text-ink-2">
            {'条件に合う行は 1、合わない行は 0 になる列を足せます。' +
              '例えば、降水量が 1 以上なら 1 になる列 umbrella を作ると、' +
              '傘が要るかを当てる問題の目的変数に選べます。元の値が空の行は、空のままです。'}
          </p>
          {draft.derive.map((rule, i) => (
            <div
              key={i}
              role="group"
              aria-label={`${i + 1} 番目の作る列`}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-line px-3 py-2"
            >
              <input
                aria-label={paramName('name')}
                placeholder={`${paramName('name')}（例: umbrella）`}
                value={rule.name}
                onChange={(event) => setRule(i, { name: event.target.value })}
                className={clsx(INPUT, 'h-8 w-56')}
              />
              <span>：</span>
              <select
                aria-label="元の列"
                value={rule.position ?? ''}
                onChange={(event) =>
                  setRule(i, {
                    position: event.target.value === '' ? null : Number(event.target.value),
                  })
                }
                className={clsx(INPUT, 'h-8 max-w-60')}
              >
                <option value="">元の列を選ぶ</option>
                {usedPositions.map((p) => (
                  <option key={p} value={p}>
                    {draft.names[p] || `${p + 1} 列目`}
                  </option>
                ))}
              </select>
              <span>が</span>
              <input
                aria-label={paramName('value')}
                placeholder="値"
                value={rule.value}
                onChange={(event) => setRule(i, { value: event.target.value })}
                className={clsx(INPUT, 'h-8 w-24')}
              />
              <select
                aria-label={paramName('compare')}
                value={rule.compare}
                onChange={(event) => setRule(i, { compare: event.target.value })}
                className={clsx(INPUT, 'h-8')}
              >
                {COMPARES.map((c) => (
                  <option key={c.value} value={c.value}>
                    {c.label}
                  </option>
                ))}
              </select>
              <span>なら 1、それ以外は 0</span>
              <Button
                variant="ghost"
                icon={Trash2}
                onClick={() =>
                  setDraft({ ...draft, derive: draft.derive.filter((_, j) => j !== i) })
                }
              >
                消す
              </Button>
            </div>
          ))}
          <div>
            <Button
              icon={Plus}
              onClick={() =>
                setDraft({
                  ...draft,
                  derive: [...draft.derive, { name: '', position: null, compare: '>=', value: '' }],
                })
              }
            >
              作る列を足す
            </Button>
          </div>
        </section>

        {problems.length > 0 && (
          <ul role="status" className="list-disc pl-5 text-xs text-critical-text">
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        )}
        {error !== null && error !== undefined && <ErrorBox error={error} />}
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Button
            variant="primary"
            disabled={busy || problems.length > 0}
            onClick={() => onSubmit(draftOptions(shape, draft))}
          >
            この読み方で読む
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            やめる
          </Button>
          {busy && (
            <span role="status" className="text-xs text-ink-3">
              読んでいます…
            </span>
          )}
        </div>
      </div>
    </Dialog>
  )
}
