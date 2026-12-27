import { useId, type ReactNode } from 'react'

import type { FormStage, FormSupport } from '../../api/types'
import { Badge, Button } from '../../components/common'
import { splittable } from '../../lib/support'

/**
 * 課題の形の問いと雛形の問いの間に出す, 学習のコードを書き出せるかの案内. 結論の文, 段の分け方,
 * 次にできることを並べる. 使える雛形がまだ無い答え, 組み合わせて使えない答え, 雛形に要るのに答えに無いものは,
 * ML-Quest の文が言い分けるので, 一覧にして繰り返さない. 段ごとに何を選ぶかも, 次にできることの文に任せる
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
          {/* 後ろに置く段があるので, 返ってきた順のまま番号を付ける */}
          <ol aria-label="段の分け方" className="flex list-decimal flex-col gap-1.5 pl-5">
            {support.stages.map((stage) => (
              <li key={stage.shapes.join()}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>{`${quoted(stage.labels)}を出す段`}</span>
                  <Badge tone={stage.ready ? 'done' : 'todo'}>{stageState(stage)}</Badge>
                </div>
                <StageDetail stage={stage} />
              </li>
            ))}
          </ol>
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
      {splittable(support) && (
        <div className="flex flex-wrap gap-2">
          <Button className="h-7 px-2 text-xs" onClick={onParts}>
            段を足す欄へ
          </Button>
          {onShapes && (
            <Button className="h-7 px-2 text-xs" onClick={onShapes}>
              {`「${shapesTitle}」を選び直す`}
            </Button>
          )}
        </div>
      )}
    </section>
  )
}

/**
 * 答えの全てを使う雛形がある課題で, 雛形の問いの下に出す注意. よくある課題の人の読む量を増やさないように,
 * 見出しも枠も付けず, 文だけを出す
 *
 * @param notes - 注意の文 (無ければ何も出さない)
 */
export function TemplateNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null
  return (
    <ul aria-label="雛形の注意" className="mt-2 flex flex-col gap-1 text-sm">
      {notes.map((sentence) => (
        <li key={sentence}>{sentence}</li>
      ))}
    </ul>
  )
}

/** 画面の名前を「」で囲んで並べる */
const quoted = (labels: string[]) => labels.map((label) => `「${label}」`).join('')

/** 段のモデルを今ある雛形で学習できるかの短い語 */
function stageState(stage: FormStage): string {
  if (stage.ready) return '学習できる'
  return stage.role_name ? '雛形の直しが要る' : '使える雛形がまだ無い'
}

/** 段で使うものと, 始点にする雛形. 残したいものと手がかりは, 段ごとの割り振りがあるときだけ */
function StageDetail({ stage }: { stage: FormStage }) {
  const detail = [
    { name: '残したいもの', labels: (stage.keeps ?? []).map(({ label }) => label) },
    { name: '手がかり', labels: (stage.clues ?? []).map(({ label }) => label) },
    {
      name: stage.ready ? '雛形' : '近い雛形',
      labels: stage.role_name ? [stage.role_name] : [],
    },
  ].filter(({ labels }) => labels.length > 0)
  if (detail.length === 0) return null
  return (
    <p className="mt-0.5 text-xs text-ink-2">
      {`${detail.map(({ name, labels }) => `${name}は${quoted(labels)}`).join('、')}です。`}
    </p>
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
