import clsx from 'clsx'
import { ArrowRight, FolderOutput, List } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import type { Problem } from '../../api/types'
import { Button } from '../../components/common'
import { withPeriod } from '../../lib/format'
import { partLabel } from '../../lib/parts'
import { STAGE_NAMES } from '../../lib/stage'
import { lacking, noCodeCause, restartOf, splittable } from '../../lib/support'
import { isUnchecked } from '../../lib/findings'
import { CopySummary } from './CopySummary'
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
 * 最後の節の問いに答え終えたときに, 節の問いの下に出す終わりの案内.
 * 「先へ進む」の行き先が無い節 (機械学習を使わないと答えた 5 の節, 使うときの最後の節) で,
 * 答え終わったのか, まだ何か要るのかが分かるようにする. どの分岐でも次にすることを出す.
 * 書き出すボタンは要点の欄の「書き出す」と同じく書き出すダイアログを開く (ML-Studio のバーの
 * 「書き出す」と同じ流れ). 合うテンプレートの無い課題では, 選び直せば学習のコードまで進めることを先に伝え, ここで
 * 終える人には, 書き出す代わりに, 書いた課題の形を読んでコピーできるようにする. テンプレートに足りないものは, 書いた課題の形の「テンプレートの状況」の行に ML-Quest の文で出るので, 案内の文では
 * その行を指す
 *
 * @param problem - 問題
 * @param pending - 他の節に残っている, まだ答えていない最初の必須の問い (無ければ null)
 * @param errorCount - 直すところの数 (まだ答えていない問いは除く)
 * @param openErrorCount - 書き出すときに一覧に出る直すところの数 (まだ答えていない問いは除く)
 * @param firstError - 最初の直すところの問いの識別子 (問いに結べなければ null)
 * @param go - ML-Studio の下で答えがそろったときの主なボタンの動き (無ければ null)
 * @param onJump - 問いへ移る
 * @param onSection - 節へ移る
 * @param onSupport - 学習のコードを書き出せるかの案内へ移る (段の番号)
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
  onSection,
  onSupport,
  onExport,
}: {
  problem: Problem
  pending: PendingQuestion | null
  errorCount: number
  openErrorCount: number
  firstError: string | null
  go: ExportAction | null
  onJump: (questionId: string) => void
  onSection: (section: number) => void
  onSupport: (index: number) => void
  onExport: (index: true | number) => void
}) {
  // 「答えない」を押した後に focus を移す先 (節を終えたときの「先へ進む」と同じ識別子). 最初のボタンに付ける
  const id = 'field-section-forward'
  // 直すところの文. 問いに結べない直すところは, 文の最後で確認の欄から開くよう案内する
  const errors = errorCount > 0 ? `直すところが ${errorCount} 件残っています。` : ''
  const unlinked =
    errorCount > 0 && firstError === null ? '直すところは、確認の欄の一覧から開けます。' : ''
  const fix = errorCount > 0 && firstError !== null && (
    <Button id={id} icon={ArrowRight} onClick={() => onJump(firstError)}>
      直すところへ
    </Button>
  )
  let text: string
  let action: ReactNode = null
  // 押せない段の理由 (ボタンの下に文で出す)
  let blockedParts: { index: number; label: string; reason: string }[] = []
  // ここで終えるときの案内と, 書いた課題の形 (合うテンプレートの無い課題を書き終えたときだけ出す)
  let ending: ReactNode = null
  if (pending) {
    text = `この節の問いは全て済みました。${pending.section} の「${pending.title}」の節に、まだ答えていない問いがあります。`
    action = (
      <Button id={id} icon={ArrowRight} onClick={() => onJump(pending.id)}>
        {`「${pending.title}」の節へ`}
      </Button>
    )
  } else if (problem.own && problem.written) {
    // 選び直すと進める道. ここで終わりと受け取られないように, 終えるときの案内より先に出す
    const restart = restartOf(problem)
    // 段に分けた問題では, 書き出せるかの答えは段ごとにある. 段の分け方は, 当てはまる最初の段のもの
    const supports =
      problem.parts.length > 0 ? problem.parts.map((part) => part.support) : [problem.support]
    const split = supports.findIndex((support) => support && splittable(support))
    const place = restart && `「${restart.question.title}」で`
    text = [
      '課題の形を書き終えました。',
      restart?.compose
        ? `${restart.compose.when}、${place}「式で組み立てる」に選び直すと、使うものと式を書くだけで${restart.compose.result}。`
        : '',
      restart?.template
        ? `${restart.template}から始めるとき${restart.compose ? 'も、同じ問いで' : `は、${place}`}選び直せます。`
        : '',
    ].join('')
    action = (
      <>
        {restart && (
          <Button id={id} onClick={() => onJump(restart.question.id)}>
            テンプレートを選び直す
          </Button>
        )}
        {split >= 0 && <Button onClick={() => onSupport(split)}>段の分け方を見る</Button>}
      </>
    )
    ending = (
      <>
        <p className="mt-2 w-full text-ink-2">
          {[
            restart ? '「合うテンプレートは無い」のままなら、' : '',
            `学習のコードは書き出さず、${STAGE_NAMES.problem}はこれで終わりです。`,
            supports.some((support) => support && lacking(support))
              ? '詳しくは、下の「テンプレートの状況」の行に書いてあります。'
              : '',
            '下の文はコピーできます。研究の記録に残したり、学習のコードを自分で書くときの説明に使ったりしてください。',
          ].join('')}
        </p>
        <CopySummary id={restart ? undefined : id} sentences={problem.summary} />
        {problem.summary.length > 0 && (
          <ul
            aria-label="書いた課題の形"
            className="flex w-full list-disc flex-col gap-1 rounded-lg border border-line bg-surface-2 py-3 pr-3 pl-7"
          >
            {problem.summary.map((sentence) => (
              <li key={sentence} className="whitespace-pre-line">
                {sentence}
              </li>
            ))}
          </ul>
        )}
      </>
    )
  } else if (problem.uses_ml === false || problem.own) {
    // 後ろの段階は全て要らず, 学習のプロジェクトも組めないので, 書き出さずに終える.
    // 使わない判断はデータで確かめていないので, 確かめる道 (「はい」と比べる相手) も添える
    if (problem.finished) {
      text = `問いは全て済みました。機械学習は使わないので、学習のプロジェクトは書き出しません。${STAGE_NAMES.problem}はこれで終わりです。使わない理由は、この問題の答えに残っています。使わない判断は、データでは確かめていません。今のやり方で足りるかを確かめるなら、5 の「機械学習を使いますか」を「はい」に戻し、「機械学習を使わない比べる相手は何ですか」に今のやり方を書いてください。配分やルートを最適にしたいときや、方程式を解きたいときは、5 の「機械学習を使いますか」で「はい」に変えて、使うものと式を書くと、解くためのコードを書き出せます。`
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
      text = isUnchecked(problem)
        ? `問いは全て済みましたが、直すところを確認できないので、${STAGE_NAMES.problem}を終えられません。画面の上の案内を見て、答えを直してください。`
        : errors
          ? `問いは全て済みましたが、${errors}直すと、${STAGE_NAMES.problem}を終えられます。${unlinked}`
          : `問いは全て済みましたが、まだ終えられません。確認の欄に残っている項目を見直すと、${STAGE_NAMES.problem}を終えられます。`
      action = fix
    }
  } else if (problem.parts.length > 0) {
    text = `全ての問いに答えました。${errors}学習のプロジェクトは段ごとに書き出します。${unlinked}`
    blockedParts = problem.parts
      .filter((part) => !part.exportable)
      .map((part) => ({
        index: part.index,
        label: partLabel(part),
        reason: part.own
          ? `${noCodeCause(part.support)}、書き出しません。`
          : `まだ書き出せません。${withPeriod(part.export_error ?? '答えがそろうと書き出せます')}`,
      }))
    // 書き出す段だけにボタンを出す (合うテンプレートの無い段は, 答えがそろっても書き出さないため)
    const exporting = problem.parts.filter((part) => !part.own)
    action = (
      <>
        {fix}
        {exporting.map((part, order) => (
          <Button
            key={part.index}
            id={!fix && order === 0 ? id : undefined}
            icon={FolderOutput}
            disabled={!part.exportable}
            aria-describedby={part.exportable ? undefined : `finish-part-${part.index}`}
            onClick={() => onExport(part.index)}
          >
            {`「${partLabel(part)}」の段を書き出す`}
          </Button>
        ))}
      </>
    )
  } else if (problem.exportable) {
    // 書き出すときに一覧が出る直すところ
    const open =
      openErrorCount > 0
        ? `直すところが ${openErrorCount} 件残っています。書き出すときに一覧が出るので、直さずに書き出すかを選べます。`
        : ''
    if (go && !go.writes && go.choose) {
      // 書き出し済みで新しい. 主なボタンが次の段階へ移るだけなので, 同じボタンを重ねない
      text = `全ての問いに答え、学習のプロジェクトも書き出し済みです。${errors}上の「${go.label}」で次の段階へ進めます。${unlinked}`
      action = fix
    } else {
      const stale = go?.stale ?? null
      text =
        stale !== null
          ? `全ての問いに答えました。${stale}${open}`
          : `全ての問いに答えました。これで学習のプロジェクトを書き出せます。${open}${
              go ? `書き出した後は${STAGE_NAMES[go.stage]}の段階へ進めます。` : ''
            }`
      action = (
        // 要点の欄のボタンと並ぶので, 緑にしない (塗りの緑は 1 画面に 1 つ)
        <Button id={id} icon={FolderOutput} disabled={go?.busy} onClick={() => onExport(true)}>
          {stale !== null ? '書き出し直す' : '書き出す'}
        </Button>
      )
    }
  } else if (errorCount > 0) {
    text = `全ての問いに答えましたが、${errors}直すと、学習のプロジェクトを書き出せます。${unlinked}`
    action = fix
  } else if (problem.reread?.length) {
    // データを読み直すまで書き出せない. 読み直すボタンは, 問いのカードの下の端の案内に出ている
    text = `全ての問いに答えましたが、まだ書き出せません。${
      problem.export_error ? withPeriod(problem.export_error) : ''
    }`
  } else {
    // テンプレートを組めない理由 (ML-Quest の文) は, 5 の節のテンプレートや作り方などの答えから決まる
    // (節の名前は ML-Quest から来る. 名前が無い応答では番号だけで指す)
    const title = problem.progress.sections.find((s) => s.number === 5)?.title
    const place = title ? `5 の「${title}」の節` : '5 の節'
    text = `全ての問いに答えましたが、まだ書き出せません。${
      problem.export_error ? withPeriod(problem.export_error) : ''
    }書き出せる形にするには、${place}で、テンプレートや作り方などの答えを見直します。`
    action = (
      <Button id={id} icon={ArrowRight} onClick={() => onSection(5)}>
        {title ? `「${title}」の節へ` : '5 の節へ'}
      </Button>
    )
  }
  return (
    <div
      role="group"
      aria-label="答え終えたときの案内"
      className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-sm"
    >
      {/* 文の幅が狭くなるときと, ボタンが 2 つ並ぶ終わりの案内では, ボタンを文の下に置く (文が細い列に
        ならないように) */}
      <p className={clsx('text-ink-2', ending ? 'w-full' : 'flex-[1_1_18rem]')}>{text}</p>
      {action}
      {ending}
      {blockedParts.length > 0 && (
        <ul className="w-full text-xs text-ink-2">
          {blockedParts.map((part) => (
            <li key={part.index} id={`finish-part-${part.index}`}>
              {`「${part.label}」の段は、${part.reason}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
