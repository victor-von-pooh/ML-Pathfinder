import type { ViewFailure } from '../../api/types'

/**
 * 画面の値の一部を作れなかったことと理由を出す欄. 問いと答えの欄はそのまま使えるので, 答えを直せる.
 * 同じ理由のものは 1 つにまとめ, 長い理由の文を繰り返さない
 */
export function FailedNote({ failed }: { failed: ViewFailure[] }) {
  if (failed.length === 0) return null
  const names = new Map<string, string[]>()
  for (const item of failed) {
    names.set(item.reason, [...(names.get(item.reason) ?? []), item.name])
  }
  return (
    <div
      role="alert"
      className="mb-4 rounded-lg border border-label-warn-border bg-label-warn-bg px-4 py-3 text-sm"
    >
      <p className="font-bold text-label-warn-text">
        画面の一部を作れませんでした。答えは保存してあります。
      </p>
      <p className="mt-1">問いの欄で答えを直せます。</p>
      <ul aria-label="作れなかったもの" className="mt-2 flex flex-col gap-2">
        {[...names].map(([reason, list]) => (
          <li key={reason}>
            <p>{`作れなかったもの: ${list.join('、')}`}</p>
            <p className="text-ink-2">{reason}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
