import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, FolderOutput } from 'lucide-react'
import { Fragment, useRef, useState } from 'react'

import { ApiError, useApi } from '../../api/client'
import type { Finding, Problem } from '../../api/types'
import { findingQuestion, laterUse, splitTodo } from '../../lib/findings'
import { defaultProjectPath, hasReplacedSymbols } from '../../lib/projectFolder'
import { STAGE_NAMES, useStage } from '../../lib/stage'
import { useQuotedStep } from '../../lib/useNames'
import { useProjectsDir } from '../../lib/useProjectsDir'
import { PathField } from '../../components/PathPicker'
import { Badge, Button, Dialog, ErrorBox } from '../../components/common'
import { EXPORT_AND_GO } from './exportAndGo'

/** 問いの答え (受け渡しの値は直すところが残ると無いので, 問いの答えから読む) */
function answerOf(problem: Problem, id: string): string | null {
  const value = problem.questions.find((q) => q.id === id)?.value
  return typeof value === 'string' ? value : null
}

/** 実験の名前を省略したときの元 (ML-Quest の experiment_name と同じ) */
const DEFAULT_NAMES = {
  column: '目的変数とタスク',
  items: '正解の種類と役割',
  generate: '正解の種類と役割',
  table: '正解の種類と役割',
  rank: 'アイテムの列と役割',
  group: '役割とグループの数',
  anomaly: '役割と異常スコアの決め方',
  uplift: '結果の列と役割',
  price: '販売数の列と役割',
  demand: '日ごとの販売数の列と役割',
  // 英字の後は空けて読む
  policy: '環境の登録名か env ',
  // 推論パッケージの名前は, 省略するとモデルと重みの名前から
  ready: 'モデルと重みの名前',
  search: 'モデルの名前と返す件数',
  group_ready: 'モデルの名前とグループの数',
} as const

/** 損得と制約 (action.decision) に直すところが残るか (残れば推論パッケージに意思決定の既定値を付けない) */
function decisionDropped(errors: Finding[]): boolean {
  return errors.some((f) => f.id === 'action.decision' || f.id.startsWith('action.decision.'))
}

/**
 * 確認の項目の場所の問いの題. 手元のデータの確認は 5 の節のデータの場所の問い (問題の画面の確認の欄と
 * 同じ). それ以外で同じ id の問いが無ければ, 下の項目の場所を持つ問いの題
 */
function questionTitle(problem: Problem, finding: Finding): string | null {
  const found =
    findingQuestion(problem, finding.id) ??
    problem.questions.find((q) => finding.id.startsWith(`${q.id}.`))
  return found ? `${found.section}. ${found.title}` : null
}

/** 見直すところの項目 (節の番号と題, 確認の文, 後の段階で使う問いなら使い道) */
function WarningItems({ problem, warnings }: { problem: Problem; warnings: Finding[] }) {
  return warnings.map((finding) => {
    const title = questionTitle(problem, finding)
    const use = laterUse(finding.id)
    return (
      <li key={`${finding.id}:${finding.message}`} className="break-words">
        {title ?? <span className="font-mono">{finding.id}</span>}:{' '}
        <span className="whitespace-pre-line">{finding.message}</span>
        {use && <p className="text-ink-2">{use}</p>}
      </li>
    )
  })
}

/**
 * 書き出すダイアログの見直すところの一覧 (見出しと, 問いごとの節の番号, 題, 確認の文の一覧).
 * 見出しの数と一覧は, 問題の画面の要点の「見直す <数> 件」と確認の欄と同じ. 問題の画面にまだ出して
 * いない先の節の見直すところ (ahead) は, 数を混ぜずに別の見出しで後に並べる.
 * 見直すところは書き出しを止めないので, 失敗の色にしない
 */
function WarningList({
  problem,
  warnings,
  ahead,
}: {
  problem: Problem
  warnings: Finding[]
  ahead: Finding[]
}) {
  const usedLater = warnings.filter((f) => laterUse(f.id) !== null).length
  return (
    <>
      {warnings.length > 0 && (
        <>
          <h3 id="review-findings-title" className="mb-1 font-medium">
            見直すところが {warnings.length} 件あります
          </h3>
          {usedLater > 0 && (
            <p className="mb-1 text-xs">
              {`このうち ${usedLater} 件は、推論の段階で結論の文に使います。使い道は項目の下に書いてあります。`}
            </p>
          )}
          <ul aria-labelledby="review-findings-title" className="mb-2 list-disc pl-5 text-xs">
            <WarningItems problem={problem} warnings={warnings} />
          </ul>
        </>
      )}
      {ahead.length > 0 && (
        <>
          <h3 id="review-ahead-title" className="mb-1 font-medium">
            まだ開いていない先の節の見直すところが {ahead.length} 件あります
          </h3>
          <ul aria-labelledby="review-ahead-title" className="mb-2 list-disc pl-5 text-xs">
            <WarningItems problem={problem} warnings={ahead} />
          </ul>
        </>
      )}
    </>
  )
}

/** 学習のプロジェクトの骨組みを書き出すダイアログ */
export function ProjectDialog({
  problem,
  part,
  onClose,
  onWritten,
  optionalLeft = false,
  reviews,
}: {
  problem: Problem
  /** 段に分けた問題で書き出す段の番号 (problem はその段だけを見る形. 段が 1 つなら省く) */
  part?: number
  onClose: () => void
  /** 書き出せたときに呼ぶ (問題の画面の通知を片付けるため) */
  onWritten?: () => void
  /**
   * 答えなくても書き出せる任意の問いが残っているか (一覧に出さないことを書き添える. 要点の
   * 「まだ答えていない問い」の数より一覧が少ない理由が分かるように)
   */
  optionalLeft?: boolean
  /**
   * 見直すところ (問題の画面の要点の「見直す <数> 件」と確認の欄の一覧と同じもの. データからの確認も
   * 含む). 省くと問題の確認の「見直す」を全て出す (段ごとに書き出すときなど)
   */
  reviews?: Finding[]
}) {
  const api = useApi()
  const quoted = useQuotedStep()
  // 画像の領域と点群, 画像と表の生成, 並べる, まとめる, 異常の検知, 効果の見積もり, 価格の最適化, 需要の予測と発注, 方策の, 列の予測と違う既定の名前と次にすること
  // 骨組みの型は ML-Quest の skeleton_type (書き出せるのは機械学習を使うときだけなので, 無いか知らない型なら列の予測)
  const given = problem.skeleton_type
  const type = given !== null && Object.hasOwn(DEFAULT_NAMES, given) ? given : 'column'
  // 異常の検知の度合いの決め方と正解の出どころ (次にすることの出し分け. 距離は学習しない)
  const distance = answerOf(problem, 'ml.parts.0.anomaly.score') === 'distance'
  const labeled = answerOf(problem, 'ml.parts.0.target.source') === 'few'
  // 効果の見積もりの効果の決め方 (S-learner は処置の列を入力の終わりに足した 1 つの予測)
  const sLearner = answerOf(problem, 'ml.parts.0.uplift.learner') === 's_learner'
  // 方策の環境の登録名 (次にすることの環境の手順の出し分け)
  const envId = answerOf(problem, 'ml.parts.0.env_id')?.trim() || null
  // 欄に打つまでは既定の場所を出す. 書き出し済みなら記録の場所 (書き出し直しで別の場所を作らない),
  // 無ければ書き出し先の既定の親 (読んでいる間は null) の下
  const projectsDir = useProjectsDir()
  const [typed, setPath] = useState<string | null>(null)
  const path = typed ?? defaultProjectPath(problem, projectsDir ?? undefined)
  // 名前とフォルダ名が違う理由を欄の下に出すか. 出すのは, 欄の値が名前から作った既定の場所のままで,
  // 名前にフォルダ名で替える記号があるとき
  const named =
    !problem.project?.path?.startsWith('/') &&
    path === defaultProjectPath({ name: problem.name }, projectsDir ?? undefined) &&
    hasReplacedSymbols(problem.name)
  // 開いたら書き出すディレクトリの欄に focus を置く (最初に打つ欄のため)
  const pathInput = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  // 「それでも書き出す」は確かめた一覧の目印で記録する (一覧が変われば確かめ直す)
  const errors = problem.open_errors
  const signature = errors.map((f) => `${f.id}\u0000${f.message}`).join('\u0001')
  const [confirmed, setConfirmed] = useState<string | null>(null)
  const accepted = errors.length > 0 && confirmed === signature
  // まだ答えていない問い (todo) は, 直すところ (rest) と分けて出す (答えていないだけのユーザーに
  // 「直すところ」と出すと, 間違えていないのに怒られているように読めるため)
  const { todo, rest } = splitTodo(problem.questions, errors)
  // 見直すところ. 問題の画面から渡されたら, 要点と確認の欄と同じ一覧と数を出す (数が食い違うと, どれかを
  // 見落としたように読めるため). 問題の画面は, まだたどり着いていない節にある, 答えていない問いの
  // 「見直す」を出さないが, ここではそれも別の見出しで出す (書き出す前に一度は目に入るように).
  // 書き出しは止めないので, 確認の印は要らない
  const own = problem.findings.filter((f) => f.level === 'warning')
  const warnings = reviews ?? own
  const shown = new Set(warnings.map((f) => `${f.id}\u0000${f.message}`))
  const ahead = reviews ? own.filter((f) => !shown.has(`${f.id}\u0000${f.message}`)) : []
  const reviewCount = warnings.length + ahead.length
  const heading =
    rest.length === 0
      ? `まだ答えていない問いが ${todo.length} 問あります`
      : todo.length > 0
        ? `直すところが ${rest.length} 件、まだ答えていない問いが ${todo.length} 問あります`
        : `直すところが ${rest.length} 件残っています`
  // 問題の確認で出た直すところが残ると推論の段階に渡す値を作れない (入れたデータの確認
  // だけなら作れるが, 直すまでつながない). ML-Quest の README の書き分けと同じ
  const checked = problem.handoff === null
  // ファイルの組, 画像と表の生成, 並べる, まとめる, 方策パッケージは意思決定を持たないので, 損得と制約の
  // 注意は列の予測, 効果の見積もり (配る数の上限), 価格の最適化 (値段の候補と変える幅の上限),
  // 需要の予測と発注 (発注の判断の損と上限) だけ
  const dropped =
    (type === 'column' || type === 'uplift' || type === 'price' || type === 'demand') &&
    decisionDropped(errors)
  const client = useQueryClient()
  const { onStageChange, nextStage, onProgressChange, embedded } = useStage()
  // 書き出した後に移る段階 (ML-Studio が渡したときだけ. 単独では文だけ)
  const next = onStageChange && nextStage ? nextStage : null
  const write = useMutation({
    // 書き出した時点の確認 (読み直した一覧が変わっても, 次にすることはその時点のまま)
    mutationFn: (sent: { accept: boolean; dropped: boolean }) =>
      api.writeProject(problem.id, {
        path: path.trim(),
        name: name.trim() || undefined,
        overwrite,
        // 一覧を確かめたときだけ
        accept_errors: sent.accept || undefined,
        part,
      }),
    // 書き出した場所は問題の設定に保存されるので, 読み直して受け渡しの値に出す (読み直した
    // 目印と同じなので, 他で変わった通知は出ない)
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['problem', problem.id] })
      // 同じ場所に書き出すと問題の目印は変わらないので, 問題の画面のボタンが読む進捗も読み直す
      void client.invalidateQueries({ queryKey: ['progress', problem.id] })
      // 書き出した場所は後ろの段階の前提の物なので, ML-Studio に進みを読み直してもらう
      onProgressChange()
      onWritten?.()
      // ML-Studio の下では, ボタンの名前 (「書き出して次の段階へ」) のとおり次の段階へ移る
      if (next) onStageChange?.(next)
    },
    // 画面の一覧に無い直すところが見つかった (409) ら, 読み直して一覧を出す
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) {
        void client.invalidateQueries({ queryKey: ['problem', problem.id] })
      }
    },
  })
  // 前に書き出した場所への書き出し直し (上書きの印が無いと既にあるファイルで断られる)
  const again = !!problem.project?.path && path.trim() === problem.project.path
  // 上書きしないで既にあるファイルに当たった (ML-Quest の 400 の文) ときの案内
  const exists =
    !overwrite &&
    write.error instanceof ApiError &&
    write.error.status === 400 &&
    write.error.message.includes('が既にあります')
  // 書き出した後の, データセットとモデルの定義の保存場所 (方策の骨組みはモデルの定義だけを持つ)
  const project = write.data?.project
  const entries: [string, string | null | undefined][] = [
    ['データセット', project?.dataset],
    ['モデルの定義', project?.model_spec],
  ]
  const places = entries.filter((entry): entry is [string, string] => !!entry[1])
  return (
    <Dialog
      title="学習のプロジェクトを書き出す"
      onClose={onClose}
      busy={write.isPending}
      initialFocus={pathInput}
    >
      <div className="mb-3 flex flex-col gap-1 text-xs text-ink-2">
        <p>
          {type === 'group_ready'
            ? '既製のモデルの埋め込みで写真をグループに分ける雛形を書き出します。学習はしません。'
            : type === 'search'
              ? '既製のモデルの埋め込みで、似た写真を探す推論パッケージを作る雛形を書き出します。学習はしません。'
              : type === 'ready'
                ? '既製のモデルの推論パッケージを作る雛形を書き出します。学習はしません。'
                : type === 'anomaly' && distance
                  ? '正常の行の中心と散らばりから異常スコアを数える雛形を書き出します。学習はしません。'
                  : '学習のプロジェクトの雛形を書き出します。'}
          {/* 使う人は README のコマンドでなく画面で次の段階へ進むので, README の手順は案内しない.
              単独で作った問題も ML-Studio で開ける (問題の保存場所の既定が同じ) */}
          {next
            ? `書き出すと、${STAGE_NAMES[next]}の段階へ移ります。`
            : embedded
              ? ''
              : '次の段階へは、書き出した後に ML-Studio でこの問題を開いて進みます。'}
        </p>
        <details>
          <summary className="cursor-pointer">書き出すファイル</summary>
          <ul className="mt-1 list-disc pl-5 font-mono">
            {(type === 'group_ready' || type === 'search' || type === 'ready'
              ? ['configs/default/bundle.yaml', 'bundle.py', 'README.md', 'problem.yaml']
              : [
                  'configs/',
                  'train.py',
                  'README.md',
                  'problem.yaml',
                  ...(type === 'policy' ? ['model.py', 'env.py (登録名が無いとき)'] : []),
                ]
            ).map((file) => (
              <li key={file}>{file}</li>
            ))}
          </ul>
        </details>
      </div>
      <div className="flex flex-col gap-3">
        <PathField
          inputRef={pathInput}
          id="project-path"
          label="書き出すフォルダ (無ければ作る)"
          value={path}
          onChange={(value) => {
            setPath(value)
            write.reset()
          }}
          pickFiles={false}
          hint={`学習のスクリプト、データセット、モデルの定義の保存場所をここに作ります。後続の段階は問題の記録から場所を読むので、入力し直す必要はありません。${
            named
              ? '名前の記号のうち、フォルダ名に使えないものは「-」に替えるか取り除いています。'
              : ''
          }`}
        />
        <div>
          <label htmlFor="experiment-name" className="mb-1 block text-xs font-medium text-ink-2">
            実験の名前 (任意。省略すると{DEFAULT_NAMES[type]}から)
          </label>
          <input
            id="experiment-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value)
              write.reset()
            }}
            className="h-8 w-full rounded-lg border border-line bg-surface px-2 text-sm"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={overwrite}
            aria-describedby={again && !overwrite && !write.data ? 'overwrite-note' : undefined}
            onChange={(event) => {
              setOverwrite(event.target.checked)
              write.reset()
            }}
          />
          既にあるファイル (problem.yaml、README.md、configs、
          {type === 'ready' || type === 'search' || type === 'group_ready'
            ? 'bundle.py'
            : 'train.py'}
          {type === 'policy' ? '、model.py、env.py' : ''}、入れたデータをコピーした data/)
          を上書きする
        </label>
        {/* 書き出した直後は記録の場所が今の場所と同じになるが, 今書いた物なので出さない */}
        {again && !overwrite && !write.data && (
          <p id="overwrite-note" className="-mt-2 pl-6 text-xs text-ink-2">
            この場所には前に書き出したファイルがあります。書き出し直すには「上書きする」に印を付けてください。手で書き換えたファイルも、新しく書き出す中身に置き換わります。
          </p>
        )}
        {errors.length > 0 && !write.data && (
          <section
            aria-labelledby="open-errors-title"
            className={
              rest.length > 0
                ? 'rounded-lg border border-critical/30 bg-critical/5 px-3 py-2 text-sm'
                : 'rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm'
            }
          >
            <h3 id="open-errors-title" className="mb-1 flex items-center gap-1.5 font-medium">
              {rest.length > 0 && (
                <AlertTriangle className="size-4 shrink-0 text-critical-text" aria-hidden />
              )}
              {heading}
            </h3>
            {optionalLeft && (
              <p className="mb-1 text-xs text-ink-2">
                答えなくても書き出せる任意の問いは、この一覧に出していません。
              </p>
            )}
            <p id="open-errors-note" className="mb-2 text-xs text-ink-2">
              {rest.length > 0
                ? '直してから書き出すことを勧めます。残ったまま書き出すと、README.md の最後に一覧を残します。'
                : '答えてから書き出すことを勧めます。答えないまま書き出すと、README.md の最後に一覧を残します。'}
            </p>
            <details className="mb-2 text-xs text-ink-2">
              <summary className="cursor-pointer">残したまま書き出すと</summary>
              <p className="mt-1">
                {checked
                  ? rest.length > 0
                    ? `問題の確認の直すところが残ります。${STAGE_NAMES.infer}の段階に渡す値を作れず、直すまで問題につなげません。`
                    : `${STAGE_NAMES.infer}の段階に渡す値を作れず、答えるまで問題につなげません。`
                  : '入れたデータの確認の直すところだけです。渡す値は作れますが、直すまで問題にはつながりません。'}
              </p>
              {dropped && (
                <ul className="mt-1 list-disc pl-5">
                  <li>
                    {type === 'uplift'
                      ? '損得と制約: 配る数の上限を付けずに書き出す (config の uplift.budget は空)。'
                      : type === 'price'
                        ? '損得と制約: 値段の候補と変える幅の上限を付けずに書き出す (config の price は空)。空のままでは学習の前に止まります。'
                        : type === 'demand'
                          ? '損得と制約: 発注の判断の損と上限を付けずに書き出す (config の order は空)。空のままでは学習の前に止まります。'
                          : '損得と制約: 推論パッケージは意思決定の既定値を付けずに作ります。'}
                  </li>
                </ul>
              )}
            </details>
            {todo.length > 0 && (
              <ul aria-label="まだ答えていない問い" className="mb-2 list-disc pl-5 text-xs">
                {todo.map((finding) => (
                  <li key={finding.id} className="break-words">
                    {questionTitle(problem, finding) ?? (
                      <span className="font-mono">{finding.id}</span>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {rest.length > 0 && (
              <ul aria-label="残っている直すところ" className="mb-2 list-disc pl-5 text-xs">
                {rest.map((finding) => {
                  const title = questionTitle(problem, finding)
                  return (
                    <li key={`${finding.id}:${finding.message}`} className="break-words">
                      {title ?? <span className="font-mono">{finding.id}</span>}:{' '}
                      <span className="whitespace-pre-line">{finding.message}</span>
                    </li>
                  )
                })}
              </ul>
            )}
            {reviewCount > 0 && <WarningList problem={problem} warnings={warnings} ahead={ahead} />}
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={accepted}
                aria-describedby="open-errors-note"
                onChange={(event) => {
                  setConfirmed(event.target.checked ? signature : null)
                  write.reset()
                }}
              />
              それでも書き出す (一覧を確認した)
            </label>
          </section>
        )}
        {errors.length === 0 && reviewCount > 0 && !write.data && (
          <section
            aria-labelledby={warnings.length > 0 ? 'review-findings-title' : 'review-ahead-title'}
            className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
          >
            <WarningList problem={problem} warnings={warnings} ahead={ahead} />
          </section>
        )}
        {write.error && <ErrorBox error={write.error} />}
        {exists && (
          <p className="text-xs text-ink-2">
            同じ名前のファイルがあるので書き出せませんでした。上書きしてよければ「上書きする」に印を付けてから、もう一度書き出してください。
          </p>
        )}
        {write.data && (
          <div
            role="status"
            className="rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm"
          >
            <p className="mb-2 flex flex-wrap items-center gap-2">
              <Badge tone="done">書き出し済み</Badge>
              <span>書き出しました。次の段階は、この場所を自動で読みます。</span>
            </p>
            {next && (
              <div className="mb-2">
                <Button variant="primary" onClick={() => onStageChange?.(next)}>
                  {STAGE_NAMES[next]}の段階へ
                </Button>
              </div>
            )}
            {/* 場所, ファイル, 手順は慣れた人向けなので閉じておく (使う人は画面で次の段階へ進む) */}
            <details className="text-xs">
              <summary className="cursor-pointer text-ink-2">
                詳しく (書き出した場所、ファイル、次にすること)
              </summary>
              <p className="mt-1 mb-1 font-mono [overflow-wrap:anywhere]">{write.data.path}</p>
              <ul className="mb-2 list-disc pl-5 font-mono text-xs">
                {write.data.files.map((file) => (
                  <li key={file}>{file}</li>
                ))}
              </ul>
              <p className="mb-2 text-xs text-ink-2">
                この場所を問題に記録しました。後続の段階は、この記録から場所を読みます。
                {places.map(([label, place]) => (
                  <Fragment key={label}>
                    {label}は <span className="font-mono [overflow-wrap:anywhere]">{place}</span>{' '}
                    に置きます。
                  </Fragment>
                ))}
              </p>
              <p className="mb-1 font-medium">次にすること (書き出した README.md にも同じ手順)</p>
              {type === 'group_ready' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>グループに分ける写真のフォルダを config の data.photos の場所に置きます。</li>
                  <li>
                    推論パッケージを作る環境に ML-Inference と、torchvision の重みを読む
                    ML-ModelControl (ml-modelcontrol[torchvision]) を入れ、{STAGE_NAMES.data}、
                    {STAGE_NAMES.model}、{STAGE_NAMES.train}の段階は通らずに bundle.py
                    を動かします。写真を既製のモデルで埋め込み、k-means
                    でグループに分けてグループの安定性とグループの要約を outputs/groups
                    に残し、outputs/inference に既製の埋め込みのグループ分けの推論パッケージを作る
                    (重みは推論パッケージにコピーせず、使うときに出どころから読みます)。
                  </li>
                  <li>
                    hash を決めていなければ、作るときに計算した hash が出ます。その値を config の
                    ready.sha256 と問題に書くと、次から重みのバージョンを固定できます。
                  </li>
                  <li>
                    作った推論パッケージを{STAGE_NAMES.infer}
                    の段階で登録し、写真を渡して、写真ごとのグループとグループの要約を見ます。
                    {write.variables?.accept &&
                      '推論パッケージは作れますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'search' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    索引にする写真のフォルダを config の data.photos の場所に置きます。写真が
                    &lt;種類&gt;/&lt;写真&gt; の形なら、種類を評価の正解に使う
                    (無ければ評価は無く、並んだ写真と近さを見て確認します)。
                  </li>
                  <li>
                    推論パッケージを作る環境に ML-Inference と、torchvision の重みを読む
                    ML-ModelControl (ml-modelcontrol[torchvision]) を入れ、{STAGE_NAMES.data}、
                    {STAGE_NAMES.model}、{STAGE_NAMES.train}の段階は通らずに bundle.py
                    を動かします。写真を既製のモデルで埋め込み、索引と検証用のクエリに分けて
                    Recall@K と NDCG@K を数え、outputs/inference に検索の推論パッケージを作ります
                    (重みは推論パッケージにコピーせず、使うときに出どころから読みます)。
                  </li>
                  <li>
                    hash を決めていなければ、作るときに計算した hash が出ます。その値を config の
                    ready.sha256 と問題に書くと、次から重みのバージョンを固定できます。
                  </li>
                  <li>
                    作った推論パッケージを{STAGE_NAMES.infer}
                    の段階で登録し、クエリの写真を渡して、見た目の近い順の写真と 1
                    件のクエリの待ち時間を見ます。
                    {write.variables?.accept &&
                      '推論パッケージは作れますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'ready' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    推論パッケージを作る環境に ML-Inference と、torchvision の重みを読む
                    ML-ModelControl (ml-modelcontrol[torchvision]) を入れ、{STAGE_NAMES.data}、
                    {STAGE_NAMES.model}、{STAGE_NAMES.train}の段階は通らずに bundle.py
                    を動かします。config (configs/default/bundle.yaml) の ready
                    の値で、outputs/inference に推論パッケージを作ります
                    (重みは推論パッケージにコピーせず、使うときに出どころから読みます)。
                  </li>
                  <li>
                    hash を決めていなければ、作るときに計算した hash が出ます。その値を config の
                    ready.sha256 と問題に書くと、次から重みのバージョンを固定できます。
                  </li>
                  <li>
                    作った推論パッケージを{STAGE_NAMES.infer}
                    の段階で登録し、画像を渡して種類の名前と信頼度を返します。当たり具合は比べる正解が無いので、別の方法で確認します。
                    {write.variables?.accept &&
                      '推論パッケージは作れますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'policy' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {envId
                      ? `環境は Gymnasium の ${envId} (config の env.id)。学習する環境に ML-Found と Gymnasium を入れる。`
                      : '環境の登録名を答えていないので、自作の環境の雛形 env.py (ProjectEnv) を実際の環境 (自作のシミュレータ、実機とのつなぎ) に書き換えます。登録した環境なら config の env.id に名前を書きます。'}
                  </li>
                  <li>
                    安全上の制約: config の guards に、問題の安全上の制約
                    (行動の範囲と止める条件の文)
                    を観測と行動の空間に合わせた数で書きます。範囲と方策を使ってよいかは決める人が決めます。
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py を動かして学習する (方策のモデルは model.py
                    の PolicyNet)。
                  </li>
                  <li>
                    学習の後に、実験の中の policy/
                    に安全上の制約と一緒に方策の推論パッケージを書き出し、安全上の制約をかけたまま環境で動かした結果を
                    evaluations/ に書きます。実機での実行はツールの外です。
                    {write.variables?.accept &&
                      'README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'generate' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {STAGE_NAMES.data}
                    の段階で画像のフォルダを読み、目的変数の無いレシピで検証用の分割を作って
                    outputs/dataset に書き出します (画像のフォルダを入れていれば data/
                    にコピーしてあります)。
                  </li>
                  <li>
                    {STAGE_NAMES.model}の段階で組んだ定義
                    (入力はノイズを加えた画像と時刻、出力は加えたノイズ) を models/model.yaml
                    に保存する。定義が無いうちは仮のモデルで学習します。
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py を動かして学習します。loss
                    と、作った画像の見本 (samples/) で見ます。
                  </li>
                  <li>
                    定義を置いて学習すると、train.py が実験の中の inference/
                    に件数と種で画像を作る推論パッケージを作るので、{STAGE_NAMES.infer}
                    の段階で登録します (仮のモデルでは作りません)。
                    {write.variables?.accept &&
                      'inference/ は登録できますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'table' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {STAGE_NAMES.data}の段階で表を読み、目的変数の無いレシピで検証用の分割を作って
                    outputs/dataset に書き出します。書き出した列を全て作るので、ID
                    のような列と作らない列は削除し、欠損は埋めるか行を削除します (表を入れていれば
                    data/ にコピーしてあります)。
                  </li>
                  <li>
                    {STAGE_NAMES.model}の段階で表の行を作るモデルを組み、models/model.yaml
                    に保存する。{STAGE_NAMES.model}の段階で開ける例 diffusion_denoiser
                    を、表の列の数と種類の値の数に 合わせて使えます (合わせる数は学習の記録
                    train.log の初めの行に出ます)。定義が無いうちは仮のモデルで学習します。
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py を動かして学習します。列ごとの分布の近さ
                    (小さいほど良い) と、作った表の見本 (samples/) で見ます。
                  </li>
                  <li>
                    定義を置いて学習すると、train.py が実験の中の inference/
                    に行の数と種で表を作る推論パッケージを作るので、{STAGE_NAMES.infer}
                    の段階で登録します (仮のモデルでは作りません)。
                    {write.variables?.accept &&
                      'inference/ は登録できますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'rank' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    反応の表 (1 行が 1 つの反応。ユーザー、アイテム、時刻の列)
                    を学習の設定のデータの場所に置く (表を入れていれば data/
                    にコピーしてあり、そのまま読みます)。
                  </li>
                  <li>
                    {STAGE_NAMES.model}
                    の段階でユーザーとアイテムの点数を出すモデルを組み、models/model.yaml
                    に保存します。{STAGE_NAMES.model}の段階で開ける例 two_tower_retrieval を、
                    {
                      'ユーザーとアイテムの数に合わせて使えます。合わせる数は、学習の記録 train.log の初めの行に出ます。'
                    }
                    定義が無いうちは仮のモデルで学習します。
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py
                    を動かして学習します。反応を時刻の順に分け、ユーザーごとに上位 K 件を並べて
                    Recall@K と NDCG (大きいほど良い) を数え、人気順と比べます。
                  </li>
                  <li>
                    学習の後に、推論パッケージを実験の inference/ に作るので、{STAGE_NAMES.infer}
                    の段階の実験の一覧から登録して推論します。作れない定義のときは、その理由を
                    train.log に書きます。
                    {write.variables?.accept &&
                      'README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'group' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    グループ分けする表 (1 行が 1 つの対象。顧客など)
                    を学習の設定のデータの場所に置きます (表を入れていれば data/
                    にコピーしてあり、そのまま読みます)。読むのはグループ分けに使う列と
                    行を見分ける列だけ。
                  </li>
                  <li>
                    {STAGE_NAMES.model}
                    の段階で行の特徴から埋め込みを作るモデルを組み、models/model.yaml に保存します。
                    {STAGE_NAMES.model}の段階で開ける例 contrastive_encoder を、
                    {
                      'エンコード後の列数に合わせて使えます。幅は、学習の記録 train.log の初めの行に出ます。'
                    }
                    定義が無いうちは仮のモデルで学習します。
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py を動かし、シルエット係数 (大きいほど良い)
                    で最も良いモデルを選びます。学習の後にグループの安定性とグループの要約を
                    evaluations/ に書き、列をそのままグループに分けたものと比べます。
                  </li>
                  <li>
                    推論パッケージは作りません。実験に学習した重み、行ごとのグループの割り当て、列のエンコードとグループの中心が残り、その実験で新しい行をグループに割り当てられます。
                    {write.variables?.accept &&
                      'README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : type === 'anomaly' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {`${STAGE_NAMES.data}の段階で、異常の検知の表をデータセットの書き出し先 (config の data.dataset。既定は outputs/dataset) に書き出します。学習用は正常の行だけで、異常の行は検証用とテスト用に入ります。欠損値と種類の列は前処理で無くします (表を入れていれば data/ にコピーしてあります)。`}
                  </li>
                  <li>
                    {distance
                      ? 'モデルの定義は必要ありません (距離は学習用の正常の行の中心と散らばりを数えるだけ)'
                      : `${STAGE_NAMES.model}の段階で行を縮めて戻すオートエンコーダーを組み、models/model.yaml に保存します。その段階で開ける例 tabular_autoencoder を、列の数に合わせて使えます。列の数は、学習の記録 train.log の初めの行に出ます。定義が無いうちは仮のモデルで学習します。`}
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py を動かします。
                    {labeled
                      ? '異常の行のある分割で、Precision@K と PR-AUC を evaluations/ に書きます。'
                      : '正解が無いので、異常スコアの分布と上位 K 行の要約 (行の id、異常スコア、最も外れた列) を evaluations/ に書きます。'}
                  </li>
                  <li>
                    学習の後に、異常スコアを出す推論パッケージを実験の inference/ に作ります
                    {!distance && ' (仮のモデルでは作りません)'}。推論の 1
                    回で、異常スコアの高い順に、人が確認できる件数の上限まで行を確認に回します。
                    {write.variables?.accept &&
                      `推論パッケージは${STAGE_NAMES.infer}の段階で登録して使えます。件数の上限などは、README.md の最後に書いた問いに答え、直すところを直すまで問題につながりません。`}
                  </li>
                </ol>
              ) : type === 'uplift' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {`${STAGE_NAMES.data}の段階で、介入の記録の表をデータセットの書き出し先 (config の data.dataset。既定は outputs/dataset) に書き出します。分割は処置で層を作り、全ての分割に処置群と対照群が入ります。処置は無作為に配った記録を前提にするので、処置群と対照群のバランスと、配った後に決まる列を、${STAGE_NAMES.data}の段階で確認します。欠損値は前処理で無くします。種類の列は${quoted('one_hot')}の手順で数の列にします。表を入れていれば、data/ にコピーしてあります。`}
                  </li>
                  <li>
                    {sLearner
                      ? `${STAGE_NAMES.model}の段階で、行の特徴の最後に処置の列 (1 か 0) を足した x から結果の予測 outcome を出す定義を組みます。定義は models/model.yaml に保存します。その段階で開ける例 tabular_uplift_s を、列の数 + 1 (処置の列の分) に合わせて使えます。列の数は、学習の記録 train.log の初めの行に出ます。定義が無いうちは仮のモデルで学習します。`
                      : `${STAGE_NAMES.model}の段階で、行の特徴 x から処置したときの予測 treated としないときの予測 control を出す定義を組みます。定義は models/model.yaml に保存します。その段階で開ける例 tabular_uplift を、列の数に合わせて使えます。列の数は、学習の記録 train.log の初めの行に出ます。定義が無いうちは仮のモデルで学習します。`}
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py
                    を動かします。検証用とテスト用の分割で、Qini 係数
                    (効果の大きい順に配ったときに、でたらめに配るよりどれだけ良いか) と上位 K
                    割の効果の差 (処置群と対照群の結果の平均の差) と Qini 曲線を evaluations/
                    に書き、行ごとの効果 (uplift_effects.csv) を実験に残します。
                  </li>
                  <li>
                    {`学習の後に、${STAGE_NAMES.infer}の段階が読む効果の決め方 (uplift_estimator.json) と前処理のレシピのコピーを実験に残し、効果の推論パッケージを実験の inference/ に作ります (${sLearner ? '処置の列を入力の終わりに足した 1 つの予測の推論パッケージ。' : ''}仮のモデルでは作りません)。推論の 1 回で、効果の高い順に上限の数まで配ります`}
                    。配った効果は、配る相手を無作為に分けて試して確認します。
                    {write.variables?.accept &&
                      'README.md の最後の一覧を直すまで問題にはつながりません。'}
                    {write.variables?.dropped &&
                      '損得と制約に直すところが残ったので、配る数の上限は空 (config の uplift.budget) のまま。'}
                  </li>
                </ol>
              ) : type === 'price' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {`${STAGE_NAMES.data}の段階で、値段を変えた記録の表をデータセットの書き出し先 (config の data.dataset。既定は outputs/dataset) に書き出します。分割は値段の段 (値段の高さで行を分けた組) で層を作ります。値段は試しに変えた記録 (無作為に近い) を前提にするので、商品ごとの試した値段と、値段と他の列の偏りを、${STAGE_NAMES.data}の段階で確認します。欠損値は前処理で無くします。種類の列は${quoted('one_hot')}の手順で数の列にします。表を入れていれば、data/ にコピーしてあります。`}
                  </li>
                  <li>
                    {`${STAGE_NAMES.model}の段階で、行の特徴 x (最後の列が値段) から販売数の予測 units を出す定義を組みます。定義は models/model.yaml に保存します。その段階で開ける例 tabular_price を、列の数に合わせて使えます。列の数は、学習の記録 train.log の初めの行に出ます。定義が無いうちは仮のモデルで学習します。`}
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py
                    を動かします。学習の後に、今の値段に候補の割合をかけた値段で販売数を予測し、変える幅の上限を超えない候補の中で見込みの利益
                    ((値段 − 原価) × 予測した数)
                    が最も大きい値段を商品ごとに選びます。検証用とテスト用の分割で、販売数の誤差、弾力性
                    (値段を 1 % 上げたときに販売数が何 % 変わるか)、見込みの利益を比べた結果を
                    evaluations/ に書き、商品ごとの選んだ値段 (price_choices.csv) を実験に残します。
                  </li>
                  <li>
                    学習の後に、{STAGE_NAMES.infer}の段階が読む値段の決め方 (price_estimator.json)
                    と前処理のレシピのコピーを実験に残し、値段の推論パッケージを実験の inference/
                    に作ります (config の data.source
                    の元の表があれば、推論パッケージが選んだ値段を実験と比べます。仮のモデルでは作りません)。選ぶ値段は見積もりで、値段を変えた効果は値段を試して確認します。
                    {write.variables?.accept &&
                      'README.md の最後の一覧を直すまで問題にはつながりません。'}
                    {write.variables?.dropped &&
                      '損得と制約に直すところが残ったので、値段の候補と変える幅の上限は空 (config の price) のまま。書き足すか、直して書き出し直すまで学習の前に止まります。'}
                  </li>
                </ol>
              ) : type === 'demand' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {`${STAGE_NAMES.data}の段階で、需要の記録の表 (1 行が商品と発注を決める日。正解は予測期間の販売数の合計) をデータセットの書き出し先 (config の data.dataset。既定は outputs/dataset) に書き出します。分割は発注を決める日の順。過去の販売数は${quoted('lag')}の手順でずらした列に、曜日は${quoted('datetime_parts')}の手順で列にします。商品ごとの記録の日数、欠損の日、在庫が 0 の日を、${STAGE_NAMES.data}の段階で確認します。欠損値は前処理で無くします。種類の列は${quoted('one_hot')}の手順で数の列にします。表を入れていれば、data/ にコピーしてあります。`}
                  </li>
                  <li>
                    {`${STAGE_NAMES.model}の段階で、行の特徴 x から水準の小さい順の分位点 quantiles を出す定義を組みます。定義は models/model.yaml に保存します。その段階で開ける例 tabular_demand を、列の数と学ぶ水準の数に合わせて使えます。列の数は、学習の記録 train.log の初めの行に出ます。定義が無いうちは仮のモデルで学習します。`}
                  </li>
                  <li>
                    {STAGE_NAMES.train}の段階で train.py を動かします。学ぶ水準 (0.5 と水準 τ
                    を含む) の pinball loss で学び、学習の後に、発注を決める日の行ごとに τ
                    (品切れの損 / (品切れの損 + 売れ残りの損))
                    の分位点から在庫の数を引いた数の切り捨てと切り上げのうち、見込みの損の小さい方を上限で切って発注の数を決めます。検証用とテスト用の分割で、0.5
                    の分位点の誤差、pinball loss
                    と、実際の需要での発注の数の損を前の期間と同じ数の発注の損と比べた結果を
                    evaluations/ に書き、発注の数 (demand_orders.csv) を実験に残します。
                  </li>
                  <li>
                    学習の後に、{STAGE_NAMES.infer}の段階が読む需要の決め方 (demand_estimator.json)
                    と前処理のレシピのコピーを実験に残し、需要の推論パッケージを実験の inference/
                    に作ります (config の data.source
                    の元の表があれば、推論パッケージが出す発注の数を実験と比べます。仮のモデルでは作りません)。発注の数は見積もりで、品切れの多い商品は需要を少なめに見積もるので、実際の損は発注の後の販売数で確認します。
                    {write.variables?.accept &&
                      'README.md の最後の一覧を直すまで問題にはつながりません。'}
                    {write.variables?.dropped &&
                      '損得と制約に直すところが残ったので、発注の判断の損と上限は空 (config の order) のまま。書き足すか、直して書き出し直すまで学習の前に止まります。'}
                  </li>
                </ol>
              ) : type === 'items' ? (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    データセットを入れていれば data/ のコピーを読みます。入れていなければ、README.md
                    にあるデータセットの書き出しの関数で、outputs/dataset に書き出します。
                  </li>
                  <li>
                    {STAGE_NAMES.model}の段階で組んだ定義を models/model.yaml (config の model.spec
                    の場所) に保存します。定義が無いうちは仮のモデルで学習します。
                  </li>
                  <li>{STAGE_NAMES.train}の段階で train.py を動かして学習します。</li>
                  <li>
                    定義を置いて学習すると、train.py が実験の中の inference/
                    に推論パッケージを作るので、{STAGE_NAMES.infer}の段階で登録して推論する
                    (仮のモデルでは作りません)。
                    {write.variables?.accept &&
                      'inference/ は登録できますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                  </li>
                </ol>
              ) : (
                <ol className="list-decimal pl-5 text-xs">
                  <li>
                    {STAGE_NAMES.data}の段階でデータを読み、右の「{STAGE_NAMES.data}
                    」の値でデータセットを outputs/dataset に書き出します。
                  </li>
                  <li>{STAGE_NAMES.model}の段階でモデルを組み、models/model.yaml に置きます。</li>
                  <li>
                    {STAGE_NAMES.train}の段階の「学習の準備」で必要なもの (config の requires)
                    を入れ、train.py
                    を動かして学習します。今のやり方をデータで書いていれば、検証用とテスト用で今のやり方と比べた評価も残ります。
                  </li>
                  <li>
                    実験の中の inference/ を{STAGE_NAMES.infer}の段階で登録して推論します。
                    {write.variables?.accept &&
                      'inference/ は登録できますが、README.md の最後の一覧を直すまで問題にはつながりません。'}
                    {write.variables?.dropped &&
                      '損得と制約に直すところが残ったので、推論パッケージに意思決定の既定値は付かない。'}
                  </li>
                </ol>
              )}
            </details>
          </div>
        )}
        <div className="flex justify-end gap-2">
          {/* 書き出す途中は枠の閉じるのボタンと同じく閉じない (結果を見せるため) */}
          <Button variant="ghost" onClick={onClose} disabled={write.isPending}>
            閉じる
          </Button>
          <Button
            // 書き出した後は, 次の段階へのボタンだけを緑にする (緑は 1 画面に 1 つ)
            variant={write.isSuccess && next ? 'secondary' : 'primary'}
            icon={FolderOutput}
            // 直すところが残っていれば, 「それでも書き出す」を確かめるまで押せない. 書き出した後は,
            // 場所, 名前, 上書きを変えるまで押せない (同じ場所の書き出し直しは上書きのエラーになるため)
            disabled={
              (typed === null && projectsDir === null) ||
              !path.trim() ||
              write.isPending ||
              write.isSuccess ||
              (errors.length > 0 && !accepted)
            }
            aria-describedby={errors.length > 0 && !accepted ? 'open-errors-title' : undefined}
            onClick={() => write.mutate({ accept: accepted, dropped: accepted && dropped })}
          >
            {write.isPending
              ? '書き出しています…'
              : write.isSuccess
                ? '書き出し済み'
                : `${
                    accepted
                      ? rest.length > 0
                        ? '直すところが残ったまま'
                        : '答えていない問いが残ったまま'
                      : ''
                  }${next ? EXPORT_AND_GO : '書き出す'}`}
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
