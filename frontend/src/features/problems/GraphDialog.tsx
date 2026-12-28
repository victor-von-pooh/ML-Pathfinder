import { useId, useState } from 'react'

import { Button, Dialog, ErrorBox } from '../../components/common'
import { useNameOf } from '../../lib/useNames'

const INPUT = 'h-8 w-full min-w-0 rounded-lg border border-line bg-surface px-2 text-sm'

/** ML-EDA の読み込みの設定のうち, このダイアログで選ぶ列 */
const FIELDS = ['from_column', 'to_column', 'node_column', 'graph_column'] as const

type Field = (typeof FIELDS)[number]

const HELP: Record<Field, string> = {
  from_column: '辺の表の列です。上流、始点のように、辺が出る方の頂点を書いた列を選びます。',
  to_column: '辺の表の列です。下流、終点のように、辺が向かう方の頂点を書いた列を選びます。',
  node_column: '頂点の表の列です。辺の両端の列に書いてある名前や番号の列を選びます。',
  graph_column:
    'どの行がどのグラフかを表す列です。グラフが何枚も入ったデータでは、頂点と辺の両方の表にあります。',
}

/**
 * 「グラフの列を選ぶ」: 頂点の表と辺の表のフォルダで, 辺の両端の列などを選んで読むダイアログ.
 * 辺の両端の列は, 列の名前から自動で見つからないときに選ぶ
 */
export function GraphDialog({
  fileName,
  tables,
  current,
  reason,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  /** フォルダの名前 */
  fileName: string
  /** 表のファイルの名前ごとの, 列の名前 */
  tables: Record<string, string[]>
  /** 今の読み方 (新しく入れるときは null) */
  current: Record<string, unknown> | null
  /** 開いた理由 (読めなかったエラーの文. 読めた後に選び直すときは null) */
  reason: string | null
  busy: boolean
  error: unknown
  onClose: () => void
  onSubmit: (options: Record<string, unknown>) => void
}) {
  // 欄の名前は ML-EDA の表 (/api/names) から引く
  const optionName = useNameOf('options')
  const [chosen, setChosen] = useState<Record<Field, string>>(() => {
    const value = (field: Field) => {
      const saved = current?.[field]
      return typeof saved === 'string' ? saved : ''
    }
    return {
      from_column: value('from_column'),
      to_column: value('to_column'),
      node_column: value('node_column'),
      graph_column: value('graph_column'),
    }
  })
  const base = useId()
  // 辺の両端は, 2 つとも選ぶか, 2 つとも自動にする (ML-EDA が片方だけを受け付けないため)
  const halfEnds = (chosen.from_column === '') !== (chosen.to_column === '')
  const sameEnds = chosen.from_column !== '' && chosen.from_column === chosen.to_column
  const problem = halfEnds
    ? `「${optionName('from_column')}」と「${optionName('to_column')}」は、2 つとも選んでください。`
    : sameEnds
      ? `「${optionName('from_column')}」と「${optionName('to_column')}」には、違う列を選んでください。`
      : null
  const submit = () => {
    const options: Record<string, unknown> = { ...current }
    for (const field of FIELDS) {
      if (chosen[field] === '') delete options[field]
      else options[field] = chosen[field]
    }
    onSubmit(options)
  }

  return (
    <Dialog title={`グラフの列を選ぶ: ${fileName}`} onClose={onClose} busy={busy}>
      <div className="flex flex-col gap-4 text-sm">
        <p>
          {'頂点の表と辺の表を読むときに、どの列を使うかを選びます。' +
            '「自動で決める」のままの欄は、列の名前と値から決めます。' +
            '選ばなかった列は、列の名前のまま式に書けます。'}
        </p>
        {reason && <ErrorBox error={reason} live={false} />}
        {FIELDS.map((field) => (
          <div key={field} className="flex flex-col gap-1">
            <label htmlFor={`${base}-${field}`} className="font-medium">
              {optionName(field)}
            </label>
            <select
              id={`${base}-${field}`}
              aria-describedby={`${base}-${field}-help`}
              value={chosen[field]}
              onChange={(event) => setChosen({ ...chosen, [field]: event.target.value })}
              className={INPUT}
            >
              <option value="">自動で決める</option>
              {Object.entries(tables).map(([table, columns]) => (
                <optgroup key={table} label={table}>
                  {columns.map((column) => (
                    <option key={column} value={column}>
                      {column}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <p id={`${base}-${field}-help`} className="text-xs text-ink-2">
              {HELP[field]}
            </p>
          </div>
        ))}
        {problem && (
          <p role="status" className="text-xs text-critical-text">
            {problem}
          </p>
        )}
        {error !== null && error !== undefined && <ErrorBox error={error} />}
        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
          <Button variant="primary" disabled={busy || problem !== null} onClick={submit}>
            この列で読む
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
