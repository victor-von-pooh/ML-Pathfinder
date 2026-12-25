/**
 * 保存場所 (手元のデータなどのパス) をたたんだ「場所」の中に出す (段階の画面の ③
 * 詳しく見るに当たる). 画面の文にはファイルの名前だけを出し, 全体のパスは慣れた
 * 人が開いて確認する. title と違い, スマホとキーボードでも開ける
 */
export function PlaceDetails({ path, label = '場所' }: { path: string; label?: string }) {
  return (
    <details className="text-xs text-ink-3">
      <summary className="cursor-pointer">{label}</summary>
      <p className="mt-1 font-mono [overflow-wrap:anywhere]">{path}</p>
    </details>
  )
}
