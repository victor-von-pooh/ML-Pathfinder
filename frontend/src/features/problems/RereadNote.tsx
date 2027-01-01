import clsx from 'clsx'
import { RotateCw } from 'lucide-react'

import { Button } from '../../components/common'

/**
 * データを入れた後に, 時刻の列や入力データのような, 読み方に関わる答えが変わったときの案内.
 * 答えを保存すると自動で読み直すので, その途中と, 変わった項目を出す. 自分で答えていない項目が変わるので,
 * 何が変わったかを必ず見せる. 読み直せなかったときと, 読み直す前に閉じた問題を開いたときは, ボタンを出す.
 * 続けて答えている間も見えるように, 節の問いのカードの下の端に留める (問いの間に置くと, 読み終えたときに
 * 下の問いがずれて押し損ねるため). 次の問いを隠さないように, 変わった項目が 2 つ以上なら数だけを出し, 押すと
 * 並べる
 *
 * @param reading - 読み直している途中か
 * @param changes - 読み直して変わった項目の文 (この画面で読み直していないか, 案内を閉じていれば null)
 * @param error - 読み直せなかった理由 (無ければ null)
 * @param stale - 読み直しが要るか
 * @param onRead - 読み直す
 * @param onClose - 変わった項目の案内を閉じる
 */
export function RereadNote({
  reading,
  changes,
  error,
  stale,
  onRead,
  onClose,
}: {
  reading: boolean
  changes: string[] | null
  error: string | null
  stale: boolean
  onRead: () => void
  onClose: () => void
}) {
  const waiting = stale && !reading
  const done = !stale && !reading && changes !== null
  return (
    <div
      role="status"
      aria-live="polite"
      className={clsx(
        'text-[13px] text-ink-2 [overflow-wrap:anywhere]',
        (reading || waiting || done) &&
          'sticky bottom-3 z-10 mt-4 rounded-lg border border-line bg-surface px-3 py-2 shadow-lg',
      )}
    >
      {reading && (
        <p>答えに合わせて、入れたデータを読み直しています。その間も、続けて答えられます。</p>
      )}
      {done && (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            {changes.length === 0 && (
              <p>答えに合わせて、データを読み直しました。変わった項目はありません。</p>
            )}
            {changes.length === 1 && (
              <>
                <p>答えに合わせて、データを読み直しました。</p>
                <p>{changes[0]}</p>
              </>
            )}
            {changes.length > 1 && (
              <details>
                <summary className="cursor-pointer">
                  {`答えに合わせて、データを読み直しました。${changes.length} 件の項目が変わりました。`}
                </summary>
                <ul className="mt-1 max-h-40 list-disc overflow-auto pl-5">
                  {changes.map((text) => (
                    <li key={text}>{text}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
          <Button variant="ghost" onClick={onClose}>
            閉じる
          </Button>
        </div>
      )}
      {waiting && (
        <div className="flex flex-wrap items-center gap-2">
          <p className="min-w-40 flex-1 text-warning-text">
            {/* 読み直せなかった理由の文は, 読み直せないことから書いてあるので, 前に何も付けない */}
            {error ??
              'データを入れた後に、データの読み方に関わる答えが変わっています。読み直すと、列や時刻の間隔のようにデータから自動で入った項目が、今の答えに合わせて変わります。自分で変えた答えは残ります。'}
          </p>
          <Button icon={RotateCw} onClick={onRead}>
            データを読み直す
          </Button>
        </div>
      )}
    </div>
  )
}
