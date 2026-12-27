import { useId, type ReactNode } from 'react'

import type { FormSupport } from '../../api/types'
import { Badge, Button } from '../../components/common'
import { splittable, valuesIn, valuesText } from '../../lib/support'

/**
 * 課題の形の問いと雛形の問いの間に出す, 学習のコードを書き出せるかの案内. 結論の文, 段の分け方,
 * 足りないもの, 次にできることを並べる. 使える雛形がまだ無い答えと, 雛形はあるが組み合わせて使えない答えは,
 * 見出しの文で分ける (色だけで分けない)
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
  // 学習しない課題は雛形が要らないので, 足りないものを並べない
  const missing = [
    { title: '使える雛形がまだ無い答え', values: valuesIn(support, 'absent') },
    {
      title: '雛形はあるが、この組み合わせではまだ使えない答え',
      values: valuesIn(support, 'apart'),
    },
    {
      title: '自分の言葉で書いたので、使えるかを判定できない答え',
      values: valuesIn(support, 'own_words'),
    },
    { title: '雛形を使うのに要るが、まだ答えに無いもの', values: support.needs },
  ].filter(({ values }) => values.length > 0 && support.status !== 'untrained')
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
      {missing.map(({ title, values }) => (
        <Block key={title} title={title}>
          <p>{valuesText(values)}</p>
        </Block>
      ))}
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
