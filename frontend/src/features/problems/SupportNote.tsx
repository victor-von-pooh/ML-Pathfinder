import { useId, type ReactNode } from 'react'

import type { FormSupport } from '../../api/types'
import { Badge, Button } from '../../components/common'
import { splittable } from '../../lib/support'

/**
 * 課題の形の問いと雛形の問いの間に出す, 学習のコードを書き出せるかの案内. 結論の文, 段の分け方,
 * 次にできることを並べる. 使える雛形がまだ無い答え, 組み合わせて使えない答え, 雛形に要るのに答えに無いものは,
 * ML-Quest の文が言い分けるので, 一覧にして繰り返さない
 *
 * @param id - 要素の id (最後の案内から移る先)
 * @param support - 書き出せるかの答え
 * @param shapesTitle - 出すものの形を選ぶ問いの題
 * @param onParts - 段を足す欄へ移る
 * @param onShapes - 出すものの形を選ぶ問いへ移る (段に分けた後だけ)
 */
export function SupportNote({
  id,
  support,
  shapesTitle,
  onParts,
  onShapes,
}: {
  id: string
  support: FormSupport
  shapesTitle: string
  onParts: () => void
  onShapes?: () => void
}) {
  const titleId = useId()
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="mt-4 flex scroll-mt-20 flex-col gap-3 rounded-lg border border-line bg-surface-2 px-3 py-3 text-sm"
    >
      <div>
        <h3 id={titleId} className="font-medium">
          学習のコードを書き出せるか
        </h3>
        <p className="mt-1">{support.text}</p>
      </div>
      {splittable(support) && support.stages.length > 0 && (
        <Block title="段の分け方">
          <ul aria-label="段の分け方" className="flex flex-col gap-1">
            {support.stages.map((stage) => (
              <li key={stage.shapes.join()} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>
                  {`${stage.labels.map((label) => `「${label}」`).join('')}を出す段`}
                  {stage.role_name && `（雛形は「${stage.role_name}」）`}
                </span>
                <Badge tone={stage.ready ? 'done' : 'todo'}>
                  {stage.ready ? '書き出せる' : '使える雛形がまだ無い'}
                </Badge>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-ink-2">
            {`段を足したら、段ごとに「${shapesTitle}」で、その段が出すものだけを選びます。`}
          </p>
          <div className="mt-1 flex flex-wrap gap-2">
            <Button className="h-7 px-2 text-xs" onClick={onParts}>
              段を足す欄へ
            </Button>
            {onShapes && (
              <Button className="h-7 px-2 text-xs" onClick={onShapes}>
                {`「${shapesTitle}」を選び直す`}
              </Button>
            )}
          </div>
        </Block>
      )}
      {support.next.length > 0 && (
        <Block title="次にできること">
          <ul aria-label="次にできること" className="list-disc pl-5">
            {support.next.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </Block>
      )}
    </section>
  )
}

/** 案内の中の, 見出しの付いたまとまり */
function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h4 className="text-xs font-medium text-ink-2">{title}</h4>
      <div className="mt-0.5">{children}</div>
    </div>
  )
}
