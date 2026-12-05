import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRight, CheckCircle2, Download, FolderOutput, Pencil, Trash2 } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router'

import { useApi } from '../../api/client'
import type { Finding, Problem } from '../../api/types'
import { Button, Card, ErrorBox, PageHeader, Spinner } from '../../components/common'
import { toLevers } from '../../lib/draft'
import { formatTime } from '../../lib/format'
import { useShortPath } from '../../lib/useShortPath'
import { LEVEL_NAMES } from '../../lib/labels'
import { STAGE_NAMES, useStage } from '../../lib/stage'
import { useExportAndGo } from './exportAndGo'
import { HandoffCard } from './HandoffCard'
import { ProjectDialog } from './ProjectDialog'
import { QuestionField } from './QuestionField'
import { RequiresCard } from './RequiresCard'
import { SensitivityPanel } from './SensitivityPanel'

/** 節の数 (ML-Quest の SECTIONS) */
const SECTION_COUNT = 10

/** 検索の引数 section の節 (無いか範囲の外なら null) */
function askedSection(text: string | null): number | null {
  const number = Number(text)
  return text && Number.isInteger(number) && number >= 1 && number <= SECTION_COUNT ? number : null
}

/**
 * 課題の分解 (3 の節) で機械学習で手伝う行が 2 つ以上あるときの, 役割の問いの下の案内.
 * 1 つの問題に書ける機械学習の役割は 1 つなので, 残りの行は別の問題で書くよう案内する
 */
function ExtraMlRows({ problem }: { problem: Problem }) {
  const decomposition = problem.questions.find((q) => q.id === 'decomposition')
  const rows = toLevers(decomposition?.value).filter((row) => row.ml)
  if (rows.length < 2) return null
  return (
    <div
      role="note"
      className="mt-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2"
    >
      <p className="mb-1">
        {`3 の節で「機械学習で手伝う」に印を付けた行が ${rows.length} つあります。` +
          '今は 1 つの問題に機械学習の役割を 1 つだけ書けます。' +
          'この問題ではどれか 1 つの行の役割を書き、残りの行は新しい問題を作って書いてください。'}
      </p>
      <ul className="list-disc pl-5">
        {rows.map((row, index) => (
          <li key={index} className="break-words">
            {row.lever || row.cause}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 見本を開いたときに, 見本のデータを入れられなかった理由 (一覧の画面が移動の state で渡す) */
function sampleDataError(state: unknown): string | null {
  if (typeof state !== 'object' || state === null || !('sampleDataError' in state)) return null
  return typeof state.sampleDataError === 'string' ? state.sampleDataError : null
}

/** 確認から移る先 (問いと, その問いの節) */
interface Jump {
  id: string
  section: number
}

/**
 * 移る先の節を描いた 1 回だけ試し, 問いが見えていれば見える所に出して入力へ移す. 見つからなくても
 * 目印は外す (後でその問いが現れたときに focus を奪わないため)
 */
function focusJumpTo(jumping: { current: Jump | null }, section: number) {
  const target = jumping.current
  if (target === null || target.section !== section) return
  jumping.current = null
  const field = document.getElementById(`field-${target.id}`)
  if (!field || field.closest('[hidden]')) return
  field.scrollIntoView({ block: 'center' })
  ;(document.getElementById(`q-${target.id}`) ?? field).focus()
}

/** 確認の重大度の見た目 */
const LEVEL_STYLE: Record<Finding['level'], string> = {
  error: 'border-critical/30 bg-critical/5',
  warning: 'border-warning/40 bg-warning/5',
  info: 'border-line bg-surface-2',
}

/** 文の終わりの句点 (ML-Quest の文は句点で終わらないことがある) */
function withPeriod(text: string): string {
  return text.endsWith('.') ? text : `${text}.`
}

/**
 * 確認の場所の問い. 手元のデータの項目そのもの (data) と元の場所 (data.origin) の確認は,
 * それを直す欄の 5 の「手元のデータはどこにありますか」(data.source) の問い
 */
function findingQuestion(problem: Problem, id: string) {
  const target = id === 'data' || id === 'data.origin' ? 'data.source' : id
  return problem.questions.find((q) => q.id === target)
}

/** 節ごとの直すところ (error) の数 */
function errorsBySection(problem: Problem): Record<number, number> {
  const counts: Record<number, number> = {}
  for (const finding of problem.findings) {
    if (finding.level !== 'error') continue
    const section = findingQuestion(problem, finding.id)?.section
    if (section !== undefined) counts[section] = (counts[section] ?? 0) + 1
  }
  return counts
}

/** 問いの節の一覧 (広い画面は縦の一覧, 狭い画面は選ぶ欄) */
function SectionList({
  problem,
  current,
  onSelect,
}: {
  problem: Problem
  current: number
  onSelect: (section: number) => void
}) {
  const errors = errorsBySection(problem)
  const isEmpty = (number: number) =>
    !problem.questions.some((q) => q.section === number && q.applies)
  return (
    <>
      <div className="xl:hidden">
        <label htmlFor="section-select" className="mb-1 block text-xs text-ink-2">
          節
        </label>
        <select
          id="section-select"
          value={current}
          onChange={(event) => onSelect(Number(event.target.value))}
          className="h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm"
        >
          {problem.progress.sections.map((s) => (
            <option key={s.number} value={s.number}>
              {s.number}. {s.title}
              {isEmpty(s.number)
                ? ' (今は問いなし)'
                : errors[s.number]
                  ? ` (直す ${errors[s.number]})`
                  : ` (${s.answered}/${s.required})`}
            </option>
          ))}
        </select>
      </div>
      <nav
        aria-label="問いの節"
        className="hidden xl:sticky xl:top-0 xl:block xl:max-h-[calc(100vh-8rem)] xl:overflow-auto"
      >
        <ol className="flex flex-col gap-1">
          {problem.progress.sections.map((section) => {
            const empty = isEmpty(section.number)
            const count = errors[section.number] ?? 0
            const done =
              section.required > 0 && section.answered === section.required && count === 0
            return (
              <li key={section.number}>
                <button
                  type="button"
                  aria-current={section.number === current ? 'step' : undefined}
                  onClick={() => onSelect(section.number)}
                  className={clsx(
                    'flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm',
                    section.number === current
                      ? 'bg-accent-soft font-medium text-accent-text'
                      : 'text-ink-2 hover:bg-surface-2',
                  )}
                >
                  <span className="tabular-nums w-5 text-right text-xs text-ink-3">
                    {section.number}
                  </span>
                  <span className={clsx('flex-1', empty && 'text-ink-3')}>{section.title}</span>
                  {empty ? (
                    <span className="text-xs text-ink-3">問いなし</span>
                  ) : count > 0 ? (
                    <span className="text-xs text-critical-text">直す {count}</span>
                  ) : done ? (
                    <span className="inline-flex items-center gap-1 text-xs text-good-text">
                      <CheckCircle2 size={14} aria-hidden />
                      答えた
                    </span>
                  ) : (
                    section.required > 0 && (
                      <span className="tabular-nums text-xs text-ink-3">
                        {section.answered}/{section.required}
                      </span>
                    )
                  )}
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
    </>
  )
}

/**
 * 問題の設定の確認とデータからの確認を 1 つの並びにする. 同じ確認 (データの場所の形の
 * エラーなど, ML-Quest が両方に返すもの) は 1 つにする
 */
function joinFindings(own: Finding[], extra: Finding[]): Finding[] {
  const seen = new Set(own.map((f) => `${f.level}\u0000${f.id}\u0000${f.message}`))
  return [...own, ...extra.filter((f) => !seen.has(`${f.level}\u0000${f.id}\u0000${f.message}`))]
}

/** 全体の確認 (直す, 見直す, 知らせ). 押すとその問いへ移る */
function FindingsCard({
  problem,
  extra,
  onJump,
}: {
  problem: Problem
  extra: Finding[]
  onJump: (questionId: string) => void
}) {
  // データからの確認も同じ並び (重大度の順) に
  const order = { error: 0, warning: 1, info: 2 }
  const findings = joinFindings(problem.findings, extra).sort(
    (a, b) => order[a.level] - order[b.level],
  )
  const titles = Object.fromEntries(problem.progress.sections.map((s) => [s.number, s.title]))
  return (
    // 件数で見出しが変わるので, 区域の名前は変わらない「確認」にする
    <Card title={`確認 (${findings.length})`} name="確認">
      {findings.length === 0 ? (
        <p className="text-sm text-good-text">食い違いや足りない答えはありません.</p>
      ) : (
        <ul aria-label="確認" className="flex flex-col gap-2">
          {findings.map((finding) => {
            const target = findingQuestion(problem, finding.id)
            return (
              <li
                key={`${finding.id}:${finding.message}`}
                className={clsx('rounded-lg border px-3 py-2 text-sm', LEVEL_STYLE[finding.level])}
              >
                <span className="mr-1 text-xs font-medium text-ink-2">
                  {LEVEL_NAMES[finding.level]}
                </span>
                {target && <span className="mr-1 text-xs text-ink-2">「{target.title}」</span>}
                {finding.message}
                {target && (
                  <button
                    type="button"
                    onClick={() => onJump(target.id)}
                    className="ml-1 text-xs text-accent-text underline"
                  >
                    {target.section}. {titles[target.section]} の問いへ
                  </button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </Card>
  )
}

/** 1 つの問題の設定を, 節ごとの問いで埋める画面 */
export function ProblemPage() {
  const api = useApi()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['problem', id], queryFn: () => api.problem(id) })
  const { project, onProjectChange, onProjectsChange, onProgressChange } = useStage()
  // ML-Studio での選択は知らせるかを決めるときだけ読む (ML-Studio が選びを替えたときに, 前の問題の設定を
  // 知らせ直さないため)
  const shell = useRef({ project, onProjectChange })
  useLayoutEffect(() => {
    shell.current = { project, onProjectChange }
  }, [project, onProjectChange])
  const opened = query.isSuccess
  // 開けたら ML-Studio の画面に知らせる (ML-Studio での選択と同じなら知らせない. 知らせが行き来し続けないため)
  useEffect(() => {
    if (opened && shell.current.project !== id) shell.current.onProjectChange(id)
  }, [opened, id])
  // 今の問題の設定の形のバージョン (ファイルが古いバージョンなら知らせるため. ML-Quest のバージョン)
  const info = useQuery({ queryKey: ['info'], queryFn: api.info })
  const short = useShortPath()
  const formatVersion = info.data?.format_version
  // 今開いている節は検索の引数 section だけで持つ (ML-Studio の「次にすること」の行き先. 無いか範囲の外は 1)
  const [params, setParams] = useSearchParams()
  const section = askedSection(params.get('section')) ?? 1
  // 見本のデータを入れられなかった理由は 1 度だけコピーし, 移動の state は消す (読み直しで出し直さない)
  const location = useLocation()
  const [sampleError, setSampleError] = useState(() => sampleDataError(location.state))
  useEffect(() => {
    if (sampleDataError(location.state) === null) return
    void navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state: null },
    )
  }, [location, navigate])
  const [exporting, setExporting] = useState(false)
  // ML-Studio の下で, 書き出して次の段階へ移る主なボタン (単独では null)
  const { action: go, write: goWrite } = useExportAndGo(query.data, () => setExporting(true))
  const [renaming, setRenaming] = useState<string | null>(null)
  const [saved, setSaved] = useState('')
  // 他のアプリ (データの分析の段階の反映など) の書き換えで読み直したか (知らせのため. 値の
  // 変わった問いの入力は, QuestionField が保存した値ごとに作り直す)
  const [reloaded, setReloaded] = useState(false)
  // 保存した結果を画面に入れ, 一覧も読み直す (自分の保存の目印も覚える)
  const store = (view: Problem) => {
    client.setQueryData(['problem', id], view)
    client.setQueryData(['problem-version', id], { version: view.version })
    setReloaded(false)
    client.invalidateQueries({ queryKey: ['problems'] })
    // 答えで後ろの段階が要らないかも替わるので, ML-Studio に進みを読み直してもらう
    onProgressChange()
    // 答えが変わったら, データからの候補も読み直す
    client.invalidateQueries({ queryKey: ['insight', id] })
  }
  // 問題の設定を書き換える操作 (読み直しはこれらの途中は待つ)
  const editing = ['problem-edit', id]
  const answer = useMutation({
    mutationKey: editing,
    mutationFn: ({ question, value }: { question: string; value: unknown }) =>
      api.answer(id, question, value),
    onSuccess: (view, { question }) => {
      store(view)
      setSaved(view.questions.find((q) => q.id === question)?.title ?? '')
    },
  })
  const detach = useMutation({
    mutationKey: editing,
    mutationFn: () => api.detachData(id),
    onSuccess: (view) => {
      store(view)
      client.removeQueries({ queryKey: ['insight', id] })
      setSaved('手元のデータはどこにありますか')
    },
  })
  const attach = useMutation({
    mutationKey: editing,
    mutationFn: (path: string) => api.attachData(id, path),
    onSuccess: (view) => {
      store(view)
      setSaved('手元のデータはどこにありますか')
    },
  })
  const columns = useMutation({
    mutationKey: editing,
    mutationFn: (path?: string) => api.readColumns(id, path),
    onSuccess: (view) => {
      store(view)
      setSaved('使えるデータの列はどれですか')
    },
  })
  const rename = useMutation({
    mutationKey: editing,
    mutationFn: (name: string) => api.rename(id, name),
    onSuccess: (view) => {
      store(view)
      onProjectsChange()
      setRenaming(null)
    },
  })
  const remove = useMutation({
    mutationFn: () => api.remove(id),
    onSuccess: () => {
      client.invalidateQueries({ queryKey: ['problems'] })
      onProjectsChange()
      onProgressChange()
      // ML-Studio で選んでいた問題の設定を消したら, 選びを外す
      if (shell.current.project === id) shell.current.onProjectChange(null)
      void navigate('/')
    },
  })

  // ファイルの中身のハッシュ値を, 画面に戻ったときと 10 秒ごとに確かめ, 他で変わったら読み直す
  // (保存の途中は待つ. 答えは 1 つずつ今のファイルに重ねて保存するので, 他の変更は消えない)
  const remote = useQuery({
    queryKey: ['problem-version', id],
    queryFn: () => api.problemVersion(id),
    enabled: query.isSuccess,
    refetchOnWindowFocus: true,
    refetchInterval: 10_000,
  })
  const busy = useIsMutating({ mutationKey: editing }) > 0
  const localVersion = query.data?.version
  const remoteVersion = remote.data?.version
  const { refetch } = query
  useEffect(() => {
    if (!localVersion || !remoteVersion || localVersion === remoteVersion || busy) return
    // 読み直す間にさらに変わっても, 読み直した目印で覚え直す
    void refetch().then((result) => {
      const fresh = result.data?.version
      if (!fresh || fresh === localVersion) return
      client.setQueryData(['problem-version', id], { version: fresh })
      setReloaded(true)
      client.invalidateQueries({ queryKey: ['insight', id] })
    })
  }, [localVersion, remoteVersion, busy, refetch, client, id])

  // 入れたデータからの候補 (保存のたびに store で読み直す. 分析はサーバーが覚えている).
  // 場所が文字列でない (手で書いたファイルの取り込みなど) ときも, 読めないことの確認を出す
  // ために取りに行く
  const source = query.data?.questions.find((q) => q.id === 'data.source')?.value
  const insight = useQuery({
    queryKey: ['insight', id],
    queryFn: () => api.insight(id),
    enabled: source !== undefined && source !== null && source !== '',
  })
  // 確認から移る先の問い (節を出し直した後に入力へ移す)
  const jumping = useRef<Jump | null>(null)
  useEffect(() => {
    focusJumpTo(jumping, section)
  }, [section])
  // 節が替わったら (選んだか, 引数で移ったか), 保存の文とエラーを片付ける
  const [shownSection, setShownSection] = useState(section)
  if (shownSection !== section) {
    setShownSection(section)
    setSaved('')
    setReloaded(false)
  }
  const { reset: resetAnswer } = answer
  const { reset: resetColumns } = columns
  const { reset: resetAttach } = attach
  const { reset: resetDetach } = detach
  useEffect(() => {
    resetAnswer()
    resetColumns()
    resetAttach()
    resetDetach()
  }, [section, resetAnswer, resetColumns, resetAttach, resetDetach])
  // データが入れば, 見本のデータを入れられなかった理由は消す
  const attached = typeof source === 'string' && source !== ''
  if (sampleError !== null && attached) setSampleError(null)
  // 読み込み中も見出しを置く (名前が分かるまでは識別子)
  if (query.isPending)
    return (
      <>
        <PageHeader breadcrumb={<Link to="/">問題の設定</Link>} title={id} />
        <Spinner />
      </>
    )
  // 開けないときも段階の頭へ戻る道と画面の見出しを置く (R12 の見出し)
  if (query.error)
    return (
      <>
        <PageHeader breadcrumb={<Link to="/">問題の設定</Link>} title="問題を開けません" />
        <ErrorBox error={query.error} live={false} />
      </>
    )
  const problem = query.data
  const columnValue = problem.questions.find((q) => q.id === 'information.columns')?.value
  const columnNames = Array.isArray(columnValue)
    ? columnValue.filter((v): v is string => typeof v === 'string')
    : []
  const title = problem.progress.sections.find((s) => s.number === section)?.title ?? ''
  // 手元のデータの項目の形のエラー (手で書いたファイル) があれば, 機械学習を使うと決める前でも
  // 手元のデータの欄を出す (外すか入れ直す道を残すため)
  const dataBroken = problem.findings.some(
    (f) => f.level === 'error' && findingQuestion(problem, f.id)?.id === 'data.source',
  )
  const visible = problem.questions.filter(
    (q) => q.applies || (q.id === 'data.source' && dataBroken),
  )
  const here = visible.filter((q) => q.section === section)
  // 保存中とエラーは, その問いだけに出す
  const savingId = answer.isPending ? answer.variables?.question : undefined
  const failedId = answer.isError ? answer.variables?.question : undefined
  // 節は引数を置き換えて移す (履歴は増やさない. ML-Studio の検索の引数は残す). 片付けは下の effect
  const select = (number: number) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.set('section', String(number))
        return next
      },
      { replace: true },
    )
  }
  const jump = (questionId: string) => {
    const target = problem.questions.find((q) => q.id === questionId)
    if (!target) return
    // 節を出し直した後に (引数の移動は描き直しが後になるので, 描いた後の effect で), その問いを
    // 見える所に出して入力へ
    jumping.current = { id: questionId, section: target.section }
    if (target.section === section) focusJumpTo(jumping, section)
    else select(target.section)
  }
  const closeRename = () => {
    setRenaming(null)
    rename.reset()
  }
  return (
    <>
      <PageHeader
        breadcrumb={<Link to="/">問題の設定</Link>}
        title={problem.name}
        subtitle={`更新 ${formatTime(problem.updated_at)}. 答えた問い ${problem.progress.answered} / ${problem.progress.required}`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Button icon={Pencil} onClick={() => setRenaming(problem.name)}>
              名前を変える
            </Button>
            <a
              href={api.downloadUrl(id)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-2"
            >
              <Download className="size-4" aria-hidden />
              problem.yaml
            </a>
            {go ? (
              <>
                {go.choose && (
                  <Button
                    icon={FolderOutput}
                    onClick={() => {
                      // ダイアログで書き出すので, 押して出たエラーは消す
                      goWrite.reset()
                      setExporting(true)
                    }}
                  >
                    場所を選んで書き出す
                  </Button>
                )}
                <Button
                  variant="primary"
                  icon={go.writes || go.choose ? ArrowRight : FolderOutput}
                  disabled={go.busy}
                  aria-describedby="export-reason"
                  onClick={go.run}
                >
                  {go.label}
                </Button>
              </>
            ) : (
              <Button
                variant="primary"
                icon={FolderOutput}
                // 押せないのは雛形を組めないときだけ (直すところは押した後に確かめる)
                disabled={!problem.exportable}
                aria-describedby={
                  !problem.exportable || problem.open_errors.length > 0
                    ? 'export-reason'
                    : undefined
                }
                onClick={() => setExporting(true)}
              >
                学習のプロジェクトを書き出す
              </Button>
            )}
            <Button
              variant="danger"
              icon={Trash2}
              aria-label="消す"
              disabled={remove.isPending}
              onClick={() => window.confirm(`「${problem.name}」を消しますか`) && remove.mutate()}
            />
          </div>
        }
      />
      {!problem.exportable && !problem.finished && (
        <p id="export-reason" className="-mt-4 mb-4 text-xs text-ink-3">
          {problem.export_error
            ? `学習のプロジェクトはまだ書き出せません. ${withPeriod(problem.export_error)}`
            : '機械学習を使うと決め, 雛形を組むのに必要な答えがそろうと, 学習のプロジェクトを書き出せます.'}
          {problem.ready && ' 後続の段階に渡す値は「後続の段階に渡す値」の欄で見られます.'}
        </p>
      )}
      {problem.exportable && problem.open_errors.length > 0 && (
        <p id="export-reason" className="-mt-4 mb-4 text-xs text-ink-3">
          直すところが {problem.open_errors.length} 件残っています. 書き出すときに一覧を確認し,
          それでも書き出すかを選べます.
        </p>
      )}
      {go && problem.open_errors.length === 0 && (
        <p
          id="export-reason"
          className="-mt-4 mb-4 text-xs text-ink-3"
          title={go.writes ? go.path : undefined}
        >
          {go.writes
            ? `押すと学習のプロジェクト (学習のスクリプトと設定の雛形) を ${short(go.path)} に書き出し, ${STAGE_NAMES[go.stage]}の段階へ移ります. 書き出す場所を変えるときは「場所を選んで書き出す」を使います.`
            : go.choose
              ? '学習のプロジェクトは書き出し済みです. 後続の段階は問題の記録から場所を読みます.'
              : '学習のプロジェクトを書き出した後に答えが変わりました. 書き出し直すと, 後続の段階が新しい答えを使えます.'}
        </p>
      )}
      {goWrite.error && (
        <div className="mb-4">
          <ErrorBox error={goWrite.error}>
            <p className="mt-1 text-xs text-ink-2">
              「場所を選んで書き出す」で, 場所や上書きを選んで書き出せます.
            </p>
          </ErrorBox>
        </div>
      )}
      {formatVersion !== undefined &&
        problem.file_version !== null &&
        problem.file_version < formatVersion && (
          <p
            role="note"
            className="mb-4 rounded-lg border border-line bg-surface-2 px-4 py-2 text-xs"
          >
            バージョン {problem.file_version} の問題のファイルです. 今のバージョン ({formatVersion})
            に移して開いています. 次にこの問題を変えると (答え, 名前, データ), バージョン{' '}
            {formatVersion} で書きます.
          </p>
        )}
      {renaming !== null && (
        <form
          className="mb-4 flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (renaming.trim()) rename.mutate(renaming.trim())
          }}
          onKeyDown={(event) => event.key === 'Escape' && closeRename()}
        >
          <label htmlFor="rename" className="text-sm">
            新しい名前
          </label>
          <input
            id="rename"
            value={renaming}
            maxLength={80}
            autoFocus
            onChange={(event) => setRenaming(event.target.value)}
            className="h-8 w-80 max-w-full rounded-lg border border-line bg-surface px-2 text-sm"
          />
          <Button type="submit" variant="primary" disabled={!renaming.trim() || rename.isPending}>
            変える
          </Button>
          <Button variant="ghost" onClick={closeRename}>
            やめる
          </Button>
          {rename.error && <ErrorBox error={rename.error} />}
        </form>
      )}
      {problem.finished && (
        <div className="mb-4 rounded-lg border border-line bg-surface-2 px-4 py-3 text-sm">
          機械学習を使わないと決めて終えました. 後続の段階に渡すものはありません (5
          の「機械学習を使いますか」を変えると続けられます).
        </div>
      )}
      {/* 見本のデータを入れられなかった理由 (後でデータを入れれば消す) */}
      {sampleError !== null && (
        <div className="mb-4">
          <ErrorBox
            error={`見本のデータを入れられませんでした: ${withPeriod(sampleError)} 5 の「手元のデータはどこにありますか」で入れられます.`}
          />
        </div>
      )}
      <RequiresCard requires={problem.requires} />
      <div className="grid items-start gap-6 xl:grid-cols-[14rem_minmax(0,1fr)_24rem]">
        <SectionList problem={problem} current={section} onSelect={select} />
        <Card
          title={`${section}. ${title}`}
          // 見出しは節で変わるので, 区域の名前は変わらない「節の問い」にする
          name="節の問い"
          actions={
            <div className="flex gap-2">
              <Button disabled={section <= 1} onClick={() => select(section - 1)}>
                前の節
              </Button>
              <Button disabled={section >= SECTION_COUNT} onClick={() => select(section + 1)}>
                次の節
              </Button>
            </div>
          }
        >
          {columns.error && <ErrorBox error={columns.error} />}
          {attach.error && <ErrorBox error={attach.error} />}
          {detach.error && <ErrorBox error={detach.error} />}
          {insight.isFetching && (
            <p role="status" className="mb-2 text-xs text-ink-3">
              入れたデータから答えの候補を出しています…
            </p>
          )}
          {here.length === 0 && (
            <p className="text-sm text-ink-3">
              {problem.uses_ml === false
                ? '機械学習を使わないので, この節の問いはありません.'
                : problem.uses_ml === null
                  ? '5 の「機械学習を使いますか」に答えると, この節の問いが出ます.'
                  : 'この節の問いは前の節の答え (タスクなど) で必要なくなりました.'}
            </p>
          )}
          {/* 書きかけが節を移っても消えないように, 全ての節の問いを置いて今の節だけを見せる */}
          {visible.map((question) => (
            <div key={question.id} hidden={question.section !== section}>
              <QuestionField
                question={question}
                columns={columnNames}
                findings={joinFindings(problem.findings, insight.data?.findings ?? []).filter(
                  // 手元のデータの項目そのものと元の場所のエラーも, 手元のデータの欄に出す
                  (f) => findingQuestion(problem, f.id)?.id === question.id,
                )}
                saving={
                  savingId === question.id ||
                  (question.id === 'information.columns' && columns.isPending) ||
                  (question.id === 'data.source' && (attach.isPending || detach.isPending))
                }
                suggestion={
                  insight.isFetching
                    ? undefined
                    : insight.data?.suggestions.find((s) => s.id === question.id)
                }
                overview={question.id === 'data.source' ? insight.data?.overview : undefined}
                onAttach={question.id === 'data.source' ? (path) => attach.mutate(path) : undefined}
                onDetach={question.id === 'data.source' ? () => detach.mutate() : undefined}
                error={failedId === question.id ? (answer.error?.message ?? null) : null}
                onAnswer={(value) => answer.mutate({ question: question.id, value })}
                onReadColumns={
                  question.id === 'information.columns' ? (path) => columns.mutate(path) : undefined
                }
                dataAttached={attached}
              />
              {question.id === 'ml.parts.0.role' && <ExtraMlRows problem={problem} />}
              {question.id === 'action.decision' && (
                <SensitivityPanel
                  problemId={id}
                  question={question}
                  fields={info.data?.sensitivity_fields}
                />
              )}
            </div>
          ))}
          <p role="status" aria-live="polite" className="mt-2 text-xs text-ink-3">
            {saved && !answer.isPending && !columns.isPending ? `「${saved}」を保存しました` : ''}
          </p>
          <p role="status" aria-live="polite" className="mt-1 text-xs text-warning-text">
            {reloaded
              ? '問題のファイルが他の段階 (データの分析の段階からの反映など) で書き換えられたので, 読み込み直しました'
              : ''}
          </p>
        </Card>
        <div className="flex flex-col gap-6">
          <Card title="課題から行動までの筋道">
            {problem.summary.length === 0 ? (
              <p className="text-sm text-ink-3">答えると, ここに筋道がまとまります.</p>
            ) : (
              <ul aria-label="筋道" className="flex list-disc flex-col gap-1 pl-5 text-sm">
                {problem.summary.map((sentence) => (
                  <li key={sentence} className="whitespace-pre-line">
                    {sentence}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <FindingsCard problem={problem} extra={insight.data?.findings ?? []} onJump={jump} />
          <HandoffCard problem={problem} splits={info.data?.splits} onJump={jump} />
        </div>
      </div>
      {exporting && <ProjectDialog problem={problem} onClose={() => setExporting(false)} />}
    </>
  )
}
