import type { ReactNode } from 'react'

import type { FormStage, FormSupport } from '../../api/types'
import { Badge, Button } from '../../components/common'
import { splittable } from '../../lib/support'

/**
 * 課題の形の問いとテンプレートの問いの間に出す, 学習のコードを書き出せるかの案内. 結論の文, 段の分け方,
 * 次にできることを並べる. 使えるテンプレートがまだ無い答え, 組み合わせて使えない答え, テンプレートに要るのに答えに無いものは,
 * ML-Quest の文が言い分けるので, 一覧にして繰り返さない. 段ごとに何を選ぶかも, 次にできることの文に任せる
 *
 * @param id - 要素の id (最後の案内から移る先)
 * @param support - 書き出せるかの答え
 * @param shapesTitle - 出すものの形を選ぶ問いの題
 * @param part - 段の名前 (段に分けた後だけ. どの段の案内かが分かるように見出しに入れ, 見出しを段の見出しの下の
 *   階層にする)
 * @param onParts - 段を足す欄へ移る
 * @param onShapes - 出すものの形を選ぶ問いへ移る (段に分けた後だけ. 次にすることなので, 段を足すボタンより
 *   目立たせる)
 */
export function SupportNote({
  id,
  support,
  shapesTitle,
  part,
  onParts,
  onShapes,
}: {
  id: string
  support: FormSupport
  shapesTitle: string
  part?: string
  onParts: () => void
  onShapes?: () => void
}) {
  const title = `${part === undefined ? '' : `「${part}」の段で、`}学習のコードを書き出せるか`
  const Title = part === undefined ? 'h3' : 'h4'
  const Heading = part === undefined ? 'h4' : 'h5'
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className="mt-4 flex scroll-mt-20 flex-col gap-3 rounded-lg border border-line bg-surface-2 px-3 py-3 text-sm"
    >
      <div>
        {/* 下の余白は, 見出しだけでなく, 文の初めも見える幅にする */}
        <Title id={`${id}-title`} className="scroll-mt-24 scroll-mb-[40vh] font-medium">
          {title}
        </Title>
        <p className="mt-1">{support.text}</p>
      </div>
      {splittable(support) && support.stages.length > 0 && (
        <Block title="段の分け方" as={Heading}>
          {/* 後ろに置く段があるので, 返ってきた順のまま番号を付ける */}
          <ol aria-label="段の分け方" className="flex list-decimal flex-col gap-1.5 pl-5">
            {support.stages.map((stage) => (
              <li key={stage.shapes.join()}>
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span>{`${stage.labels.map((label) => `「${label}」`).join('')}を出す段`}</span>
                  <Badge tone={stage.ready ? 'done' : 'todo'}>{stageState(stage)}</Badge>
                  <StageDetail stage={stage} stages={support.stages} />
                </div>
              </li>
            ))}
          </ol>
        </Block>
      )}
      {support.next.length > 0 && (
        <Block title="次にできること" as={Heading}>
          <ul aria-label="次にできること" className="list-disc pl-5">
            {support.next.map((sentence) => (
              <li key={sentence}>{sentence}</li>
            ))}
          </ul>
        </Block>
      )}
      {splittable(support) && (
        <div className="flex flex-wrap gap-2">
          {onShapes && (
            <Button className="h-7 px-2 text-xs" onClick={onShapes}>
              {`「${shapesTitle}」を選び直す`}
            </Button>
          )}
          <Button
            variant={onShapes ? 'ghost' : 'secondary'}
            className="h-7 px-2 text-xs"
            onClick={onParts}
          >
            段を足す欄へ
          </Button>
        </div>
      )}
    </section>
  )
}

/**
 * 答えの全てを使うテンプレートがある課題で, テンプレートの問いの下に出す注意. よくある課題の人の読む量を増やさないように,
 * 見出しも枠も付けず, 文だけを出す
 *
 * @param notes - 注意の文 (無ければ何も出さない)
 */
export function TemplateNotes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null
  return (
    <ul aria-label="テンプレートの注意" className="mt-2 flex flex-col gap-1 text-sm">
      {notes.map((sentence) => (
        <li key={sentence}>{sentence}</li>
      ))}
    </ul>
  )
}

/** 段のモデルを今あるテンプレートで学習できるかの短い語 */
function stageState(stage: FormStage): string {
  if (stage.ready) return '学習できる'
  return stage.role_name ? 'まだ学習できない' : 'この答えで使えるテンプレートがまだ無い'
}

/** どれか 1 つを選べばよい答えの並び */
const anyOf = (labels: string[]) =>
  labels.length > 1 ? labels.map((label) => `「${label}」`).join('か') : labels.join('')

/**
 * 段で使うものと, 始点にするテンプレート. 成果物と手がかりは, 段によって違うときだけ出す (どの段も同じなら,
 * 選び直さなくてよいため)
 *
 * @param stage - 段
 * @param stages - 全ての段 (段によって違うかを比べる)
 */
function StageDetail({ stage, stages }: { stage: FormStage; stages: FormStage[] }) {
  const parted = (axis: 'keeps' | 'clues') => {
    const chosen = stages.map((one) => anyOf(one[axis].map(({ label }) => label)))
    const used = chosen.filter((text) => text !== '')
    return new Set(used).size > 1 ? chosen[stages.indexOf(stage)] : ''
  }
  const detail = [
    { name: '成果物', text: parted('keeps') },
    { name: '手がかり', text: parted('clues') },
    { name: stage.ready ? 'テンプレート' : '近いテンプレート', text: stage.role_name ?? '' },
  ].filter(({ text }) => text !== '')
  if (detail.length === 0) return null
  return (
    <p className="flex flex-wrap gap-x-3 text-xs text-ink-2">
      {detail.map(({ name, text }) => (
        <span key={name}>{`${name}: ${text}`}</span>
      ))}
    </p>
  )
}

/** 案内の中の, 見出しの付いたまとまり */
function Block({
  title,
  as: Heading,
  children,
}: {
  title: string
  as: 'h4' | 'h5'
  children: ReactNode
}) {
  return (
    <div>
      <Heading className="text-xs font-medium text-ink-2">{title}</Heading>
      <div className="mt-0.5">{children}</div>
    </div>
  )
}
