import { useMutation } from '@tanstack/react-query'
import clsx from 'clsx'
import { FolderOutput, Plus, Trash2 } from 'lucide-react'
import { useState } from 'react'

import { useApi } from '../../api/client'
import type { Problem } from '../../api/types'
import { Badge, Button, ErrorBox } from '../../components/common'
import { isChained, partLabel } from '../../lib/parts'
import { useShortPath } from '../../lib/useShortPath'

/**
 * 段の一覧と, 段を足す, 消す, 段ごとに学習のプロジェクトを書き出す操作 (5 の節の頭に出す).
 * 1 回の予測で答えが出ない課題を, 前の段の出力を次の段の入力につないで 1 つの問題で解くため
 */
export function PartsPanel({
  problem,
  selected,
  onSelect,
  onSaved,
  onExport,
}: {
  problem: Problem
  /** 受け渡しの欄で見ている段の番号 */
  selected: number
  onSelect: (index: number) => void
  /** 段を足したか消した後の問題 */
  onSaved: (view: Problem) => void
  /** 段の学習のプロジェクトを書き出すダイアログを開く */
  onExport: (index: number) => void
}) {
  const api = useApi()
  const short = useShortPath()
  const [name, setName] = useState('')
  const chained = isChained(problem)
  const add = useMutation({
    mutationFn: (text: string) => api.addPart(problem.id, text),
    onSuccess: (view) => {
      setName('')
      onSaved(view)
    },
  })
  const remove = useMutation({
    mutationFn: (index: number) => api.removePart(problem.id, index),
    onSuccess: onSaved,
  })
  const role = problem.questions.find((q) => q.id === 'ml.parts.0.role')
  // 役割が無いうちは足せない (ML-Quest の add_part が役割から答える段を足すため)
  const canAdd = role?.value !== null && role?.value !== undefined
  return (
    <section
      aria-labelledby="parts-title"
      className="mb-2 rounded-lg border border-line bg-surface-2 px-3 py-3"
    >
      <h3 id="parts-title" className="text-sm font-medium">
        段
      </h3>
      <p className="text-xs text-ink-2">
        1 回の予測で答えが出ない課題は、段に分けます。前の段の出力を、次の段の入力につなぎます。
      </p>
      <details className="mb-2 text-xs text-ink-2">
        <summary className="cursor-pointer">詳しく</summary>
        <ul className="mt-1 list-disc pl-5">
          <li>例: 1 段目で 3 日後の天気を予測し、2 段目で傘が要るかを決める。</li>
          <li>学習は段ごとにする。</li>
          <li>最終の答えは、最後の段の出力から決める。</li>
        </ul>
      </details>
      {chained && (
        <ol aria-label="段の並び" className="mb-2 flex flex-col gap-1.5">
          {problem.parts.map((part) => {
            const label = partLabel(part)
            return (
              <li
                key={part.index}
                className={clsx(
                  'flex flex-wrap items-center gap-2 rounded-lg border px-2 py-1.5 text-sm',
                  part.index === selected ? 'border-accent bg-surface' : 'border-line',
                )}
              >
                <button
                  type="button"
                  aria-pressed={part.index === selected}
                  onClick={() => onSelect(part.index)}
                  className="flex-1 text-left"
                >
                  <span className="mr-1 text-xs text-ink-3 tabular-nums">{part.index + 1}.</span>
                  {label}
                  {part.final && <span className="ml-1 text-xs text-ink-3">（最終の答え）</span>}
                  <span className="ml-2 inline-flex flex-wrap items-center gap-1.5 align-middle">
                    {part.project?.path ? (
                      <>
                        <Badge tone="done">書き出し済み</Badge>
                        <span className="text-xs text-ink-3" title={part.project.path}>
                          {short(part.project.path)}
                        </span>
                      </>
                    ) : part.exportable ? (
                      <Badge tone="todo">まだ書き出していない</Badge>
                    ) : (
                      <Badge tone="todo">答えがそろうと書き出せる</Badge>
                    )}
                  </span>
                </button>
                <Button
                  icon={FolderOutput}
                  disabled={!part.exportable}
                  title={part.exportable ? undefined : (part.export_error ?? undefined)}
                  onClick={() => onExport(part.index)}
                >
                  書き出す
                </Button>
                <Button
                  variant="danger"
                  icon={Trash2}
                  aria-label={`「${label}」の段を消す`}
                  disabled={remove.isPending}
                  onClick={() =>
                    window.confirm(`「${label}」の段を消しますか。この段の答えも消えます。`) &&
                    remove.mutate(part.index)
                  }
                />
              </li>
            )
          })}
        </ol>
      )}
      {canAdd && problem.add_part_error ? (
        <p className="text-xs text-ink-2">{problem.add_part_error}</p>
      ) : canAdd ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (name.trim()) add.mutate(name.trim())
          }}
        >
          <label htmlFor="part-name" className="text-xs text-ink-2">
            足す段の名前
          </label>
          <input
            id="part-name"
            value={name}
            maxLength={80}
            placeholder="例: 傘が要るか"
            onChange={(event) => setName(event.target.value)}
            className="h-8 w-56 max-w-full rounded-lg border border-line bg-surface px-2 text-sm"
          />
          <Button type="submit" icon={Plus} disabled={!name.trim() || add.isPending}>
            段を足す
          </Button>
        </form>
      ) : (
        <p className="text-xs text-ink-3">機械学習の役割に答えると、段を足せます。</p>
      )}
      {add.error && <ErrorBox error={add.error} />}
      {remove.error && <ErrorBox error={remove.error} />}
    </section>
  )
}
