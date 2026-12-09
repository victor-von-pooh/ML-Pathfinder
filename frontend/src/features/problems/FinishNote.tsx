import { ArrowRight, FolderOutput, List } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import type { Problem } from '../../api/types'
import { Button } from '../../components/common'
import { withPeriod } from '../../lib/format'
import { partLabel } from '../../lib/parts'
import { STAGE_NAMES } from '../../lib/stage'
import type { ExportAction } from './exportAndGo'

/** 他の節に残っている, まだ答えていない問い */
export interface PendingQuestion {
  /** 問いの識別子 */
  id: string
  /** 節の番号 */
  section: number
  /** 節の名前 */
  title: string
}

/**
 * 最後の節の問いを答え終えたときに, 節の問いの下に出す終わりの案内.
 * 「先へ進む」の行き先が無い節 (機械学習を使わないと答えた 5 の節, 使うときの最後の節) で,
 * 答え終わったのか, まだ何か要るのかが分かるようにする. 書き出すボタンは要点の欄の
 * 「書き出す」と同じく書き出すダイアログを開く (ML-Studio のバーの「書き出す」と同じ流れ)
 *
 * @param problem - 問題
 * @param pending - 他の節に残っている, まだ答えていない最初の必須の問い (無ければ null)
 * @param errorCount - 直すところの数 (まだ答えていない問いは除く)
 * @param openErrorCount - 書き出すときに一覧に出る直すところの数 (まだ答えていない問いは除く)
 * @param firstError - 最初の直すところの問いの識別子 (問いに結べなければ null)
 * @param go - ML-Studio の下で答えがそろったときの主なボタンの動き (無ければ null)
 * @param onJump - 問いへ移る
 * @param onExport - 書き出すダイアログを開く (段に分けた問題は段の番号)
 */
export function FinishNote({
  problem,
  pending,
  errorCount,
  openErrorCount,
  firstError,
  go,
  onJump,
  onExport,
}: {
  problem: Problem
  pending: PendingQuestion | null
  errorCount: number
  openErrorCount: number
  firstError: string | null
  go: ExportAction | null
  onJump: (questionId: string) => void
  onExport: (index: true | number) => void
}) {
  // 「答えない」を押した後に focus を移す先 (節を終えたときの「先へ進む」と同じ識別子)
  const id = 'field-section-forward'
  const fix = firstError !== null && (
    <Button id={id} icon={ArrowRight} onClick={() => onJump(firstError)}>
      直すところへ
    </Button>
  )
  let text: string
  let action: ReactNode = null
  if (pending) {
    text = `この節の問いは全て済みました。まだ答えていない問いが「${pending.section}. ${pending.title}」の節にあります。`
    action = (
      <Button id={id} icon={ArrowRight} onClick={() => onJump(pending.id)}>
        {`「${pending.title}」の節へ`}
      </Button>
    )
  } else if (problem.uses_ml === false) {
    // 後ろの段階は全て要らず, 学習のプロジェクトも組めないので, 書き出さずに終える
    if (problem.finished) {
      text =
        '問いは全て済みました。機械学習を使わないと決めたので、学習のプロジェクトは書き出さずに、問題の設定をここで終えます。使わない理由は、この問題の答えに残ります。'
      action = (
        <Link
          id={id}
          to="/"
          className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-[15px] font-medium hover:bg-line/40"
        >
          <List className="size-4" aria-hidden />
          問題の一覧へ
        </Link>
      )
    } else {
      text = `問いは全て済みましたが、直すところが ${errorCount} 件残っています。直すと、問題の設定を終えられます。`
      action = fix
    }
  } else if (problem.parts.length > 0) {
    text = '全ての問いに答えました。学習のプロジェクトは段ごとに書き出します。'
    action = problem.parts.map((part) => (
      <Button
        key={part.index}
        id={part.index === 0 ? id : undefined}
        icon={FolderOutput}
        disabled={!part.exportable}
        title={part.exportable ? undefined : (part.export_error ?? undefined)}
        onClick={() => onExport(part.index)}
      >
        {`「${partLabel(part)}」の段を書き出す`}
      </Button>
    ))
  } else if (problem.exportable) {
    if (go && !go.writes && go.choose) {
      // 書き出し済みで新しい. 主なボタンが次の段階へ移るだけなので, 同じボタンを重ねない
      text = `全ての問いに答え、学習のプロジェクトも書き出し済みです。上の「${go.label}」で次の段階へ進めます。`
    } else {
      text =
        go && !go.writes
          ? '全ての問いに答えました。書き出した後に答えが変わったので、書き出し直すと後続の段階が新しい答えを使えます。'
          : `全ての問いに答えました。これで学習のプロジェクトを書き出せます。${
              openErrorCount > 0
                ? `直すところが ${openErrorCount} 件残っているので、書き出すときに一覧を見て、続けるかを選べます。`
                : ''
            }${go ? `書き出した後は${STAGE_NAMES[go.stage]}の段階へ進めます。` : ''}`
      action = (
        <Button
          id={id}
          variant="primary"
          icon={FolderOutput}
          disabled={go?.busy}
          onClick={() => onExport(true)}
        >
          書き出す
        </Button>
      )
    }
  } else if (errorCount > 0) {
    text = `全ての問いに答えましたが、直すところが ${errorCount} 件残っています。直すと、学習のプロジェクトを書き出せます。`
    action = fix
  } else {
    text = `全ての問いに答えましたが、まだ書き出せません。${
      problem.export_error ? withPeriod(problem.export_error) : ''
    }`
  }
  return (
    <div
      role="group"
      aria-label="答え終えたときの案内"
      className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-sm"
    >
      <p className="flex-1 text-ink-2">{text}</p>
      {action}
    </div>
  )
}
