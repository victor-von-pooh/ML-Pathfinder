import {
  type QueryClient,
  useIsMutating,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import clsx from 'clsx'
import { ArrowRight, Download, FolderOutput, Pencil } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'

import { ApiError, useApi } from '../../api/client'
import type {
  Finding,
  Insight,
  PartTypePair,
  Problem,
  ProblemPart,
  Question,
  RereadPart,
  Shape,
} from '../../api/types'
import {
  Badge,
  Button,
  Card,
  DoneMark,
  ErrorBox,
  Fold,
  MoreMenu,
  PageHeader,
  Spinner,
  StatTile,
  type BadgeTone,
} from '../../components/common'
import { PlaceDetails } from '../../components/PlaceDetails'
import { forgetDeclined, useDeclined } from '../../lib/declined'
import {
  draftKey,
  dropDraft,
  forgetDrafts,
  loadDraft,
  sameDraft,
  typedKey,
} from '../../lib/textDraft'
import { answerSummary } from '../../lib/summary'
import { leverChoices, toLevers } from '../../lib/draft'
import {
  findingQuestion,
  laterUse,
  nextInPart,
  nextInSection,
  pendingSummary,
  sourceFirst,
  splitTodo,
  isUnchecked,
} from '../../lib/findings'
import { CSV_PATTERN, isShaped } from '../../lib/shape'
import { fileName, formatTime, nextSectionText, typeCause, withPeriod } from '../../lib/format'
import { isChained, localOf, partKey, partLabel, partProblem } from '../../lib/parts'
import { useShortPath } from '../../lib/useShortPath'
import { LEVEL_NAMES } from '../../lib/labels'
import { STAGE_NAMES, useStage } from '../../lib/stage'
import {
  noCodeCause,
  OWN_ROLE,
  readyNotes,
  restartOf,
  splittable,
  supportShown,
} from '../../lib/support'
import { BaseNote } from './BaseNote'
import { CarriedNote } from './CarriedNote'
import { CopySummary } from './CopySummary'
import { EXPORT_AND_GO, useExportAndGo } from './exportAndGo'
import { FinishNote } from './FinishNote'
import { HandoffCard } from './HandoffCard'
import { PartsPanel } from './PartsPanel'
import { FailedNote } from './FailedNote'
import { PartTypeCard } from './PartTypeCard'
import { ProjectDialog } from './ProjectDialog'
import { QuestionField, type SaveResult } from './QuestionField'
import { RequiresCard } from './RequiresCard'
import { RereadNote } from './RereadNote'
import { SensitivityPanel } from './SensitivityPanel'
import { GraphDialog } from './GraphDialog'
import { ShapeDialog } from './ShapeDialog'
import { SupportNote, TemplateNotes } from './SupportNote'

/** テンプレートを決める部品の問い (成果物は必須なので, いつも ① に出る) */
const SHAPE_ID = /^ml\.parts\.\d+\.(receives|materials|shapes|clues)$/

/** 任意の問いのうち, 答えから合うテンプレートを選ぶもの (受け取るものは, テンプレートを選ぶのには使わない) */
const PICK_ID = /^ml\.parts\.\d+\.(materials|shapes|clues)$/

/** 節の数 (ML-Quest の SECTIONS) */
const SECTION_COUNT = 10

/** ③ 詳しく見る欄の筋道で, 開く前に出す頭の文の数 (筋道は左の列の答えと同じ内容なので, 長く出さない) */
const PATH_HEAD = 4

/**
 * 段に分けた問題の確認の文の頭に付ける段の名前 (ML-Quest の part_name と同じ. 名前が空なら
 * 「<段の順> 段目」)
 */
const partNameOf = (part: ProblemPart) => part.name?.trim() || `${part.index + 1} 段目`

/** 検索の引数 section の節 (無いか範囲の外なら null) */
function askedSection(text: string | null): number | null {
  const number = Number(text)
  return text && Number.isInteger(number) && number >= 1 && number <= SECTION_COUNT ? number : null
}

/**
 * 課題の分解 (3 の節) で機械学習で手伝う行が 2 つ以上あるときの, 成果物の問いの下の案内.
 * 1 つの段に書けるものは 1 つなので, 部品に答え始める前に, 段に分けるか別の問題で書くよう案内する
 */
function ExtraMlRows({ problem, onGo }: { problem: Problem; onGo: () => void }) {
  const rows = extraMlRows(problem)
  if (rows.length < 2) return null
  return (
    <div
      role="note"
      className="mt-2 rounded-lg border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2"
    >
      <p className="mb-1">
        {`3 の節で「機械学習で手伝う」に印を付けた行が ${rows.length} つあります。`}
      </p>
      <ul className="mb-1 list-disc pl-5">
        {rows.map((row, index) => (
          <li key={index} className="break-words">
            {row.lever || row.cause}
          </li>
        ))}
      </ul>
      <ul aria-label="書き方" className="list-disc pl-5">
        <li>前の行の出力を次の行で使うなら、「段を足す」で段に分ける。</li>
        <li>つながらない行は、新しい問題を作って書く。</li>
      </ul>
      <GoPartsButton onGo={onGo} />
    </div>
  )
}

/**
 * 課題の分解 (3 の節) で「機械学習で手伝う」に印を付けた行. 分解を聞かない課題では空
 * (種類を後から変えると前の答えが残るので, 答えがあっても使わない)
 */
function extraMlRows(problem: Problem) {
  const decomposition = problem.questions.find((q) => q.id === 'decomposition' && q.applies)
  return toLevers(decomposition?.value).filter((row) => row.ml)
}

/**
 * 「段」の欄へ移るボタン. 足す段の名前の欄へスクロールし, フォーカスを移す. 段が 1 つの問題では段の欄は
 * ② 調整する欄にあるので, onGo が ② を開いてから移る
 */
function GoPartsButton({ onGo }: { onGo: () => void }) {
  return (
    <Button className="mt-1 h-7 px-2 text-xs" onClick={onGo}>
      段を足す欄へ
    </Button>
  )
}

/**
 * 役割の問いの下の, 段を足す入口の案内. 段を足す欄は ② 調整する欄 (段に分けた問題では 5 の節の頭)
 * にあり, 問いに答えている間は見えないため
 */
function RoleParts({ onGo }: { onGo: () => void }) {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
      <p>先に作るものと、それを使って作るものがあるなら、段を足して分けます。</p>
      <GoPartsButton onGo={onGo} />
    </div>
  )
}

/**
 * 役割の問いの下の, 上の答えから自動で入ったことの説明. 答えた覚えの無い答えが入っている理由と, 変えられる
 * ことが分かるようにする. 学習のコードを書き出せるかの案内がすぐ上に出ているとき (explained) は, 合うテンプレートが
 * あるか無いかを案内に任せる. 「合うテンプレートは無い」が自動で入るのは, 近いテンプレートも無い, 学ばない課題だけなので, ふだんは
 * 案内が出ている. 案内が無いときは理由が分からないので, 入ったことだけを伝える
 */
function DerivedRole({ question, explained }: { question: Question; explained: boolean }) {
  if (!question.derived) return null
  return (
    <p className="mt-2 text-xs text-ink-2">
      {question.value === OWN_ROLE
        ? explained
          ? '上の理由で、「合うテンプレートは無い」が自動で入りました。'
          : '「合うテンプレートは無い」が自動で入りました。学習のコードは書き出さず、書いた課題の形を残します。'
        : `${explained ? '' : '上の答えの全てを使うテンプレートがあったので、'}この答えは自動で入りました。違うときは、選び直せます。`}
    </p>
  )
}

/**
 * 流れで問う任意の問いの, 「答えない」のボタンの上の文. 課題の形を書いている間 (テンプレートが決まる前と, 合うテンプレート
 * の無い課題) は, 後の結果でなく, 書き残す形に使うことを言う. テンプレートが決まる前に, テンプレートを選ぶのに使う問いでは,
 * そのことも言う (picking)
 */
function askText(shaping: boolean, picking: boolean): string {
  return shaping
    ? `任意の問いです。答えは、課題の形として残${picking ? 'り、合うテンプレートを選ぶときにも使います' : 'ります'}。決まっていないときは「答えない」を押すと、次の問いへ進みます。`
    : '任意の問いですが、答えによって後の結果が変わります。答えが決まっていないときは「答えない」を押すと、次の問いへ進みます。'
}

/**
 * 目的変数の問いの下の, 他の列もまとめて予測する問いの案内. 目的変数の問いは列を 1 つだけ選ぶので,
 * 他の列を足せる問い (target.extra) がこの後にあると分かるようにする. その問いは回帰と時系列の予測で
 * だけ出るので, 出ないときは文だけにする
 */
function TargetExtra({
  extra,
  onJump,
}: {
  extra: Question | undefined
  onJump: (questionId: string) => void
}) {
  if (extra?.applies)
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
        <p className="flex-1">
          {`目的変数は 1 つ選びます。他の列もまとめて予測するときは、この後の「${extra.title}」で足せます。`}
        </p>
        <Button className="h-7 px-2 text-xs" onClick={() => onJump(extra.id)}>
          その問いへ
        </Button>
      </div>
    )
  return (
    <p className="mt-2 text-xs text-ink-2">
      目的変数は 1
      つ選びます。他の列もまとめて予測できるのは、問題の種類が回帰か時系列の予測のときです。
    </p>
  )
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
  // 案内は狭い画面の高さに収まらないことがあるので, 頭から見せる
  field.scrollIntoView({ block: target.id.startsWith(SUPPORT) ? 'start' : 'center' })
  ;(document.getElementById(`q-${target.id}`) ?? field).focus()
}

/** 学習のコードを書き出せるかの案内へ移るときの目印の識別子の頭 */
const SUPPORT = 'support-'

/** 段の, 学習のコードを書き出せるかの案内へ移るときの目印の識別子 */
const supportId = (index: number) => `${SUPPORT}${index}`

/** 段の, 学習のコードを書き出せるかの答え (段に分けていなければ, 問題の答え) */
const supportAt = (problem: Problem | undefined, index: number) =>
  problem && problem.parts.length > 0 ? problem.parts[index]?.support : problem?.support

/** 段の名前の並び (前後で名前が変わったかを比べるために, 文字にする) */
const partNames = (problem: Problem | undefined) =>
  JSON.stringify((problem?.parts ?? []).map((part) => part.name))

/** 確認の重大度のラベルの色 */
const LEVEL_TONE: Record<Finding['level'], BadgeTone> = {
  error: 'fail',
  warning: 'warn',
  info: 'todo',
}

/** 問いが手元のデータの場所の問いか (段に分けた問題では段の場所) */
const isSource = (id: string) => localOf(id).local === 'data.source'

/** 問いが使えるデータの列の問いか (段に分けた問題では段の場所) */
const isColumns = (id: string) => localOf(id).local === 'information.columns'

/**
 * 検索の引数 handoff の段の番号 (無いか範囲の外なら null).
 * part は ML-Studio が段の名前に使うので読まない
 */
function askedHandoff(text: string | null, count: number): number | null {
  const number = Number(text)
  return text && Number.isInteger(number) && number >= 0 && number < count ? number : null
}

/** 節ごとの確認の数 (findings の確認を, 確認の問いの節で数える) */
function countBySection(problem: Problem, findings: Finding[]): Record<number, number> {
  const counts: Record<number, number> = {}
  for (const finding of findings) {
    const section = findingQuestion(problem, finding.id)?.section
    if (section !== undefined) counts[section] = (counts[section] ?? 0) + 1
  }
  return counts
}

/**
 * 1 の節から順に答え終えた最後の節 (through. まだ 1 の節も終えていなければ 0) と, 次の節に残る問いの数
 * (left) を返す. 要点の進み具合に使い, 一覧の行と同じ言い方で出す. 数え方はバックエンドの
 * answered_through だけが持ち, 画面は問題の応答の値を使う (一覧と要点の進み具合が食い違わないように).
 * ただし, 列を選ぶ問いに印を付けている途中 (choosingId) は, 1 つ目の印で答えたことになっていても, その
 * 問いの節を終えたことにしない. 節の一覧と「次にすること」がその節を指すのに, 要点だけが先へ進んで
 * 食い違うことが無いようにするため. その節より前の節は応答で終えているので, 残る問いはその 1 問だけ
 */
function answeredThrough(
  problem: Problem,
  choosingId: string | null,
): { through: number; left: number } {
  const choosing = problem.questions.find((q) => q.id === choosingId && q.applies)
  if (choosing !== undefined && choosing.section <= problem.through)
    return { through: choosing.section - 1, left: Math.max(problem.left, 1) }
  return { through: problem.through, left: problem.left }
}

/** 問いの節の一覧 (広い画面は縦の一覧, 狭い画面は選ぶ欄) */
function SectionList({
  problem,
  findings,
  pending,
  declined,
  current,
  onSelect,
}: {
  problem: Problem
  /** データからの確認も含めた確認 */
  findings: Finding[]
  /** 流れで問う任意の問いのうち, 「答えない」を選んだ問い */
  declined: Set<string>
  /**
   * 次に答える問いの候補 (まだ答えていない必須の問いと, 流れで問う任意の問いのうち答えていない問い
   * など. 画面の pendingOf). 残っている間は節を「答えた」にしない
   */
  pending: Set<string>
  current: number
  onSelect: (section: number) => void
}) {
  // 直すところ (答えた内容のエラー) と, まだ答えていない問いを分けて数える
  const { todo, rest } = splitTodo(problem.questions, findings)
  const errors = countBySection(
    problem,
    rest.filter((f) => f.level === 'error'),
  )
  const left = countBySection(problem, todo)
  // 次に答える問いの候補のうち, 必須の問いと印を付けている途中の列を選ぶ問いの, 節ごとの数.
  // 流れで問う任意の問いは数えない (画面の数は全て書き出しに要る問いだけを数える. 残る節は「任意」の印で出す)
  const asked: Record<number, number> = {}
  for (const q of problem.questions) {
    if (q.applies && pending.has(q.id) && (q.required || q.answered))
      asked[q.section] = (asked[q.section] ?? 0) + 1
  }
  // 残りの問いの数 (ML-Quest の確認が形のエラーで早く止まり, 催促が出ないときも数えるよう,
  // 進み具合の数とも比べる)
  const remainingOf = (s: { number: number; answered: number; required: number }) =>
    Math.max(s.required - s.answered, left[s.number] ?? 0, asked[s.number] ?? 0)
  const isEmpty = (number: number) =>
    !problem.questions.some((q) => q.section === number && q.applies)
  // 今出る問いを全て答えたか「答えない」にした節 (必須の問いが無く任意の問いだけの節で, 回答済みの印を
  // 出すため. 残っている間は「任意」にする)
  const settled = (number: number) =>
    problem.questions
      .filter((q) => q.section === number && q.applies)
      .every((q) => q.answered || declined.has(q.id))
  // まだ答えていない流れで問う任意の問いが残る節 (数には入れず, 回答済みにもせずに「任意」と出す.
  // 節が済んだと思って先へ進まないように)
  const askLeft = (number: number) =>
    problem.questions.some(
      (q) => q.section === number && q.applies && !q.required && !q.answered && pending.has(q.id),
    )
  // 問いを全て答えた節か. 確認の一覧を作れないときは, 済んだとは言えないので「確認できません」にする
  const filled = (s: { number: number; required: number }) =>
    (s.required > 0 || settled(s.number)) && !askLeft(s.number)
  return (
    <>
      <div className="@min-[36rem]/main:hidden">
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
                ? '（今は問いなし）'
                : errors[s.number]
                  ? `（直す ${errors[s.number]}）`
                  : remainingOf(s)
                    ? `（残り ${remainingOf(s)}）`
                    : !filled(s)
                      ? '（任意）'
                      : isUnchecked(problem)
                        ? '（確認できません）'
                        : '（回答済み）'}
            </option>
          ))}
        </select>
      </div>
      <nav
        aria-label="問いの節"
        className="hidden @min-[36rem]/main:sticky @min-[36rem]/main:top-0 @min-[36rem]/main:block @min-[36rem]/main:max-h-[calc(100vh-8rem)] @min-[36rem]/main:overflow-auto"
      >
        <ol className="flex flex-col gap-1">
          {problem.progress.sections.map((section) => {
            const empty = isEmpty(section.number)
            const count = errors[section.number] ?? 0
            const remaining = remainingOf(section)
            const answered = filled(section) && count === 0 && remaining === 0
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
                    <Badge tone="fail">直す {count}</Badge>
                  ) : remaining > 0 ? (
                    // まだ答えていない問いは, エラーの色でなく落ち着いた文字で数だけ出す
                    <span className="tabular-nums text-xs text-ink-3">残り {remaining}</span>
                  ) : answered && isUnchecked(problem) ? (
                    <span className="text-xs text-ink-3">確認できません</span>
                  ) : answered ? (
                    <DoneMark label="回答済み" />
                  ) : (
                    // 必須の問いが無く任意の問いだけの節 (印が無いと問いの無い節に見えるため)
                    <span className="text-xs text-ink-3">任意</span>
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

/**
 * 全体の確認. 押すとその問いへ移る. ① の「確認」はエラー (直す) と注意 (見直す) を並べ, まだ答えていない
 * 問いは確認に並べず, 残りの数と次に答える問いを 1 つだけ出す (答える前から確認が長く並ばないように).
 * 見直すところは書き出しを止めないことと, 後の段階で使う問いならその使い道を添える (要点の「見直す
 * <数> 件」と同じものを, 書き出す前に何をすればよいか分かる形で出すため). ③ の「注意と参考」は注意と
 * 参考を全て並べる (段階を済みにさせないのはエラーだけのため)
 */
function FindingsCard({
  problem,
  all,
  pending,
  left,
  nextIn,
  onJump,
  notes = false,
  onOpenNotes,
}: {
  problem: Problem
  /** 書き出しに要る問いの残りの数 (要点の進み具合と同じ数) */
  left: number
  /** データからの確認も含めた確認 */
  all: Finding[]
  /** ③ の「注意と参考」として描くか (偽なら ① の「確認」) */
  notes?: boolean
  /** ① から ③ の「注意と参考」を開いて移る */
  onOpenNotes?: () => void
  /**
   * 次に答える問いの候補 (節の一覧と同じ組. 流れで問う任意の問いのうち, 答えておらず「答えない」も
   * 選んでいない問いを含む). 次の問いは pendingSummary で求め, 必須の問いが残る間は要点の進み具合と
   * 同じ節を指す. 数は left を使う
   */
  pending: Set<string>
  /** 節の次に答える問い (節の画面と同じ求め方. 「次は」の問いを節の一覧と揃えるため) */
  nextIn: (section: number) => Question | undefined
  onJump: (questionId: string) => void
}) {
  // データからの確認も同じ並び (重大度の順) に
  const order = { error: 0, warning: 1, info: 2 }
  const { rest } = splitTodo(problem.questions, all)
  const sorted = [...rest].sort((a, b) => order[a.level] - order[b.level])
  // ① はエラー, ③ は注意と参考
  const findings = sorted.filter((f) => (f.level === 'error') !== notes)
  // ① に並べる見直すところ (要点の「見直す <数> 件」と同じ数)
  const reviews = notes ? [] : sorted.filter((f) => f.level === 'warning')
  // ① で, ③ にだけ置く参考の数
  const infoCount = notes ? 0 : rest.filter((f) => f.level === 'info').length
  // 後の段階で使う見直すところの数
  const usedLater = reviews.filter((f) => laterUse(f.id) !== null).length
  const titles = Object.fromEntries(problem.progress.sections.map((s) => [s.number, s.title]))
  const { next } = notes ? { next: undefined } : pendingSummary(problem.questions, pending, nextIn)
  const name = notes ? '注意と参考' : '確認'
  // 答えの組み合わせで書き出せない理由 (文が export_error と同じ error. 確認の文は末尾を「。」で
  // 閉じるので, そろえて比べる). あれば「次は」は答えていない問いでなく, 理由を直すために変える問いを
  // 指す (答えを進めても書き出せないため). 段に分けた問題は, 段の順に, 頭に「「<段の名前>」の段: 」を
  // 付けたその段の export_error と同じ文の項目を探し, 最初に当たった段の理由を指す. 次にすることの
  // バーも同じ段を指す
  const reasons = (
    problem.parts.length > 0
      ? problem.parts.map((part) =>
          part.export_error
            ? `「${partNameOf(part)}」の段: ${withPeriod(part.export_error)}`
            : null,
        )
      : [problem.export_error ? withPeriod(problem.export_error) : null]
  ).filter((reason): reason is string => reason !== null)
  const blocking = notes
    ? undefined
    : reasons
        .map((reason) =>
          findings.find((f) => f.level === 'error' && withPeriod(f.message) === reason),
        )
        .find((f) => f !== undefined)
  const blockingTarget = blocking ? findingQuestion(problem, blocking.id) : undefined
  const item = (finding: Finding) => {
    const target = findingQuestion(problem, finding.id)
    const use = notes ? null : laterUse(finding.id)
    return (
      <li
        key={`${finding.id}:${finding.message}`}
        className="rounded-lg border border-line px-3 py-2 text-sm [overflow-wrap:anywhere]"
      >
        <span className="mr-1.5 align-middle">
          <Badge tone={LEVEL_TONE[finding.level]}>{LEVEL_NAMES[finding.level]}</Badge>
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
        {use && <p className="mt-1 text-xs text-ink-2">{use}</p>}
      </li>
    )
  }
  return (
    // 件数で見出しが変わるので, 区域の名前は変わらない名前にする
    <Card
      title={isUnchecked(problem) ? name : `${name} (${findings.length + reviews.length})`}
      name={name}
    >
      {(next || blockingTarget) && (
        <div className="mb-3 rounded-lg border border-line bg-surface-2 px-3 py-2 text-sm">
          <p>
            {left > 0
              ? `まだ答えていない問いが ${left} 問あります。`
              : blockingTarget
                ? '必須の問いには全て答えました。'
                : isUnchecked(problem) || problem.reread?.length
                  ? '必須の問いには全て答えました。'
                  : `必須の問いには全て答えました。任意の問いに答えなくても、${problem.own ? '問題の設定を終えられます' : '書き出せます'}。`}
          </p>
          {blockingTarget ? (
            <p className="mt-1">
              {`今の答えの組み合わせでは書き出せないので、${blockingTarget.section} の節の「${blockingTarget.title}」を見直してください。`}
              <button
                type="button"
                onClick={() => onJump(blockingTarget.id)}
                className="ml-1 text-xs text-accent-text underline"
              >
                この問いへ移る
              </button>
            </p>
          ) : (
            next && (
              <p className="mt-1">
                {left > 0 || next.required
                  ? `次は ${next.section} の節の「${next.title}」です。`
                  : `次は ${next.section} の節の任意の問い「${next.title}」です。`}
                <button
                  type="button"
                  onClick={() => onJump(next.id)}
                  className="ml-1 text-xs text-accent-text underline"
                >
                  この問いへ移る
                </button>
              </p>
            )
          )}
        </div>
      )}
      {isUnchecked(problem) ? (
        <p className="text-sm text-warning-text">
          直すところを確認できませんでした。画面の上の案内を見て、答えを直してください。
        </p>
      ) : findings.length > 0 ? (
        <ul aria-label={name} className="flex flex-col gap-2">
          {findings.map(item)}
        </ul>
      ) : notes ? (
        <p className="text-sm text-ink-3">見直すところも、参考の項目もありません。</p>
      ) : reviews.length === 0 ? (
        <p className="text-sm text-good-text">
          {next
            ? '今のところ、直すところはありません。'
            : '直すところも、まだ答えていない問いもありません。'}
        </p>
      ) : null}
      {reviews.length > 0 && (
        <section aria-labelledby="reviews-head" className={findings.length > 0 ? 'mt-4' : ''}>
          {/* 書き出しを止めないことと, 答えると後の段階の何が良くなるかを, 一覧の前に出す */}
          <div className="rounded-lg border border-label-warn-border bg-label-warn-bg px-3 py-2 text-sm">
            <h3 id="reviews-head" className="font-bold text-label-warn-text">
              {`見直す ${reviews.length} 件`}
            </h3>
            <p className="mt-1">
              {findings.length > 0 ? '' : '直すところはありません。'}
              {problem.own
                ? '見直すところが残っていても、問題の設定を終えられます。'
                : '見直すところは、答えなくても書き出しを止めません。'}
            </p>
            {usedLater > 0 && (
              <p className="mt-1">
                {`このうち ${usedLater} 件は、推論の段階で結論の文に使います。使い道は項目の下に書いてあります。`}
              </p>
            )}
          </div>
          <ul aria-label="見直すところ" className="mt-2 flex flex-col gap-2">
            {reviews.map(item)}
          </ul>
        </section>
      )}
      {infoCount > 0 && (
        <div className="mt-3 flex flex-col items-start gap-2 text-xs text-ink-2">
          <p id="notes-count">
            {`ほかに、参考の項目が ${infoCount} 件あります。下の「詳しく見る」の「注意と参考」で見られます。`}
          </p>
          {onOpenNotes && (
            <Button aria-describedby="notes-count" onClick={onOpenNotes}>
              注意と参考を開く
            </Button>
          )}
        </div>
      )}
    </Card>
  )
}

/** 送る答え (問題, 問い, 値) */
interface Sent {
  problem: string
  question: string
  value: unknown
  /** 次に答える問いへの答えか (保存できたら, 替わった次の問いを見える所に出す) */
  advance?: boolean
}

/** 読み方を取った他の段の名前 (無ければ null) */
function fromPartName(problem: Problem, index: number | null): string | null {
  const part = index === null ? undefined : problem.parts[index]
  return part ? partLabel(part) : null
}

/** 「グラフの列を選ぶ」で開いているフォルダ */
interface Choosing {
  path: string
  part: number | null
  /** 表のファイルの名前ごとの列の名前 */
  tables: Record<string, string[]>
  current: Record<string, unknown> | null
  /** 読めなかったエラーの文 (読めた後に選び直すときは null) */
  reason: string | null
}

/** 頂点の表と辺の表として読めるかもしれないフォルダか (表が 2 つ以上ある) */
const hasGraphTables = (tables: Record<string, string[]> | undefined) =>
  Object.keys(tables ?? {}).length >= 2

/** 「読み方を決める」で開いている CSV */
interface Shaping {
  /** 入れる場所 */
  path: string
  /** 段の番号 (段が 1 つなら null) */
  part: number | null
  shape: Shape
  /** 入れたデータの今の読み方か, 他の段の読み方 (新しく入れるときは null) */
  current: Record<string, unknown> | null
  /** current を取った他の段の番号 (無ければ null) */
  fromPart: number | null
  /** 入れたデータの読み方を変えるか (「読み方を変える」で開いたか) */
  changing: boolean
  /** 読めなかったエラーの文 (案で開いたときは null) */
  reason: string | null
}

/**
 * データからの候補を, 今の答えで読み直す
 *
 * 初めての読み込みの途中では, `invalidateQueries` だけだと読み直しが始まらず, 前の答えでの候補が今のものとして
 * 残る. 途中のものを止めてから読み直す
 */
function rereadInsight(client: QueryClient, id: string) {
  const queryKey = ['insight', id]
  void client.cancelQueries({ queryKey })
  void client.invalidateQueries({ queryKey })
}

/** 1 つの問題の設定を, 節ごとの問いで埋める画面 */
export function ProblemPage() {
  const api = useApi()
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const client = useQueryClient()
  const query = useQuery({ queryKey: ['problem', id], queryFn: () => api.problem(id) })
  const { project, onProjectChange, onProjectsChange, onProgressChange } = useStage()
  // ML-Studio での選択は通知するかを決めるときだけ読む (ML-Studio が選びを替えたときに, 前の問題の設定を
  // 通知し直さないため)
  const shell = useRef({ project, onProjectChange })
  useLayoutEffect(() => {
    shell.current = { project, onProjectChange }
  }, [project, onProjectChange])
  const opened = query.isSuccess
  // 開けたら ML-Studio の画面に通知する (ML-Studio での選択と同じなら通知しない. 通知が行き来し続けないため)
  useEffect(() => {
    if (opened && shell.current.project !== id) shell.current.onProjectChange(id)
  }, [opened, id])
  // 今の問題の設定の形のバージョン (ファイルが古いバージョンなら通知するため. ML-Quest のバージョン)
  const info = useQuery({ queryKey: ['info'], queryFn: api.info })
  const short = useShortPath()
  const formatVersion = info.data?.format_version
  // 今開いている節は検索の引数 section だけで持つ (ML-Studio の「次にすること」の行き先. 無いか範囲の外は 1)
  const [params, setParams] = useSearchParams()
  const section = askedSection(params.get('section')) ?? 1
  // 書き出すダイアログ (開いていなければ false. 段に分けた問題では書き出す段の番号)
  const [exporting, setExporting] = useState<boolean | number>(false)
  // 検索の引数 export で開く段が無かった問題 (帯の「書き出す」を押して何も開かないと迷うので, 1 行で通知する)
  const [exportMissed, setExportMissed] = useState<string | null>(null)
  // 「読み方を決める」で開いている CSV (path は入れる場所. 読み方を変えるときは入れたデータのコピー)
  const [shaping, setShaping] = useState<Shaping | null>(null)
  const [graphing, setGraphing] = useState<Choosing | null>(null)
  // ML-Studio の下で, 書き出して次の段階へ移る主なボタン (単独では null)
  const { action: go, write: goWrite } = useExportAndGo(query.data, () => setExporting(true))
  // 主なボタンで書き出せたら, export の段が無かった通知を片付ける
  if (goWrite.isSuccess && exportMissed !== null) setExportMissed(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  // 筋道を全て開いた問題 (別の問題を開くと, 頭の文だけに戻す)
  const [pathOpenFor, setPathOpenFor] = useState<string | null>(null)
  const pathOpen = pathOpenFor === id
  // 保存の文 (title は保存した問い, next はそのときの次に答える問い. 描くたびに変わらないよう, 保存の
  // 結果から求めて持つ)
  const [saved, setSaved] = useState<{ title: string; next?: string } | null>(null)
  // 答えたことで答える問いの数が変わったときの一言 (分母が増えても, なぜ, どの節で増えたかが
  // 分かるように). 前に見た数は問題ごとに持ち, 数が変わった描画で文を作る. 理由は, この画面で
  // 保存した結果 (問題のバージョン) と今の問題が同じときだけ, 保存した操作から作る
  const [seenRequired, setSeenRequired] = useState<{
    id: string
    required: number
    sections: Record<number, number>
  } | null>(null)
  const [requiredNote, setRequiredNote] = useState('')
  const [cause, setCause] = useState<{ version: string; text: string } | null>(null)
  const nowProgress = query.data?.progress
  if (
    nowProgress !== undefined &&
    (seenRequired?.id !== id || seenRequired.required !== nowProgress.required)
  ) {
    const sections = Object.fromEntries(
      nowProgress.sections.map((s) => [s.number, s.required]),
    ) as Record<number, number>
    setSeenRequired({ id, required: nowProgress.required, sections })
    const diff = seenRequired?.id === id ? nowProgress.required - seenRequired.required : 0
    const reason =
      cause && cause.version === query.data?.version ? cause.text : '他の段階で答えが変わったので、'
    // 数が変わった向きに変わった節
    const changed = nowProgress.sections
      .filter((s) => (s.required - (seenRequired?.sections[s.number] ?? 0)) * diff > 0)
      .map((s) => s.number)
    const where =
      changed.length > 0
        ? `${diff > 0 ? '増えた' : '減った'}のは ${changed.join('、')} の節です。`
        : ''
    setRequiredNote(
      diff === 0
        ? ''
        : `${reason}答える問いが ${Math.abs(diff)} 問${diff > 0 ? '増えました' : '減りました'}。${where}`,
    )
  }
  // 他のアプリ (データの分析の段階の反映など) の書き換えで読み直したか (通知のため. 値の
  // 変わった問いの入力は, QuestionField が保存した値ごとに作り直す)
  const [reloaded, setReloaded] = useState(false)
  // 全ての問いを出した節 (キーは問題と節. 上から順に答えるため, 次に答える問いより後のまだ答えていない
  // 問いは, 押すまで畳む)
  const [revealed, setRevealed] = useState<Record<string, boolean>>({})
  // 「答えを直す」で, 型が答えを入れた問いを開いた段 (キーは問題と段の番号)
  const [typeOpened, setTypeOpened] = useState<Record<string, boolean>>({})
  // 入力の focus を持つ問い (キーは問題と問い). 答えを消して次に答える問いが前に戻っても, 入力中の
  // 問いは畳まない (畳むと focus が外れ, 書いている途中の欄が消えるため)
  const [typing, setTyping] = useState<string | null>(null)
  // 畳んだ答えた問いのうち, 押して開いた問い (キーは問題と問い. 画面を開いている間は開いたまま)
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  // 消した段の番号. 後ろの段の問いは識別子の番号が詰まって消した段の欄を引き継ぐので, 消した段から後ろの
  // 問いの欄を作り直す (前の段の欄は, 選びかけが消えないように残す)
  const [removedParts, setRemovedParts] = useState<number[]>([])
  // 「答えない」で書きかけを捨てた回数 (問いの識別子ごと. 欄を作り直して, 書きかけの無い形にする)
  const [cleared, setCleared] = useState<Record<string, number>>({})
  // 節を初めて描いたときに, 次に答える問いがあったか (キーは問題と節). 答えながら進む節だけ, 答えた問いを
  // 畳む. 答えの埋まった節を開いたときは, 答えを直して次に答える問いが出ても畳まない (見直すために開いた
  // 節で, 急に問いが畳まれると戸惑うため). 一度畳み始めた節は, 最後の問いに答えても畳んだまま
  const [stepping, setStepping] = useState<Record<string, boolean>>({})
  // 畳むと決めた答えた問い (キーは問題と問い) と, 決めたときの節と次に答える問い. 決め直すのは次に
  // 答える問いが替わったときだけ (focus が外れたときに畳むと, 押した瞬間に下の問いがずれて押し損ねるため)
  const [collapsing, setCollapsing] = useState<Record<string, boolean>>({})
  const [collapsedAt, setCollapsedAt] = useState('')
  // 最後に答えた問い (キーは問題と問い). 答えた直後の問いは, 次の問いに答えるまで畳まない (保存の文と
  // 一緒に答えを見られるように. 「確定」の後は focus が外れることがあるので, focus では決めない)
  const [lastAnswered, setLastAnswered] = useState<string | null>(null)
  // 流れで問う任意の問い (ML-Quest の ask) のうち, 「答えない」を選んだ問い (問題ごと). 正はバックエンドの
  // 記録. localStorage の問い (応答を待たずに次の問いへ進むために保持する, まだ送っていない記録) のうち,
  // 今流れで問う問いだけをバックエンドの記録に足して使う. 段を変える前の古い識別子を, 別の問いに当てない
  // ためだ
  const [localDeclined, declineHere, dropHere] = useDeclined(id)
  const askedIds = new Set((query.data?.questions ?? []).filter((q) => q.ask).map((q) => q.id))
  const declined = new Set([
    ...(query.data?.declined ?? []),
    ...[...localDeclined].filter((q) => askedIds.has(q)),
  ])
  // 「答えない」を選んだときの文 (保存の文と同じ場所に出す)
  const [skipNote, setSkipNote] = useState('')
  // 列を 2 つ以上選べる問い (kind が columns) のうち, 次に答える問いとして印を付け始めた問い
  // (キーは問題と問いの識別子). 1 つ目の印で答えたことになっても, 「選び終えた」を押すまでは次に
  // 答える問いのままにする (2 つ目を選ぶ前に次の問いへ移ると, 答え終えたように見えるため)
  const [choosing, setChoosing] = useState<string | null>(null)
  const choosingId = choosing?.startsWith(`${id}:`) ? choosing.slice(id.length + 1) : null
  // 次に答える問いの候補. まだ答えていない必須の問い (todoIds) と, 流れで問う任意の問いのうち
  // まだ答えておらず「答えない」も選んでいないもの (答えで後が変わるので, 一度は順に出すため) と,
  // 印を付けている途中の列を選ぶ問い
  const pendingOf = (questions: Question[], todoIds: Set<string>, skip?: string) =>
    new Set([
      ...todoIds,
      ...questions
        .filter((q) => q.ask && q.applies && !q.answered && !declined.has(q.id) && q.id !== skip)
        .map((q) => q.id),
      ...questions.filter((q) => q.id === choosingId && q.applies).map((q) => q.id),
    ])
  // 節の次に答える問い. 段に分けた問題を検索の引数 handoff で段を選んで開いたときは, その段の問いを
  // 先に選ぶ (決め方は nextInPart). 引数が無いときと段が 1 つの問題は, 全ての問いから選ぶ
  const nextOf = (view: Problem) => {
    const part = isChained(view) ? askedHandoff(params.get('handoff'), view.parts.length) : null
    return (questions: Question[], todoIds: Set<string>, number: number) =>
      nextInPart(questions, todoIds, number, sourceFirst(view), part)
  }
  // 保存した結果を画面に入れ, 一覧も読み直す (自分の保存の目印も記録する)
  // reason は答える問いの数が変わったときに添える理由 (「〜ので、」で終わる文). keepChanges は, データを
  // 読み直して変わった項目の一覧を残すか (次の答えを保存したら, 前の答えの一覧は消す). keepInsight は,
  // データからの候補を読み直さないか
  const store = (
    view: Problem,
    reason?: string,
    { keepChanges = false, keepInsight = false } = {},
  ) => {
    if (reason) setCause({ version: view.version, text: reason })
    if (!keepChanges) setRereadChanges(null)
    // 段を増減したり段の名前を変えたりすると, 問題の一覧の各行に出る段が変わるので, 一覧が変わった
    // ことを先に通知する (ML-Studio が段の欄を出し直し, 今の段の名前で進みを読むため)
    if (partNames(client.getQueryData(['problem', id])) !== partNames(view)) onProjectsChange()
    client.setQueryData(['problem', id], view)
    client.setQueryData(['problem-version', id], { version: view.version })
    setReloaded(false)
    client.invalidateQueries({ queryKey: ['problems'] })
    // 答えで後ろの段階が要らないかも替わるので, ML-Studio に進みを読み直してもらう
    onProgressChange()
    // 答えが変わったら, データからの候補も読み直す
    if (!keepInsight) rereadInsight(client, id)
    // 読み方に関わる答えが変わったら, 入れたデータも読み直す
    readAgain(view)
  }
  // 保存の文を出す (次に答える問いは, 保存の結果で今の節から求める)
  // (skip は今「答えない」にした問い. 記録した組にはまだ入っていないので外す)
  const note = (view: Problem, title: string, skip?: string) => {
    const { todo } = splitTodo(view.questions, view.findings)
    const shown = view.questions.filter((q) => q.applies)
    const pending = pendingOf(shown, new Set(todo.map((f) => f.id)), skip)
    setSkipNote('')
    const next = nextOf(view)(shown, pending, section).next
    // 印を付けている途中の問いが次に答える問いのままなら, 「次は」を添えない (同じ問いを指すため)
    setSaved({ title, next: next?.title === title ? undefined : next?.title })
  }
  // 問題の設定を書き換える操作 (読み直しはこれらの途中は待つ)
  const editing = ['problem-edit', id]
  // 応答待ちの答え (キーは問題と問いの識別子). 列の印のように今の答えから次の答えを作る問いで,
  // 画面の答えが古くても先の印を消さないための値. 保存は問題ごとに, 送った順で 1 つずつ
  const [sending, setSending] = useState<Record<string, { value: unknown; count: number }>>({})
  // 問いごとの最後の保存の結果 (キーは問題と問いの識別子). 答えの保存は 1 つの useMutation なので, 別の問いを続けて送ると
  // isPending と variables は最後の問いのものになる. 文の欄は自分の問いの結果だけを見て, 書きかけを
  // 消すかと, 書ける形に戻すかを決める
  const resultCount = useRef(0)
  const [results, setResults] = useState<Record<string, SaveResult>>({})
  const record = (problem: string, question: string, failed: boolean, message?: string) => {
    resultCount.current += 1
    const n = resultCount.current
    setResults((now) => ({
      ...now,
      [`${problem}:${question}`]: { n, failed, message: message ?? null },
    }))
  }
  const queues = useRef<Record<string, Promise<unknown>>>({})
  // 「答えない」を選んだ問いをバックエンドにも記録する (ML-Studio の「次にすること」がこの問いを指さない
  // ように). 答えの保存と同じ並びで送る. 記録できなければ, 画面でも「答えない」を取り消して問いを元に
  // 戻し, 答えの保存の失敗と同じく問いの下にエラーを出す (もう一度押せるように. 画面だけ先へ進んだまま
  // にすると, 要点の進み具合 (応答の値) と節の一覧が食い違ったままになるため)
  // 送っている途中の問い (同じ問いを何度も送らないため)
  const sendingDecline = useRef(new Set<string>())
  const sendDecline = (question: string) => {
    const problem = id
    const key = `${problem}:${question}`
    if (sendingDecline.current.has(key)) return
    sendingDecline.current.add(key)
    const run = (queues.current[problem] ?? Promise.resolve())
      .catch(() => undefined)
      .then(() => api.decline(problem, question))
    queues.current[problem] = run
    run
      .then((view) => {
        // 記録できたら localStorage から外す
        dropHere([question])
        record(problem, question, false)
        // 「答えない」は答えを変えないので, 別の画面で答えが変わっていなければ, データからの候補を読み
        // 直さない (読み直す間は候補が消えて下の問いがずれ, 続けて押した「答えない」を押し損ねるため)
        const before = client.getQueryData<Problem>(['problem', problem])
        store(view, undefined, { keepInsight: before?.version === view.version })
      })
      .catch((error: unknown) => {
        dropHere([question])
        setSkipNote('')
        record(
          problem,
          question,
          true,
          error instanceof Error ? error.message : '「答えない」を記録できませんでした。',
        )
      })
      .finally(() => sendingDecline.current.delete(key))
  }
  const decline = (question: string) => {
    declineHere(question)
    sendDecline(question)
  }
  // 問題を開いたときに, まだ送っていない記録を送り直す. 応答が来る前に画面を閉じた問いと, バックエンドに
  // 記録する前の画面で選んだ問いが, これに当たる. 記録済みの問いと, 今流れで問う問いでない古い識別子
  // (段を変える前など) は localStorage から外す
  const recorded = query.data?.declined ?? []
  const pendingKey = [...localDeclined].join('\n')
  const askedKey = [...askedIds].join('\n')
  const recordedKey = recorded.join('\n')
  useEffect(() => {
    if (!query.data || pendingKey === '') return
    const asked = new Set(askedKey.split('\n'))
    const done = new Set(recordedKey.split('\n'))
    const ids = pendingKey.split('\n')
    const stale = ids.filter((q) => done.has(q) || !asked.has(q))
    if (stale.length > 0) dropHere(stale)
    for (const q of ids) if (!done.has(q) && asked.has(q)) sendDecline(q)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- まだ送っていない記録とバックエンドの記録が変わったときだけ送り直す
  }, [Boolean(query.data), pendingKey, askedKey, recordedKey])
  // 次に答える問いに答えて保存できたとき, 画面を動かすための記録 (動かす所は advancing の効果の欄).
  // 保存できた答えの問題のバージョンと, 答える前の次に答える問い (次に答える問いが無かったときは空の
  // 文字. 次に答える問いへ動かさないときは null). 保存に失敗したときは入れない. stay は, 次に答える問いへ
  // 動かさないときに見せる要素. note は, 保存の前に学習のコードを書き出せるかの案内が出ていないか, 案内の文が
  // 変わった段 (保存の後に案内が出ていれば見せる)
  const advancing = useRef<{
    from: string | null
    version: string
    stay?: string
    note?: number
  } | null>(null)
  const advanceFrom = (
    view: Problem,
    from: string | null,
    show: { stay?: string; note?: number } = {},
  ) => {
    advancing.current = { from, version: view.version, ...show }
  }
  // 段を足す欄へ移るボタンを押した, 学習のコードを書き出せるかの案内の段 (案内から移っていなければ null)
  const addingFrom = useRef<number | null>(null)
  const answer = useMutation({
    mutationKey: editing,
    // problem は答えの送り先の問題 (保存の途中で別の問題へ移っても, 取り違えないため)
    mutationFn: ({ problem, question, value }: Sent) => {
      const run = (queues.current[problem] ?? Promise.resolve())
        .catch(() => undefined)
        .then(() => api.answer(problem, question, value))
      queues.current[problem] = run
      return run
    },
    onMutate: async ({ problem, question, value }) => {
      const key = `${problem}:${question}`
      setSending((now) => ({ ...now, [key]: { value, count: (now[key]?.count ?? 0) + 1 } }))
      // 保存の前に始まった読み込みによる, 古い答えでの上書きを防ぐ取り消し
      await client.cancelQueries({ queryKey: ['problem', problem] })
    },
    onSettled: (_view, _error, { problem, question }) =>
      setSending((now) => {
        const key = `${problem}:${question}`
        const { [key]: entry, ...rest } = now
        return entry && entry.count > 1
          ? { ...rest, [key]: { ...entry, count: entry.count - 1 } }
          : rest
      }),
    onError: (error, { problem, question }) => record(problem, question, true, error.message),
    onSuccess: (view, { problem, question, advance }) => {
      record(problem, question, false)
      if (problem === id) {
        const part = localOf(question).part
        const before = client.getQueryData<Problem>(['problem', problem])
        // 案内が出ていて, 文も変わらなければ動かさない (関係の無い問いに答えた所から離さないため)
        const kept =
          part === null ||
          (document.getElementById(`field-${supportId(part)}`) !== null &&
            supportAt(before, part)?.text === supportAt(view, part)?.text)
        advanceFrom(view, advance === true ? question : null, { note: kept ? undefined : part })
      }
      const saved = view.questions.find((q) => q.id === question)
      const title = saved?.title ?? ''
      // 流れで問う任意の問いの答えを消したら, 「答えない」を選んだことにする (次に答える問いに
      // 戻さないため)
      const cleared = problem === id && saved?.ask === true && !saved.answered
      if (cleared) decline(question)
      store(view, `「${title}」に答えたので、`)
      note(view, title, cleared ? question : undefined)
    },
  })
  // 入れたデータを今の答えに合わせて読み直す. 大きなデータでも続けて答えられるように, 答えの保存を
  // 待たせない (読んでいる間の答えは, バックエンドが読んだ結果を重ねるときに残す). 1 つの問題で同時に
  // 読むのは 1 回だけで, 読んでいる間にまた答えが変われば, 終わった後にもう 1 度読む
  const rereading = useRef(new Set<string>())
  // 読めなかった読み直しと, 読み直してもまだ要ると返った読み直し. 答えるたびに同じ読み直しを繰り返さない
  // ように残しておく. データか読み方に関わる答えが変われば, また自動で読む
  const failed = useRef(new Set<string>())
  const [rereadChanges, setRereadChanges] = useState<{ problem: string; list: string[] } | null>(
    null,
  )
  const reread = useMutation({
    mutationKey: editing,
    mutationFn: ({ problem, part }: { problem: string } & RereadPart) =>
      api.rereadData(problem, part),
    onError: (_error, { problem, key }) => {
      rereading.current.delete(problem)
      failed.current.add(`${problem} ${key}`)
      // 読んでいる間に, 読み方に関わる答えが直っていれば読む
      const now = client.getQueryData<Problem>(['problem', problem])
      if (problem === id && now) readAgain(now)
    },
    onSuccess: ({ view, changes }, { problem, key }) => {
      rereading.current.delete(problem)
      if (problem !== id) return
      // 段に分けた問題では, 続けて読み直した段の分も並べる
      setRereadChanges((now) => ({
        problem,
        list: [...(now?.problem === problem ? now.list : []), ...changes],
      }))
      if (view.reread?.some((item) => item.key === key)) failed.current.add(`${problem} ${key}`)
      store(view, 'データを読み直したので、', { keepChanges: true })
    },
  })
  const readAgain = (view: Problem) => {
    const next = view.reread?.find(({ key }) => !failed.current.has(`${view.id} ${key}`))
    if (!next || rereading.current.has(view.id)) return
    rereading.current.add(view.id)
    reread.mutate({ problem: view.id, ...next })
  }
  // 段に分けた問題では, データと列は段ごと (part は段の番号. 段が 1 つなら null)
  const detach = useMutation({
    mutationKey: editing,
    mutationFn: (part: number | null) => api.detachData(id, part),
    onSuccess: (view) => {
      store(view, '手元のデータを外したので、')
      client.removeQueries({ queryKey: ['insight', id] })
      note(view, '手元のデータはどこにありますか')
    },
  })
  // 選んだデータを入れる. そのままでは読めない CSV (案が要ると言うか, 読むと 400 になる) は,
  // エラーで止めずに「読み方を決める」を開く (表計算ソフトで直さずに先へ進めるため)
  const pick = useMutation({
    mutationKey: editing,
    mutationFn: async ({
      path,
      part,
    }: {
      path: string
      part: number | null
      /** 次に答える問いへの答えのとき, その問いの識別子 */
      advance?: string
    }): Promise<{ view: Problem } | { shaping: Shaping } | { graphing: Choosing }> => {
      const found = await api.shape(id, path, part).catch(() => null)
      const shape = found?.shape ?? null
      const open = (reason: string | null) => ({
        shaping: {
          path,
          part,
          shape: shape as Shape,
          current: null,
          fromPart: null,
          changing: false,
          reason,
        },
      })
      // 他の段に同じファイルを入れていれば, その段で決めた読み方で開く
      if (shape && found?.options && found.from_part !== null)
        return {
          shaping: {
            path,
            part,
            shape,
            current: found.options,
            fromPart: found.from_part,
            changing: false,
            reason: null,
          },
        }
      if (shape?.needed) return open(null)
      try {
        return { view: await api.attachData(id, path, part) }
      } catch (error) {
        if (shape && error instanceof ApiError && error.status === 400) return open(error.message)
        // 頂点と辺の表のフォルダで読めないときは, 列を選ぶダイアログを開く
        const tables = found?.tables
        if (hasGraphTables(tables) && error instanceof ApiError && error.status === 400)
          return {
            graphing: {
              path,
              part,
              tables: tables as Record<string, string[]>,
              current: null,
              reason: error.message,
            },
          }
        throw error
      }
    },
    // 前の「読み方を変える」のエラーを片付ける
    onMutate: () => reshape.reset(),
    onSuccess: (result, { advance }) => {
      if ('shaping' in result) {
        setShaping(result.shaping)
        return
      }
      if ('graphing' in result) {
        attach.reset()
        setGraphing(result.graphing)
        return
      }
      advanceFrom(result.view, advance ?? null)
      store(result.view, '手元のデータを入れたので、')
      note(result.view, '手元のデータはどこにありますか')
    },
  })
  // 入れたデータの読み方を変える (入れたデータのコピーの案と今の読み方で開く)
  const reshape = useMutation({
    mutationFn: async ({ path, part }: { path: string; part: number | null }) => {
      const result = await api.shape(id, null, part)
      if (!result.shape) throw new Error('このファイルは CSV でないため、読み方を決められません。')
      return {
        path,
        part,
        shape: result.shape,
        // 読み方を決めずに入れた CSV は, 案で開く
        current: isShaped(result.options) ? result.options : null,
        fromPart: null,
        changing: true,
        reason: null,
      }
    },
    onSuccess: (result) => setShaping(result),
  })
  // グラフとして読んだデータの列を選び直す (入れたデータのコピーの列と今の読み方で開く)
  const rechoose = useMutation({
    mutationFn: async ({ path, part }: { path: string; part: number | null }) => {
      const result = await api.shape(id, null, part)
      if (Object.keys(result.tables ?? {}).length === 0)
        throw new Error('このデータは表でないので、列を選び直せません。')
      return {
        path,
        part,
        tables: result.tables as Record<string, string[]>,
        current: result.options,
        reason: null,
      }
    },
    onMutate: () => attach.reset(),
    onSuccess: (result) => setGraphing(result),
  })
  // 「読み方を決める」で選んだ読み方で入れる (エラーはダイアログの中に出す)
  const attach = useMutation({
    mutationKey: editing,
    mutationFn: ({
      path,
      part,
      options,
    }: {
      path: string
      part: number | null
      options: Record<string, unknown>
    }) => api.attachData(id, path, part, options),
    onSuccess: (view) => {
      store(view, '手元のデータを入れたので、')
      setShaping(null)
      setGraphing(null)
      note(view, '手元のデータはどこにありますか')
    },
  })
  const columns = useMutation({
    mutationKey: editing,
    mutationFn: ({ path, part }: { path?: string; part: number | null }) =>
      api.readColumns(id, path, part),
    onSuccess: (view) => {
      store(view, '使えるデータの列を読んだので、')
      note(view, '使えるデータの列はどれですか')
    },
  })
  const rename = useMutation({
    mutationKey: editing,
    mutationFn: (name: string) => api.rename(id, name),
    onSuccess: (view) => {
      store(view, '名前を変えたので、')
      onProjectsChange()
      setRenaming(null)
    },
  })
  const remove = useMutation({
    mutationFn: () => api.remove(id),
    onSuccess: () => {
      // 「答えない」を選んだ問いの記録と, 文の欄の書きかけも消す
      forgetDeclined(id)
      forgetDrafts(id)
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
    // 読み直す間にさらに変わっても, 読み直した目印で記録し直す
    void refetch().then((result) => {
      const fresh = result.data?.version
      if (!fresh || fresh === localVersion) return
      client.setQueryData(['problem-version', id], { version: fresh })
      setReloaded(true)
      rereadInsight(client, id)
    })
  }, [localVersion, remoteVersion, busy, refetch, client, id])

  // 入れたデータからの候補 (保存のたびに store で読み直す. 分析はサーバーがキャッシュしている).
  // 場所が文字列でない (手で書いたファイルの取り込みなど) ときも, 読めないことの確認を出す
  // ために取りに行く
  // 段に分けた問題では段ごとに求め, 候補と確認は段の場所の識別子で 1 つの並びにする
  const sources = (query.data?.questions ?? []).filter((q) => isSource(q.id))
  const insights = useQueries({
    queries: sources.map((q) => {
      const part = localOf(q.id).part
      return {
        queryKey: ['insight', id, part],
        queryFn: () => api.insight(id, part),
        enabled: q.value !== undefined && q.value !== null && q.value !== '',
      }
    }),
  })
  const insightFetching = insights.some((item) => item.isFetching)
  const insight: { data: Insight | undefined; isFetching: boolean } = {
    isFetching: insightFetching,
    data: insights.some((item) => item.data)
      ? {
          overview: insights[0]?.data?.overview ?? null,
          suggestions: insights.flatMap((item) => item.data?.suggestions ?? []),
          findings: insights.flatMap((item) => item.data?.findings ?? []),
        }
      : undefined,
  }
  // まとめて予測する列は, 入れたデータを ML-Quest が見て絞った候補だけから選ぶ (目的変数, ID の
  // ような列, 定数の列, 時刻と系列の列を除いた数の列). データを見ていない間は絞らない
  const candidatesOf = (questionId: string): string[] | undefined => {
    const { part, local } = localOf(questionId)
    if (local !== 'ml.parts.0.target.extra' || insightFetching) return undefined
    const data = insights[sources.findIndex((q) => localOf(q.id).part === part)]?.data
    if (!data) return undefined
    return data.suggestions.find((s) => s.id === questionId)?.values ?? []
  }
  // 入れたデータをグラフとして読んだときに, 手元のデータの欄に出す枚数と, 列を選び直すボタン
  const graphCountOf = (part: number | null) =>
    (part === null ? problem : problem.parts[part])?.graph_count
  const graphOf = (part: number | null, path: string) => {
    const count = graphCountOf(part)
    return typeof count === 'number'
      ? {
          count,
          busy: rechoose.isPending,
          error: rechoose.error,
          onChoose: () => rechoose.mutate({ path, part }),
        }
      : undefined
  }
  // 画像などの組か数値の配列として読んだときに, 手元のデータの欄に出す読み方
  const pairsOf = (part: number | null) =>
    (part === null ? problem : problem.parts[part])?.pairs ?? undefined
  const arraysOf = (part: number | null) =>
    (part === null ? problem : problem.parts[part])?.arrays ?? undefined
  // 手元のデータの問いごとの概要 (段に分けた問題では段ごと)
  const overviewOf = (questionId: string) =>
    insights[sources.findIndex((q) => q.id === questionId)]?.data?.overview
  // 確認から移る先の問い (節を出し直した後に入力へ移す)
  const jumping = useRef<Jump | null>(null)
  // ML-Studio の「次にすること」などから検索の引数 handoff 付きで開いたときは, その段の次に答える問いを
  // 見える所に出し, その問いの最初の入力にフォーカスを移す. ユーザーが答える欄を探さずに済むようにするため.
  // 動かすのは同じ問題, 節, 段で 1 回だけ. この画面で節や段を選んだときは動かさない (select と selectPart
  // が先に印を付ける). 書き出すダイアログを開くときと開いている間も動かさない (ダイアログの初めの
  // フォーカスを取らないため)
  const handoffParam = params.get('handoff')
  const exportParam = params.get('export')
  const scrolledTo = useRef<string | null>(null)
  // 行き先が段だけを指す (検索の引数 handoff だけで, 節も書き出しも指さない) か. ③ の受け渡しの欄を
  // 指すので, ③ を開いて始める. 開いた画面のまま行き先が段だけに
  // 替わったときは, ③ の key を替えて開き直す. 節を選んで外れたときは, 開いた形のまま残す
  const handoffOnly = params.has('handoff') && !params.has('section') && !params.has('export')
  const [handoffShown, setHandoffShown] = useState(handoffOnly)
  const [detailsKey, setDetailsKey] = useState(0)
  if (handoffOnly !== handoffShown) {
    setHandoffShown(handoffOnly)
    if (handoffOnly) setDetailsKey((now) => now + 1)
  }
  // ② と ③ を開いて始めるか. 欄の中を指す操作 (② の問いへ移る, 段を足す欄へ, 注意と参考を開く) で,
  // 閉じていれば key を替えて開いた形で作り直す (Fold は開いたかを中だけで持つため). 別の問題へ
  // 移ったら数を捨てる (戻ったときに, 前に開いた欄が開いたまま始まらないように)
  const [forced, setForced] = useState({ id: '', adjust: 0, details: 0 })
  if (forced.id !== '' && forced.id !== id) setForced({ id: '', adjust: 0, details: 0 })
  const adjustCount = forced.id === id ? forced.adjust : 0
  const detailsCount = forced.id === id ? forced.details : 0
  const adjustRef = useRef<HTMLDivElement>(null)
  const detailsRef = useRef<HTMLDivElement>(null)
  // 欄を開いた後に動かす (欄の中の入力へ移るなど)
  const afterOpen = useRef<(() => void) | null>(null)
  const shownIn = (ref: { current: HTMLDivElement | null }) =>
    ref.current?.querySelector('button[aria-expanded]')?.getAttribute('aria-expanded') === 'true'
  const adjustShown = () => shownIn(adjustRef)
  const openPane = (pane: 'adjust' | 'details') =>
    setForced((now) => {
      const base = now.id === id ? now : { id, adjust: 0, details: 0 }
      return { ...base, [pane]: base[pane] + 1 }
    })
  const openAdjust = () => openPane('adjust')
  // 欄を開いて (開いていればそのまま) go を動かす
  const withPane = (pane: 'adjust' | 'details', go: () => void) => {
    if (shownIn(pane === 'adjust' ? adjustRef : detailsRef)) go()
    else {
      afterOpen.current = go
      openPane(pane)
    }
  }
  useEffect(() => {
    afterOpen.current?.()
    afterOpen.current = null
  }, [forced])
  // ③ の「注意と参考」を開いて移り, focus を移す
  const goNotes = () => {
    // 前に移る先にした問いが残っていると, 欄を開いた後の effect がその問いへ focus を奪うので外す
    jumping.current = null
    withPane('details', () => {
      const pane = document.getElementById('notes-pane')
      pane?.scrollIntoView({ block: 'start' })
      pane?.focus({ preventScroll: true })
    })
  }
  // ③ の「書いた課題の形」を開いて移り, focus を移す
  const goSummary = () => {
    jumping.current = null
    withPane('details', () => {
      const pane = document.getElementById('summary-pane')
      pane?.scrollIntoView({ block: 'start' })
      pane?.focus({ preventScroll: true })
    })
  }
  // ② の段の欄へ移り, 足す段の名前の欄に focus を移す (段に分けた問題では段の欄は ① にある). from は, 案内の
  // ボタンで移るときの, 案内の段
  const goParts = (from: number | null = null) => {
    addingFrom.current = from
    const go = () => {
      const input = document.getElementById('part-name')
      const panel = document.getElementById('parts-title')
      ;(input ?? panel)?.scrollIntoView({ block: 'center' })
      input?.focus({ preventScroll: true })
    }
    if (query.data !== undefined && isChained(query.data)) go()
    else withPane('adjust', go)
  }
  const hasProblem = query.data !== undefined
  const dialogOpen = exporting !== false || exportParam !== null
  useEffect(() => {
    if (handoffParam === null || !hasProblem || dialogOpen) return
    const key = `${id}:${section}:${handoffParam}`
    if (scrolledTo.current === key) return
    const next = document.querySelector<HTMLElement>('[data-next-question]')
    if (!next || next.closest('[hidden]')) return
    // 入力の id は q- で始まる. 段のつなぎの問いでは, 前の段の出力ごとに列の欄がある
    const field =
      next.querySelector<HTMLElement>('[id^="q-"]') ??
      next.querySelector<HTMLElement>('input, select, textarea, button')
    if (!field) return
    next.scrollIntoView({ block: 'center' })
    // 上で問いを画面の中ほどに出したので, フォーカスを移すときはスクロールしない
    field.focus({ preventScroll: true })
    // 移せたときだけ印を付ける. 移せなかったときは, 書き出すダイアログを閉じたときなどにもう一度試す
    scrolledTo.current = key
  }, [id, section, handoffParam, hasProblem, dialogOpen])
  const declinedCount = declined.size
  // 「答えない」と「選び終えた」で次に答える問いが替わったら, その問いへ入力の位置を移す
  useEffect(() => {
    focusJumpTo(jumping, section)
  }, [section, revealed, declinedCount, choosing, expanded, forced])
  // 次に答える問いに答えて保存できたら, 次に答える問いが替わったとき, その問いの頭 (無ければ節を終えた
  // ときの「先へ進む」) を見える所に出す. 選択肢の多い問いは「確定」で選んだ分だけに縮むので, 動かさない
  // と次の問いが画面の外に出るため. 頭が見えていれば動かさない. 前の答えを直したときも, 直した所を
  // 見ているので, 案内が新しく出たか文が変わったときのほかは動かさない. 描く前に動かす (隠れた形が一瞬見えないように).
  // advancing は保存できた結果が描かれたときだけ 1 回使う. 保存に失敗したときは入れないので, 後の他の
  // 読み直しで画面を動かさない
  useLayoutEffect(() => {
    const asked = advancing.current
    if (asked === null) return
    // 別の結果が描かれたときは, 保存した結果のことでなくなっているので動かさない
    if (query.data?.version !== asked.version) {
      advancing.current = null
      return
    }
    advancing.current = null
    const next = document.querySelector<HTMLElement>('[data-next-question] [id^="field-"]')
    const stays =
      asked.from === null ||
      (asked.from === '' ? next === null : next?.id === `field-${asked.from}`)
    if (stays) {
      const kept = asked.stay === undefined ? null : document.getElementById(asked.stay)
      kept?.scrollIntoView({ block: 'start' })
      kept?.focus({ preventScroll: true })
    } else {
      const head =
        next?.closest('[data-next-question]')?.querySelector('[id^="n-"]') ??
        document.getElementById('field-section-forward')
      head?.scrollIntoView({ block: 'nearest' })
    }
    // 保存で新しく出たか文が変わった案内は, 答えた問いと次の問いの間に入るので, 前の答えを直したときも見える所に出す. 画面
    // より高い案内を nearest で出すと下の端に揃うので, 見出しを出す
    if (asked.note !== undefined)
      document
        .getElementById(`field-${supportId(asked.note)}-title`)
        ?.scrollIntoView({ block: 'nearest' })
  }, [query.data])
  // 節が替わったら (選んだか, 引数で移ったか), 保存の文とエラーを片付ける
  const [shownSection, setShownSection] = useState(section)
  if (shownSection !== section) {
    setShownSection(section)
    setSaved(null)
    setSkipNote('')
    setRequiredNote('')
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
  // 検索の引数 export (書き出す段の番号. 段が 1 つの問題は 0) があれば, 書き出すダイアログを開く.
  // ML-Studio の「次にすること」の「書き出す」と「書き出し直す」の行き先 (`next.path`).
  // 開いたら引数を外す (閉じた後に帯のボタンで開き直せるように. 読み込み直しで開き直さないように).
  // 読み込みに失敗したときも外す (読み直して開けたときに, 思わずダイアログが開かないように)
  const askedExport = params.get('export')
  const loaded = query.data
  const loadFailed = query.isError
  useEffect(() => {
    if (askedExport === null || (loaded === undefined && !loadFailed)) return
    if (loaded !== undefined) {
      const index = isChained(loaded)
        ? askedHandoff(askedExport, loaded.parts.length)
        : askedExport === '0'
          ? 0
          : null
      // 機械学習を使わない問題は書き出さず, 要点の欄に終えたことか残りを出すので, ダイアログも通知も出さない
      // 合うテンプレートの無い問題と段も同じ. データの読み直しが要る間も, 書き出せない理由を要点の欄に出す
      const own = loaded.own === true || (index !== null && loaded.parts[index]?.own === true)
      const stale = loaded.reread?.some((item) => (item.part ?? 0) === index)
      if (loaded.uses_ml === false || own || stale) setExportMissed(null)
      else if (index === null) setExportMissed(loaded.id)
      else if (isChained(loaded)) setExporting(index)
      else setExporting(true)
    }
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.delete('export')
        return next
      },
      { replace: true },
    )
  }, [askedExport, loaded, loadFailed, setParams])
  // 手元のデータが入っているか (段に分けていない問題の欄に出す)
  const attached = sources.some((q) => typeof q.value === 'string' && q.value !== '')
  // 読み込み中も見出しを置く. 名前が分かるまでは識別子でなく帯を出す (識別子はユーザーには
  // 意味が分からず, 違う問題を開いたように見えるため)
  if (query.isPending)
    return (
      <>
        <PageHeader
          breadcrumb={<Link to="/">{STAGE_NAMES.problem}</Link>}
          title={
            <>
              <span
                aria-hidden
                className="inline-block h-7 w-64 max-w-full rounded bg-line align-middle motion-safe:animate-pulse"
              />
              <span className="sr-only">問題を読み込み中</span>
            </>
          }
        />
        <Spinner />
      </>
    )
  // 開けないときも段階の頭へ戻る道と画面の見出しを置く
  if (query.error)
    return (
      <>
        <PageHeader
          breadcrumb={<Link to="/">{STAGE_NAMES.problem}</Link>}
          title="問題を開けません"
        />
        <ErrorBox error={query.error} live={false} />
      </>
    )
  const problem = query.data
  const chained = isChained(problem)
  // 使えるデータの列 (段に分けた問題では段ごと. 課題に 1 つの問いは列を使わない)
  const columnNamesOf = (part: number | null) => {
    const value = problem.questions.find(
      (q) =>
        q.id === (part === null ? 'information.columns' : partKey(part, 'information.columns')),
    )?.value
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  }
  const partOf = (questionId: string) => (chained ? localOf(questionId).part : null)
  // 受け渡しの欄で見る段 (検索の引数 handoff. 無ければ最後の段)
  const shownPart = chained
    ? (problem.parts[
        askedHandoff(params.get('handoff'), problem.parts.length) ?? problem.parts.length - 1
      ] ?? null)
    : null
  const selectPart = (index: number) => {
    // この画面で段を選んだときは, 次に答える問いへスクロールしない (選んだ欄が見えなくならないように)
    scrolledTo.current = `${id}:${section}:${index}`
    setParams(
      (current) => {
        const next = new URLSearchParams(current)
        next.set('handoff', String(index))
        return next
      },
      { replace: true },
    )
  }
  const title = problem.progress.sections.find((s) => s.number === section)?.title ?? ''
  // 手元のデータの項目の形のエラー (手で書いたファイル) があれば, 機械学習を使うと決める前でも
  // 手元のデータの欄を出す (外すか入れ直す道を残すため)
  const broken = new Set(
    problem.findings
      .filter((f) => f.level === 'error')
      .map((f) => findingQuestion(problem, f.id)?.id)
      .filter((questionId) => questionId !== undefined && isSource(questionId)),
  )
  // 列の問いは, 応答待ちの答えを先に出す
  const visible = problem.questions
    .filter((q) => q.applies || broken.has(q.id))
    .map((q) =>
      (q.kind === 'column' || q.kind === 'columns') && `${id}:${q.id}` in sending
        ? { ...q, value: sending[`${id}:${q.id}`]?.value }
        : q,
    )
  const here = visible.filter((q) => q.section === section)
  // 型を選んだ段の, 型が答えを入れる問い. 成果物も, 型の役割から決まっていれば入れる
  // (型を選んだ人には, 課題の部品の問いを出さないため)
  const typeKeysOf = ({ state }: PartTypePair, index: number) =>
    state.value === null
      ? []
      : [
          ...state.keys,
          ...problem.questions
            .filter((q) => q.derived && q.id === `ml.parts.${index}.keeps`)
            .map((q) => q.id),
        ]
  // 前に選んだ型が, 後の答えで選べなくなった段 (合うテンプレートの無い段など) では, 型を選んでいないとみなす. 型の
  // 答えを出さないので, 型が答えを入れた問いを閉じると, 開く所が無くなるため
  const typePairs = (problem.uses_ml === true ? (problem.part_types ?? []) : []).map((pair) =>
    pair.state.value === null || pair.types.some((type) => type.value === pair.state.value)
      ? pair
      : { ...pair, state: { ...pair.state, value: null, keys: [], changed: [] } },
  )
  // 型を選んだ段で, 型が答えを入れた問いは閉じる (「答えを直す」で開く. 型と違う答えは閉じない)
  const typeClosed = new Set(
    typePairs.flatMap((pair, index) =>
      typeOpened[`${id}:${index}`]
        ? []
        : typeKeysOf(pair, index).filter((key) => !pair.state.changed.includes(key)),
    ),
  )
  // 保存中とエラーは, その問いだけに出す
  const savingId = answer.isPending ? answer.variables?.question : undefined
  // 節は引数を置き換えて移す (履歴は増やさない. ML-Studio の検索の引数は残す). 片付けは下の effect
  const select = (number: number) => {
    // この画面で節を選んだときは, 次に答える問いへスクロールしない (節の頭から読めるように)
    scrolledTo.current = `${id}:${number}:${params.get('handoff')}`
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
    // 型が答えを入れて閉じてある問いへ移るときは, その段の問いを開く
    if (typeClosed.has(questionId))
      setTypeOpened((now) => ({ ...now, [`${id}:${localOf(questionId).part ?? 0}`]: true }))
    // 答えて畳んだ問いへ移るときは, その問いを開く (開いた後の effect で入力へ移る)
    const opening = target.section === section && collapsedOf(target)
    setExpanded((now) => ({ ...now, [`${id}:${questionId}`]: true }))
    // 畳んだ問いへ移るときは, その節の問いを全て出す (出した後の effect で入力へ移る)
    const unfold = foldedIn(target.section).has(questionId)
    if (unfold) setRevealed((now) => ({ ...now, [`${id}:${target.section}`]: true }))
    // ② の問いへ移るときは, ② を開く (開いた後の effect で入力へ移る)
    const adjusting = adjustable(target) && !adjustShown()
    if (adjusting) openAdjust()
    if (target.section !== section) select(target.section)
    else if (!unfold && !opening && !adjusting) focusJumpTo(jumping, section)
  }
  // 学習のコードを書き出せるかの案内 (テンプレートの問いの前) へ移る
  const goSupport = (index: number) => {
    const target = problem.questions.find((q) => q.id === `ml.parts.${index}.role`)
    if (!target) return
    jumping.current = { id: supportId(index), section: target.section }
    if (target.section !== section) select(target.section)
    else focusJumpTo(jumping, section)
  }
  const closeRename = () => {
    setRenaming(null)
    rename.reset()
  }
  // 確認の数 (要点のラベル. データからの確認も含める). まだ答えていない問いは直すところに数えない
  // 「ほかの段から何を受け取りますか」をまだ聞いていない段があるうちは, 作ったものを使う段が無いという
  // 「見直す」を出さない (これから聞く段で受け取るかもしれず, 答える前から注意が付いて見えるため)
  const receives = problem.questions.filter((q) => q.kind === 'uses')
  const asking = receives.some((q) => q.ask && !q.answered && !declined.has(q.id))
  // 入れたデータを読み直している間は, 読み方に関わる問いの「直す」を出さない (「データを読み直してください」
  // のように, 終われば消えるものが一瞬だけ付くと, 答えている途中の問いの位置もずれるため)
  const readingIds = new Set(
    reread.isPending && reread.variables.problem === id
      ? (problem.reread ?? []).flatMap((item) => item.ids)
      : [],
  )
  const allFindings = joinFindings(problem.findings, insight.data?.findings ?? []).filter(
    (f) =>
      !(asking && f.level === 'warning' && receives.some((q) => q.id === f.id)) &&
      !(f.level === 'error' && readingIds.has(f.id)),
  )
  const { todo, rest: shownFindings } = splitTodo(problem.questions, allFindings)
  const errorCount = shownFindings.filter((f) => f.level === 'error').length
  // 一度に全ての問いを並べず, 上から順に 1 問ずつ答えられるように, 節ごとに次に答える問いを決め,
  // まだ答えていない最初の必須の問い (か流れで問う任意の問い) より後の, まだ答えていない問いを畳む
  // (決め方は nextInSection). 確認の付いた問いは, 場所が見えるように畳まない. 入力中の問いと書きかけの
  // ある問いも畳まない. 必須の問いと流れで問う任意の問いが残っていなければ, 節を終えたことにする
  const todoIds = pendingOf(visible, new Set(todo.map((f) => f.id)))
  const flagged = new Set(shownFindings.map((f) => findingQuestion(problem, f.id)?.id))
  // 型が答えを入れる問い (型の欄の「答えを直す」で開け閉めするので, ここでは畳まない)
  const typeKeys = new Set(typePairs.flatMap(typeKeysOf))
  // エラーの付いた問い (② に置かず ① に出す. エラーは段階を済みにさせないため)
  const broke = new Set(
    shownFindings.filter((f) => f.level === 'error').map((f) => findingQuestion(problem, f.id)?.id),
  )
  // ② 調整する欄に置く問い. 答えなくても書き出せて, 流れで問わない任意の問い. 答えで後の問いが
  // 変わる問い (gate), 手元のデータの場所 (必須の問いと並ぶ決めること), 型が答えを入れる問い (① の
  // 型の欄で開け閉めする), エラーの付いた問いは ① に残す. ただし課題の部品の問い (複数選ぶ問い) は, 型か
  // 役割が決まって流れで問わなくなれば, まだ答えていない間は ② に置く (選択肢が 24 個ある問いもあり, ① に
  // 並ぶと, 型を選んだ人が次に答える問いまで遠くなるため). テンプレートを決めた部品の答えは ① に残す
  // (答えた問いが, 役割が決まったときに流れから消えないように)
  const adjustable = (question: Question): boolean =>
    !question.required &&
    !question.ask &&
    !(question.answered && SHAPE_ID.test(question.id)) &&
    (!question.gate || (question.kind === 'choices' && !question.answered)) &&
    !isSource(question.id) &&
    !typeKeys.has(question.id) &&
    !broke.has(question.id)
  // 書いて答える欄 (文, 数, 数の並び, 列, 並び) と複数選ぶ欄に書きかけ (確定していない値) があるか. 書きかけの
  // ある問いは, focus が外れても畳まない (別のアプリへ移ったり節の下のボタンを押したりした後に戻ると,
  // 書いていた欄が見えなくなるため). 1 つだけ選ぶ問いは書きかけを残さないので, いつも偽になる. 比べ方は欄と
  // 同じ. 複数選ぶ欄は, まだ足していない自分の言葉も書きかけとして見る
  const drafting = (question: Question): boolean => {
    const key = draftKey(id, question.id)
    const draft = loadDraft(key)
    return (
      (draft !== null && !sameDraft(question.kind, draft.text, draft.base)) ||
      loadDraft(typedKey(key)) !== null
    )
  }
  // 段を選んで開いたときは, その段で次に答える問いより後を畳む (前の段の問いは畳まない)
  const focused = nextOf(problem)
  const foldedIn = (number: number): Set<string> => {
    const { first } = focused(visible, todoIds, number)
    const questions = visible.filter((q) => q.section === number)
    return new Set(
      first && !revealed[`${id}:${number}`]
        ? questions
            .slice(questions.indexOf(first) + 1)
            .filter(
              (q) =>
                !q.answered &&
                !adjustable(q) &&
                !flagged.has(q.id) &&
                typing !== `${id}:${q.id}` &&
                !drafting(q),
            )
            .map((q) => q.id)
        : [],
    )
  }
  const { next: nextHere } = focused(visible, todoIds, section)
  const { first: todoHere } = nextInSection(visible, todoIds, section, sourceFirst(problem))
  const folded = foldedIn(section)
  // 節を初めて描いたときに, 次に答える問いがあれば, その節では答えた問いを畳む (描く間に覚える)
  if (!(`${id}:${section}` in stepping))
    setStepping((now) => ({ ...now, [`${id}:${section}`]: !!nextHere }))
  // 答えた問いは, 答えの要約 1 行に畳む. 次に答える問いのある節で, 次に答える問いが替わったときに, その
  // 節の答えた問いを畳む問いに足す. 次に答える問い, 確認の付いた問い, 入力中の問い (focus があるか書き
  // かけがある), 保存中か保存に失敗した問い, 列を選び終える前の問い, 手元のデータの問いは足さない. 押して
  // 開いた問いは畳まない
  const foldable = (question: Question): boolean => {
    const key = `${id}:${question.id}`
    return (
      question.answered &&
      question.id !== nextHere?.id &&
      !flagged.has(question.id) &&
      typing !== key &&
      lastAnswered !== key &&
      !typeKeys.has(question.id) &&
      !isSource(question.id) &&
      choosingId !== question.id &&
      savingId !== question.id &&
      sending[key] === undefined &&
      results[key]?.failed !== true &&
      !drafting(question)
    )
  }
  const collapseKey = `${id}:${section}:${nextHere?.id ?? ''}`
  if (collapseKey !== collapsedAt && stepping[`${id}:${section}`]) {
    setCollapsedAt(collapseKey)
    const adding = visible.filter((q) => q.section === section && foldable(q))
    if (adding.length > 0)
      setCollapsing((now) => ({
        ...now,
        ...Object.fromEntries(adding.map((q) => [`${id}:${q.id}`, true])),
      }))
  }
  // 畳んだ問いの答えが (前の問いの答えの変更などで) 消えたら, 畳む問いから外す. 外さないと, ユーザーが
  // 答え直した直後に, その問いが畳まれてしまう. 隠れている問いも外すので, 全ての問いを見る
  const staleCollapsed = problem.questions.filter((q) => !q.answered && collapsing[`${id}:${q.id}`])
  if (staleCollapsed.length > 0)
    setCollapsing((now) => {
      const next = { ...now }
      for (const q of staleCollapsed) delete next[`${id}:${q.id}`]
      return next
    })
  const collapsedOf = (question: Question): boolean => {
    const key = `${id}:${question.id}`
    return (
      !!collapsing[key] &&
      !typeKeys.has(question.id) &&
      !expanded[key] &&
      question.answered &&
      question.id !== nextHere?.id
    )
  }

  // 今の節の直すところの数 (節を終えたときの文に添える)
  const errorsHere = shownFindings.filter(
    (f) => f.level === 'error' && findingQuestion(problem, f.id)?.section === section,
  ).length
  // 節の必須の問いに全て答えたときに進む先 (今の節より後で, 問いのある最初の節)
  const nextSection = problem.progress.sections.find(
    (s) => s.number > section && visible.some((q) => q.section === s.number),
  )
  // 「前の節」の移り先 (今の節より前で問いのある最後の節. 「次の節」は nextSection). 問いの無い節
  // (方策でない問題の 10 の節など) へ移って何も無い画面を見せないため
  const previousSection = problem.progress.sections.findLast(
    (s) => s.number < section && visible.some((q) => q.section === s.number),
  )
  // 最後の節 (先へ進む先が無い節) の問いに答え終えたときに, 他の節に残る最初のまだ答えていない必須の
  // 問い (流れで問う任意の問いは, 答えなくても書き出せるので数えない)
  const requiredLeft = new Set(todo.map((f) => f.id))
  const pendingQuestion = visible.find((q) => requiredLeft.has(q.id) && q.section !== section)
  // 機械学習を使わない問題か (学習のプロジェクトを書き出さないので, 要点の欄に書き出すボタンを出さない)
  const withoutMl = problem.uses_ml === false
  // 合うテンプレートの無い問題か (同じく書き出さない. 書いた課題の形を残して終える)
  const own = problem.own === true
  const exports = !withoutMl && !own
  // 合うテンプレートの無い課題を書き終えた人が, 選び直すと進める道
  const restart = problem.written ? restartOf(problem) : null
  // 問いのある段が, 課題の形を書いている間か (役割がまだ無いか, 合うテンプレートが無い)
  const roleOf = (question: Question) =>
    problem.questions.find((q) => q.id === `ml.parts.${localOf(question.id).part ?? 0}.role`)
  const shapingIn = (question: Question): boolean => {
    const role = roleOf(question)
    return question.section >= 5 && (role?.answered !== true || role.value === OWN_ROLE)
  }
  // 答えると, 合うテンプレートを選ぶのに使う問いか (テンプレートを選んだ後は使わない)
  const pickingIn = (question: Question): boolean =>
    PICK_ID.test(question.id) && roleOf(question)?.answered !== true
  // まだ答えていない最初の必須の問い (機械学習を使わない問題の要点の欄で, 残りへ案内する)
  const firstLeft = visible.find((q) => requiredLeft.has(q.id))
  const firstLeftTitle =
    problem.progress.sections.find((s) => s.number === firstLeft?.section)?.title ?? ''
  // 最初の直すところの問い (答え終えたときの案内の「直すところへ」)
  const firstErrorQuestion = shownFindings
    .filter((f) => f.level === 'error')
    .map((f) => findingQuestion(problem, f.id)?.id)
    .find((questionId) => questionId !== undefined)
  // 書き出せない理由 (ML-Quest の文) が, まだ答えていない問いの催促だけか. 直すところが無く,
  // 理由の文がまだ答えていない問いの確認の文を含むときだけ (型を書き出せないなど, 答えても
  // 消えない理由は隠さないため)
  const missingOnly = (text: string) =>
    errorCount === 0 && todo.some((f) => text.includes(f.message.replace(/。$/, '')))
  // 書き出す前に残る直すところのうち, まだ答えていない問いでないもの
  const openErrors = splitTodo(problem.questions, problem.open_errors).rest
  // 書き出す前の一覧のまだ答えていない問いの数 (書き出しに要る必須の問い. 要点と確認の欄と同じ数え方)
  const neededCount = problem.open_errors.length - openErrors.length
  const { answered } = problem.progress
  // 要点の進み具合と確認の欄の数 (書き出しに要る問いの残り. 同じ画面に違う数え方の数を出さないため)
  const { through, left: leftTotal } = answeredThrough(problem, choosingId)
  // 答えなくても書き出せる流れで問う任意の問いが残るか (書き出すダイアログで, 一覧に出さないと添える)
  const optionalLeft =
    !chained && problem.questions.some((q) => q.applies && !q.required && todoIds.has(q.id))
  // 要点の進み具合の文 (問題の一覧の行と同じ). 大きい字は括弧の前まで
  const progressText = nextSectionText(
    through,
    leftTotal,
    problem.progress.sections.length,
    answered > 0,
  )
  const [progressHead = '', progressParen] = progressText.split(' (')
  const progressRest = progressParen === undefined ? '' : `(${progressParen}`
  // たどり着いた節 (答え終えた節の次の節と, 今開いている節のうち後の方). それより後の節で, まだ答えて
  // いない問いに付いた「見直す」の確認は, 要点にも確認の欄にも出さない (まだ答えていない先の問いに
  // 気を取られないため). 答えた問いの「見直す」(答えどうしの食い違いなど) は先の節でも出す
  const reached = Math.max(through + 1, section)
  const ahead = (f: Finding) => {
    const target = f.level === 'warning' ? findingQuestion(problem, f.id) : undefined
    return target !== undefined && !target.answered && target.section > reached
  }
  // 見直すところ (要点の「見直す <数> 件」, ① の一覧, 書き出すダイアログの一覧で同じものを使う.
  // データからの確認も含める)
  const reviews = shownFindings.filter((f) => f.level === 'warning' && !ahead(f))
  const warningCount = reviews.length
  // 要点の欄で書き出すボタンの名前 (export の段が無いときの通知で指す). まだ書き出していなければ主な
  // ボタン (書き出している途中も押す前の名前で書く), 書き出し済みで新しければ「場所を選んで書き出す」
  // (主なボタンは次の段階へ移るだけのため), 書き出した後に答えか入力データが変わっていれば「書き出し直す」
  const exportButton = go
    ? go.writes
      ? EXPORT_AND_GO
      : go.choose
        ? '場所を選んで書き出す'
        : go.label
    : '学習のプロジェクトを書き出す'
  // 学習のプロジェクトの状態 (ML-Studio の下では書き出しの有無と新しさ, 単独では書き出せるか)
  const projectState = withoutMl
    ? '機械学習を使わない'
    : own
      ? '書き出さない'
      : chained
        ? '段ごとに書き出す'
        : go
          ? go.writes
            ? 'まだ書き出していない'
            : go.choose
              ? '書き出し済み'
              : '書き出し直す'
          : problem.exportable
            ? '書き出せる'
            : 'まだ書き出せない'
  // ③ の値を決める手伝いの元になる意思決定の問い (型と, 幅を渡せる項目があるときだけ)
  const decisionQuestion = visible.find((q) => {
    const value = q.value
    const type =
      q.id === 'action.decision' && value && typeof value === 'object' && 'type' in value
        ? (value as { type: unknown }).type
        : undefined
    return typeof type === 'string' && (info.data?.sensitivity_fields?.[type]?.length ?? 0) > 0
  })
  // ② に置く問い (全ての節. 書きかけが節を移っても消えないように置いて, 今の節だけを見せる)
  const adjustQuestions = visible.filter(adjustable)
  const adjustHere = adjustQuestions.filter((q) => q.section === section)
  // ② のデータの読み方. 入れた CSV ごとに「読み方を変える」を出す (そのままでは読めない CSV は,
  // 入れるときに ① で「読み方を決める」を開くので, ここは既定で読めた後に変えるとき)
  const readings = visible
    .filter((q) => isSource(q.id) && typeof q.value === 'string' && CSV_PATTERN.test(q.value))
    .map((question) => {
      const part = partOf(question.id)
      return {
        question,
        part,
        path: question.value as string,
        shaped: (part === null ? problem.shaped : problem.parts[part]?.shaped) === true,
      }
    })
  // ② のたたんだ行の要約. ② に見える任意の問いは今の節のものなので, 答えた問いは今の節の数を出し,
  // 他の節にもあれば全体の数を添える. データの読み方は節に依らず ② に出るので, 節の数に入れず
  // 「読み方を N 件決めた」と別に出す (開いたときに要約どおりの物が見えるように)
  const changedIn = (number: number | null) =>
    adjustQuestions.filter((q) => q.answered && (number === null || q.section === number)).length
  const changedHere = changedIn(section)
  const changedAll = changedIn(null)
  const shapedCount = readings.filter((r) => r.shaped).length
  const adjustSummary =
    [
      changedAll === 0
        ? null
        : `${changedHere === 0 ? 'この節は既定のまま' : `この節で ${changedHere} 項目を変えた`}${
            changedAll > changedHere ? ` (全体で ${changedAll} 項目)` : ''
          }`,
      shapedCount === 0 ? null : `読み方を ${shapedCount} 件決めた`,
    ]
      .filter((part) => part !== null)
      .join('、') || '既定のまま'
  // 段の欄 (段に分けた問題では ① の 5 の節の頭, 段が 1 つの問題では ② に置く)
  const partsPanel =
    problem.uses_ml === true ? (
      <PartsPanel
        problem={problem}
        selected={shownPart?.index ?? 0}
        onSelect={selectPart}
        onSaved={(view, removed) => {
          if (removed !== undefined) setRemovedParts((now) => [...now, removed])
          // 段の増減で問いの識別子が替わるので, まだ送っていない記録は捨てる (付け替えは
          // バックエンドが記録に対して行う)
          dropHere(null)
          // 段を足すと, 足した段の最初の問いが次に答える問いになる (段の欄は画面の下にあるので,
          // 動かさないと新しい問いが画面の外に出る). 消したときは動かさない
          // 段の分け方の案内から足したときは, 足した後にすることを書いた, その案内へ戻す. 案内から足して
          // いなくても, 次に答える問いが前の段のまま替わらなければ, 前の段の案内を見せる
          const pressed = addingFrom.current
          addingFrom.current = null
          const at = pressed ?? localOf(nextHere?.id ?? '').part ?? 0
          const support = view.parts[at]?.support
          const guided = support !== undefined && support !== null && splittable(support)
          if (removed !== undefined) advanceFrom(view, null)
          else
            advanceFrom(view, guided && pressed !== null ? null : (nextHere?.id ?? ''), {
              stay: guided ? `field-${supportId(at)}` : undefined,
            })
          store(view, '段を変えたので、')
          note(view, '段')
        }}
        onExport={(index) => setExporting(index)}
      />
    ) : null
  // 問いを 1 つ描く. ① の節の問いと ② の任意の問いで同じ形にする (list は同じ欄に並べる問い. adjust は
  // ② に置くか. ② の問いは次に答える問いより後でも畳まない)
  const questionBlock = (question: Question, index: number, list: Question[], adjust: boolean) => {
    const part = partOf(question.id)
    // 段の番号 (段の項目でない問いは, どの段を消しても欄を作り直さない)
    const at = localOf(question.id).part ?? -1
    const before = list
      .slice(0, index)
      .filter((q) => q.section === question.section)
      .at(-1)
    // 段に分けた問題では, 段の問いの頭に段の名前を出す
    const heading =
      part !== null && (before === undefined || partOf(before.id) !== part)
        ? problem.parts[part]
        : undefined
    const isNext = question.id === nextHere?.id
    // 段の成果物の問い (課題の部品の最初の問い) の頭に, 段の型の欄を出す. よくある課題の人が
    // 部品の問いに答えずに済むように, 機械学習を使うと答えた直後に置く. 選べる型の無い段 (合うテンプレートの無い
    // 段など) には出さない
    const typeIndex = localOf(question.id).part ?? 0
    const pairHere = /^ml\.parts\.\d+\.keeps$/.test(question.id) ? typePairs[typeIndex] : undefined
    const typePair = pairHere && pairHere.types.length > 0 ? pairHere : undefined
    // テンプレートの問いの前に, 課題の形の答えで学習のコードを書き出せるかを出す (形に答え終えた所で, 足りないものと
    // 次にすることが分かるように)
    const isRole = /^ml\.parts\.\d+\.role$/.test(question.id)
    const split = part === null ? undefined : problem.parts[part]
    const found = isRole ? (part === null ? problem : split)?.support : undefined
    const chosen = question.answered && !question.derived && question.value !== OWN_ROLE
    const support = supportShown(found, chosen) ? found : undefined
    // 作り方の問いの前に, 元にする公開のモデルと層を出す
    const isMethod = /^ml\.parts\.\d+\.method$/.test(question.id)
    const base = isMethod ? (split ?? problem).base : undefined
    const shapesQuestion = problem.questions.find((q) => q.id === `ml.parts.${typeIndex}.shapes`)
    const collapsed = question.section === section && collapsedOf(question)
    // 列に印を付けて選ぶ問いか (QuestionField が印の欄を出すときと同じ条件). 列が分からず
    // 名前を書く欄のときは, 「確定」で全ての名前をまとめて保存するので, 文の問いと
    // 同じく保存したら次へ移す
    const cands = candidatesOf(question.id)
    const pickable = columnNamesOf(part).filter(
      (name) => cands === undefined || cands.includes(name),
    )
    const checkable = question.kind === 'columns' && pickable.length > 0
    // ほかの段から受け取るものの問いか. 教師を作る段などは何も受け取らないのが本当の答えなので, 「答えない」の
    // 代わりに「何も受け取らない」と出す
    const receiving = question.kind === 'uses'
    // 段の見出しは, 段の問いが全て畳まれたときだけ隠す (答えた問いが見出し無しで
    // 前の段の下に並ばないように)
    const partFolded = list
      .filter((q) => q.section === question.section && partOf(q.id) === part)
      .every((q) => folded.has(q.id))
    return (
      <Fragment
        key={`${question.id}:${removedParts.filter((removed) => removed <= at).length}:${cleared[question.id] ?? 0}`}
      >
        {heading && (
          <h3
            hidden={question.section !== section || partFolded}
            className="mt-4 border-b border-line pb-1 text-sm font-medium text-accent-text"
          >
            「{partLabel(heading)}」の段
          </h3>
        )}
        {typePair && (
          <div hidden={question.section !== section}>
            <PartTypeCard
              problem={problem}
              index={typeIndex}
              pair={typePair}
              opened={typeOpened[`${id}:${typeIndex}`] === true}
              onOpen={() => setTypeOpened((now) => ({ ...now, [`${id}:${typeIndex}`]: true }))}
              onSaved={(view) => {
                // 初めて型を選ぶと, 型が答えを入れるので次に答える問いが替わる
                advanceFrom(view, typePair.state.value === null ? (nextHere?.id ?? '') : null)
                // 型を入れ直したら, 開いていた問いを閉じ直す
                setTypeOpened((now) => ({ ...now, [`${id}:${typeIndex}`]: false }))
                store(view, typeCause(problem, view))
                note(view, '型')
              }}
              onJump={(findingId) => {
                const target = findingQuestion(problem, findingId)
                if (target) jump(target.id)
              }}
            />
          </div>
        )}
        {base && (
          <div hidden={question.section !== section}>
            <BaseNote base={base} />
          </div>
        )}
        {support && (
          <div hidden={question.section !== section}>
            <SupportNote
              id={`field-${supportId(typeIndex)}`}
              support={support}
              shapesTitle={shapesQuestion?.title ?? ''}
              part={split && partLabel(split)}
              onParts={() => goParts(typeIndex)}
              onShapes={
                chained && shapesQuestion !== undefined ? () => jump(shapesQuestion.id) : undefined
              }
            />
          </div>
        )}
        <div
          hidden={
            question.section !== section ||
            (!adjust && folded.has(question.id)) ||
            typeClosed.has(question.id)
          }
          // 問いの中の入力に focus がある間は, その問いを畳まない (書きかけがあれば
          // focus が外れても畳まない. drafting を見る)
          onFocus={() => setTyping(`${id}:${question.id}`)}
          onBlur={(event) => {
            if (event.currentTarget.contains(event.relatedTarget)) return
            const key = `${id}:${question.id}`
            setTyping((now) => (now === key ? null : now))
          }}
          data-next-question={isNext || undefined}
          className={clsx(isNext && 'mt-3 rounded-lg border-l-4 border-accent pl-3')}
        >
          {isNext && (
            // 上の余白は前の答えの終わりが, 下の余白は問いの題と欄の初めが見える幅にする
            <p
              id={`n-${question.id}`}
              className="mt-3 scroll-mt-20 scroll-mb-[40vh] text-xs font-medium text-accent-text"
            >
              次に答える問い
            </p>
          )}
          {collapsed && (
            <button
              type="button"
              aria-expanded={false}
              aria-controls={`answer-${question.id}`}
              // 題と答えが続けて聞こえないように, 区切って読み上げる
              aria-label={`${question.title}、答え: ${answerSummary(question)}、開いて直す`}
              onClick={() => {
                // 開いた問いの入力へ移る (描いた後の effect で)
                jumping.current = { id: question.id, section }
                setExpanded((now) => ({ ...now, [`${id}:${question.id}`]: true }))
              }}
              className="@container mt-2 w-full rounded-md border border-line px-3 py-1.5 text-left text-sm hover:bg-surface-2"
            >
              {/* 行の幅が狭いときは, 1 段目に題, 2 段目に答えと「開いて直す」を置く (1 行に並べると, 問いの列が
                  狭い画面で答えが 1 字しか見えないため). 幅に余裕があるときだけ 1 行に並べる.
                  切れたところの全文は title で読めるようにする */}
              <span className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 @min-[30rem]:grid-cols-[minmax(0,50%)_minmax(0,1fr)_auto]">
                <span
                  title={question.title}
                  // 式の行は, 題の横に「開いて直す」を置き, 式をその下に出す
                  className={clsx(
                    'truncate text-ink-2 @min-[30rem]:col-span-1',
                    !question.examples && 'col-span-2',
                  )}
                >
                  {question.title}
                </span>
                {question.examples && typeof question.value === 'string' ? (
                  // 式は 1 行にまとめると読めないので, 行を分けたまま出す
                  <span className="order-last col-span-full min-w-0 font-mono text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {question.value}
                  </span>
                ) : (
                  <span title={answerSummary(question)} className="min-w-0 truncate">
                    {answerSummary(question)}
                  </span>
                )}
                <span className="text-xs text-accent-text">開いて直す</span>
              </span>
            </button>
          )}
          <div id={`answer-${question.id}`} hidden={collapsed}>
            <QuestionField
              question={question}
              unchecked={isUnchecked(problem)}
              problemId={id}
              nextId={isNext ? `n-${question.id}` : undefined}
              columns={columnNamesOf(part)}
              findings={shownFindings.filter(
                // 手元のデータの項目そのものと元の場所のエラーも, 手元のデータの欄に出す.
                // まだ答えていないことは問いの下に出さない (「必須」の印で分かるため)
                (f) => findingQuestion(problem, f.id)?.id === question.id,
              )}
              saving={
                savingId === question.id ||
                sending[`${id}:${question.id}`] !== undefined ||
                (isColumns(question.id) && columns.isPending) ||
                (isSource(question.id) &&
                  (pick.isPending || attach.isPending || detach.isPending || reshape.isPending))
              }
              suggestion={
                insight.isFetching
                  ? undefined
                  : insight.data?.suggestions.find((s) => s.id === question.id)
              }
              // グラフは行が 1 枚, 画像などの組は行が 1 組なので, 表の行と列の数を出さない
              // (枚数は graph, 組の数は pairs の欄に出す)
              overview={
                isSource(question.id) && typeof graphCountOf(part) !== 'number' && !pairsOf(part)
                  ? overviewOf(question.id)
                  : undefined
              }
              candidates={candidatesOf(question.id)}
              onAttach={
                isSource(question.id)
                  ? (path) => pick.mutate({ path, part, advance: isNext ? question.id : undefined })
                  : undefined
              }
              onDetach={isSource(question.id) ? () => detach.mutate(part) : undefined}
              graph={
                isSource(question.id) && typeof question.value === 'string'
                  ? graphOf(part, question.value)
                  : undefined
              }
              pairs={isSource(question.id) ? pairsOf(part) : undefined}
              arrays={isSource(question.id) ? arraysOf(part) : undefined}
              // 保存のエラーは問いごとの最後の結果から (送り直している間は出さない)
              error={
                sending[`${id}:${question.id}`] === undefined
                  ? (results[`${id}:${question.id}`]?.message ?? null)
                  : null
              }
              result={results[`${id}:${question.id}`]}
              // 4 の節の「何を決めますか」は, 3 の節の施策から選べる
              levers={
                question.id === 'action.what'
                  ? leverChoices(problem.questions.find((q) => q.id === 'decomposition')?.value)
                  : undefined
              }
              onAnswer={(value) => {
                // 次に答える問いで列に印を付けたら, 選び終えるまで次に答える問いのままにする.
                // 印を全て外したら, 1 つを選ぶ問いと同じく答えに合わせて移る
                if (checkable && (isNext || choosingId === question.id))
                  setChoosing(value === null ? null : `${id}:${question.id}`)
                setLastAnswered(`${id}:${question.id}`)
                answer.mutate({ problem: id, question: question.id, value, advance: isNext })
              }}
              onReadColumns={
                isColumns(question.id)
                  ? (path) =>
                      columns.mutate(
                        { path, part },
                        {
                          onSuccess: () => record(id, question.id, false),
                          onError: () => record(id, question.id, true),
                        },
                      )
                  : undefined
              }
              dataAttached={
                part === null
                  ? attached
                  : sources.some(
                      (q) =>
                        localOf(q.id).part === part &&
                        typeof q.value === 'string' &&
                        q.value !== '',
                    )
              }
            />
          </div>
          {isNext && question.ask && !question.answered && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
              <p id={`ask-${question.id}`} className="flex-1">
                {receiving
                  ? 'この段が何も受け取らないなら、「何も受け取らない」を押すと、次の問いへ進みます。'
                  : askText(shapingIn(question), pickingIn(question))}
              </p>
              <Button
                aria-describedby={`ask-${question.id}`}
                onClick={() => {
                  // 書きかけが残ると, 答えないことにした後も未保存のままになるので, 確認してから捨てる
                  if (drafting(question)) {
                    if (!window.confirm('書きかけを捨てて、次の問いへ進みますか。')) return
                    const key = draftKey(id, question.id)
                    dropDraft(key)
                    dropDraft(typedKey(key))
                    setCleared((now) => ({ ...now, [question.id]: (now[question.id] ?? 0) + 1 }))
                  }
                  // 次に答える問いへ入力の位置を移す (押したボタンが消えるため). 無ければ
                  // 節を終えたときの「先へ進む」へ
                  const after = focused(
                    visible,
                    pendingOf(visible, new Set(todo.map((f) => f.id)), question.id),
                    section,
                  ).next
                  jumping.current = after
                    ? { id: after.id, section }
                    : { id: 'section-forward', section }
                  decline(question.id)
                  setSaved(null)
                  setSkipNote(
                    `${receiving ? 'この段は何も受け取らないことにしました。' : `「${question.title}」は答えないことにしました。`}${after ? `次は「${after.title}」です。` : ''}`,
                  )
                }}
              >
                {receiving ? '何も受け取らない' : '答えない'}
              </Button>
            </div>
          )}
          {/* 空の欄だけだと, まだ答えていないように見えるため */}
          {receiving && question.ask && !question.answered && declined.has(question.id) && (
            <p className="mt-2 text-xs text-ink-2">
              この段は何も受け取らないことにしました。変えるときは、上の欄で選んで「確定」を押してください。
            </p>
          )}
          {isNext && choosingId === question.id && question.answered && (
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-ink-2">
              <p id={`choose-${question.id}`} className="flex-1">
                列は 2
                つ以上選べます。必要な列を選んだら「選び終えた」を押すと、次の問いへ進みます。
              </p>
              <Button
                aria-describedby={`choose-${question.id}`}
                disabled={savingId === question.id}
                onClick={() => {
                  // 次に答える問いへ入力の位置を移す (押したボタンが消えるため). 無ければ
                  // 節を終えたときの「先へ進む」へ
                  const rest = pendingOf(visible, new Set(todo.map((f) => f.id)))
                  rest.delete(question.id)
                  const after = focused(visible, rest, section).next
                  jumping.current = after
                    ? { id: after.id, section }
                    : { id: 'section-forward', section }
                  setChoosing(null)
                  setSaved(null)
                  setSkipNote(
                    `「${question.title}」を選び終えました。${after ? `次は「${after.title}」です。` : ''}`,
                  )
                }}
              >
                選び終えた
              </Button>
            </div>
          )}
          {isRole && <DerivedRole question={question} explained={support !== undefined} />}
          {isRole && <TemplateNotes notes={readyNotes(found, question.value)} />}
          {question.id === 'ml.parts.0.keeps' && !chained && (
            <ExtraMlRows problem={problem} onGo={() => goParts()} />
          )}
          {/* 段の分け方を上に出しているときは, 段を足す欄へのボタンを重ねない */}
          {isRole && question.answered && !(support && splittable(support)) && (
            <RoleParts onGo={() => goParts()} />
          )}
          {/^ml\.parts\.\d+\.target\.column$/.test(question.id) && (
            <TargetExtra
              extra={problem.questions.find(
                (q) => q.id === question.id.replace(/\.column$/, '.extra'),
              )}
              onJump={jump}
            />
          )}
        </div>
      </Fragment>
    )
  }
  return (
    <>
      <PageHeader
        breadcrumb={<Link to="/">{STAGE_NAMES.problem}</Link>}
        title={problem.name}
        subtitle="問いに答え、機械学習に任せる所を決める。"
      />
      <FailedNote failed={problem.failed ?? []} />
      {/* ① 決める欄. 幅が足りれば, 左の列に節の問い, 右の列 (20rem) に要点と確認を置く (要点が問いを
          押し下げず, 問いの続く間も右の列を使うため). 幅が足りなければ要点, 節の問い, 確認の順に縦に並べる.
          境目は画面の幅でなく, この並びの幅で決める (ML-Studio でチュートリアルの欄を開くと, 段階の画面が
          画面の幅より狭くなるため) */}
      <div className="@container">
        <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 @min-[38rem]:grid-cols-[minmax(0,1fr)_20rem] @min-[38rem]:grid-rows-[auto_1fr]">
          <div className="flex min-w-0 flex-col gap-4 @min-[38rem]:col-start-2 @min-[38rem]:row-start-1">
            <Card title="要点">
              {/* 進み具合, 確認, 学習のプロジェクトを同じ形の数字の枠で並べる (3 つを一目で読み比べられるように) */}
              <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-3">
                {/* 答えで問いが増えても下がらない節の単位で, 問題の一覧の行と同じ言い方で出す.
                  狭い枠で折り返さないよう, 大きい字は括弧の前までにし, 括弧の中は枠の下に小さく添える */}
                <StatTile label="進み具合" value={progressHead} hint={progressRest || undefined} />
                <StatTile
                  label="確認"
                  value={
                    isUnchecked(problem) ? (
                      <span className="text-label-warn-text">確認できません</span>
                    ) : errorCount > 0 ? (
                      <span className="text-label-fail-text">直す {errorCount} 件</span>
                    ) : warningCount > 0 ? (
                      <span className="text-label-warn-text">見直す {warningCount} 件</span>
                    ) : // 1 問も答えていないうちは, 確認した結果のように読める「食い違いなし」にしない
                    answered === 0 ? (
                      'まだ答えがありません'
                    ) : // 答えていない問いが残るうちは, 済んだと読める「直すところなし」にしない
                    todo.length > 0 ? (
                      '食い違いなし'
                    ) : (
                      '直すところなし'
                    )
                  }
                  hint={
                    errorCount > 0 && warningCount > 0 ? `見直す ${warningCount} 件` : undefined
                  }
                />
                <StatTile label="学習のプロジェクト" value={projectState} />
              </div>
              <p
                role="status"
                aria-live="polite"
                className="mt-2 text-[13px] text-ink-2 empty:hidden"
              >
                {requiredNote}
              </p>
              {!chained && exports && (
                <div className="mt-5 flex flex-wrap items-center gap-2">
                  {go ? (
                    <>
                      {/* ML-Studio の下では, 塗りの緑は次にすることの帯のボタンだけにする (緑を 2 つ並べないため) */}
                      <Button
                        icon={go.writes || go.choose ? ArrowRight : FolderOutput}
                        disabled={go.busy}
                        aria-describedby="export-reason"
                        onClick={go.run}
                      >
                        {go.label}
                      </Button>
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
                    </>
                  ) : (
                    <Button
                      variant="primary"
                      icon={FolderOutput}
                      // 押せないのはテンプレートを組めないときだけ (直すところは押した後に確かめる)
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
                </div>
              )}
              {chained && exports && (
                <p className="mt-4 text-[13px] text-ink-2">
                  段に分けた問題です。学習のプロジェクトは、5
                  の節の「段」の欄で段ごとに書き出します。
                </p>
              )}
              <p
                role="status"
                aria-live="polite"
                className="mt-2 text-[13px] text-warning-text empty:hidden"
              >
                {exportMissed === problem.id
                  ? chained
                    ? '書き出す段が見つかりませんでした。5 の節の「段」の欄で、書き出す段を選んでください。'
                    : // ボタンが押せない (テンプレートを組めない) ときは押すように促さず, 理由の文を案内する
                      problem.exportable
                      ? `書き出す段が見つかりませんでした。上の「${exportButton}」ボタンから書き出してください。`
                      : '書き出す段が見つかりませんでした。まだ書き出せない理由は、下の文で確認してください。'
                  : ''}
              </p>
              {!chained && !problem.exportable && exports && (
                <p id="export-reason" className="mt-3 text-[13px] text-ink-2">
                  {/* 理由が答えていない問いの催促だけなら, その文を並べず, 答えると分かることを出す */}
                  {!problem.export_error
                    ? '機械学習を使うと決めて答えがそろうと、書き出せます。'
                    : missingOnly(problem.export_error)
                      ? // 答えても消えない理由 (型を書き出せないなど) は, 催促が消えた後で ML-Quest が
                        // 返すので, 書き出せると約束しない
                        'まだ答えていない問いに答えると、書き出せるかが分かります。'
                      : withPeriod(problem.export_error)}
                  {problem.ready &&
                    '渡す値は「詳しく見る」の「後続の段階に渡す値」の欄で見られます。'}
                </p>
              )}
              {!chained && problem.exportable && problem.open_errors.length > 0 && (
                <p id="export-reason" className="mt-3 text-[13px] text-ink-2">
                  {/* 必須の問いが残らなければ, 任意の問いが残っても書き出す前の一覧と同じ文にする */}
                  {openErrors.length === 0
                    ? `まだ答えていない問いが ${neededCount} 問あります。`
                    : neededCount > 0
                      ? `直すところが ${openErrors.length} 件、まだ答えていない問いが ${neededCount} 問あります。`
                      : `直すところが ${openErrors.length} 件残っています。`}
                  書き出すときに一覧を見て、続けるかを選べます。
                </p>
              )}
              {!chained && go && problem.open_errors.length === 0 && (
                <p
                  id="export-reason"
                  className="mt-3 text-[13px] text-ink-2"
                  title={go.writes ? go.path : undefined}
                >
                  {go.writes
                    ? `押すと ${short(go.path)} に書き出します。書き出した後は${STAGE_NAMES[go.stage]}の段階へ移ります。`
                    : (go.stale ??
                      '書き出し済みです。後続の段階は、問題の記録から場所を読みます。')}
                </p>
              )}
              {!chained && problem.exportable && problem.environment && (
                <div className="mt-3">
                  <CarriedNote
                    environment={problem.environment}
                    written={!!problem.project?.path}
                  />
                </div>
              )}
              {goWrite.error && (
                <div className="mt-3">
                  <ErrorBox error={goWrite.error}>
                    <p className="mt-1 text-xs text-ink-2">
                      「場所を選んで書き出す」で、場所や上書きを選べます。
                    </p>
                  </ErrorBox>
                </div>
              )}
              {problem.finished && (
                <p className="mt-4 text-[15px]">
                  機械学習を使わないと決めて終えました。続けるときは、5
                  の「機械学習を使いますか」を変えます。
                </p>
              )}
              {/* 文の幅が狭くなるときは, ボタンを文の下に置く (文が細い列にならないように) */}
              {problem.written && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-[15px]">
                  <p className="flex-[1_1_16rem]">
                    課題の形を書き終えました。
                    {restart?.compose
                      ? `${restart.question.section} の節で「式で組み立てる」に選び直すと、使うものと式から${restart.compose.result}。今のままなら、書き出しません。`
                      : '学習のコードは書き出しません。'}
                  </p>
                  <Button icon={ArrowRight} onClick={goSummary}>
                    書いた課題の形を読む
                  </Button>
                </div>
              )}
              {/* 機械学習を使わない問題と合うテンプレートの無い問題は, まだ終えていなければ, 書き出すボタンの代わりに
                残りへ案内する (答え終えたときの案内と同じ形) */}
              {((withoutMl && !problem.finished) || (own && !problem.written)) && (
                <div className="mt-4 flex flex-wrap items-center gap-2 text-[15px]">
                  <p className="flex-[1_1_16rem]">
                    {withoutMl
                      ? '機械学習を使わないと決めました。'
                      : `${
                          // 段に分けた問題では, 理由は段ごとに違うので段の並びに任せる
                          problem.parts.length > 0 ? '' : `${noCodeCause(problem.support)}、`
                        }学習のコードは書き出さず、課題の形を書き残します。`}
                    {firstLeft
                      ? `${
                          firstLeft.section === section
                            ? 'この節に、まだ答えていない問いがあります。'
                            : `${firstLeft.section} の「${firstLeftTitle}」の節に、まだ答えていない問いがあります。`
                        }答えると、${STAGE_NAMES.problem}を終えられます。`
                      : isUnchecked(problem)
                        ? `直すところを確認できないので、${STAGE_NAMES.problem}を終えられません。画面の上の案内を見て、答えを直してください。`
                        : errorCount > 0
                          ? `直すところが ${errorCount} 件残っています。直すと、${STAGE_NAMES.problem}を終えられます。${
                              firstErrorQuestion === undefined
                                ? '直すところは、確認の欄の一覧から開けます。'
                                : ''
                            }`
                          : // 答えていない問いが今は出ない問いにだけ付いているときなど (直すところの数にも入らない)
                            `確認の欄に残っている項目を見直すと、${STAGE_NAMES.problem}を終えられます。`}
                  </p>
                  {/* 節の下の答え終えたときの案内と同じ画面に並ぶので, ボタンの名前を分ける */}
                  {firstLeft ? (
                    <Button icon={ArrowRight} onClick={() => jump(firstLeft.id)}>
                      答えていない問いへ
                    </Button>
                  ) : (
                    errorCount > 0 &&
                    firstErrorQuestion !== undefined && (
                      <Button icon={ArrowRight} onClick={() => jump(firstErrorQuestion)}>
                        直すところを開く
                      </Button>
                    )
                  )}
                </div>
              )}
            </Card>
            {formatVersion !== undefined &&
              problem.file_version !== null &&
              problem.file_version < formatVersion && (
                <p
                  role="note"
                  className="rounded-lg border border-line bg-surface-2 px-4 py-2 text-xs"
                >
                  {`バージョン ${problem.file_version} のファイルを、今のバージョン ${formatVersion} に移して開きました。`}
                  {`次に変えると、バージョン ${formatVersion} で書きます。`}
                </p>
              )}
          </div>
          {/* 節の一覧を左に並べるかも, 節の問いの列の幅で決める (2 列にして狭くなった列で, 問いが細くならないように) */}
          <div className="@container/main min-w-0 @min-[38rem]:col-start-1 @min-[38rem]:row-span-2 @min-[38rem]:row-start-1">
            {/* 狭い幅でも 1 列の幅を画面に収める (既定の列は中身の幅まで広がり, ページの横幅を広げるため) */}
            <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 @min-[36rem]/main:grid-cols-[15rem_minmax(0,1fr)]">
              <SectionList
                problem={problem}
                findings={allFindings}
                pending={todoIds}
                declined={declined}
                current={section}
                onSelect={select}
              />
              <Card
                title={`${section}. ${title}`}
                // 見出しは節で変わるので, 区域の名前は変わらない「節の問い」にする
                name="節の問い"
                actions={
                  <div className="flex gap-2">
                    <Button
                      disabled={!previousSection}
                      onClick={() => previousSection && select(previousSection.number)}
                    >
                      前の節
                    </Button>
                    <Button
                      disabled={!nextSection}
                      onClick={() => nextSection && select(nextSection.number)}
                    >
                      次の節
                    </Button>
                  </div>
                }
              >
                {columns.error && <ErrorBox error={columns.error} />}
                {pick.error && <ErrorBox error={pick.error} />}
                {detach.error && <ErrorBox error={detach.error} />}
                {insight.isFetching && (
                  <p role="status" className="mb-2 text-xs text-ink-3">
                    入れたデータから答えの候補を出しています…
                  </p>
                )}
                {here.length === 0 && (
                  <p className="text-sm text-ink-3">
                    {problem.uses_ml === false
                      ? '機械学習を使わないので、この節の問いはありません。'
                      : problem.uses_ml === null
                        ? '5 の「機械学習を使いますか」に答えると、この節の問いが出ます。'
                        : '今の答えでは、この節で答える問いはありません。'}
                  </p>
                )}
                {/* 段に分けた問題では, 段ごとの書き出すボタンが主な操作なので段の欄を ① に出す. 段が 1 つの
                  問題では ② に置く (段を足さなくても書き出せるため) */}
                {section === 5 && chained && partsPanel}
                {/* 書きかけが節を移っても消えないように, 全ての節の問いを置いて今の節だけを見せる */}
                {visible
                  .filter((q) => !adjustable(q))
                  .map((question, index, list) => questionBlock(question, index, list, false))}
                {/* ② に置いた任意の問いの数と, ② を開くボタン (① だけを見る人が, 他にも答えられる問いが
                  あると分かるように) */}
                {adjustHere.length > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 text-sm text-ink-2">
                    <p className="flex-1">
                      {`この節には任意の問いが ${adjustHere.length} 問あります。答えなくてもかまいません。下の「調整する」の欄で答えられます。`}
                    </p>
                    <Button
                      onClick={() =>
                        withPane('adjust', () =>
                          document
                            .getElementById('adjust-questions')
                            ?.scrollIntoView({ block: 'start' }),
                        )
                      }
                    >
                      任意の問いを開く
                    </Button>
                  </div>
                )}
                {/* 畳んだ問いの数と全て出すボタンは, 次に答える問いが替わっても消えないよう, 節の問いの
                  後に 1 つだけ置く (キーボードで答えたときに focus が外れないように) */}
                {folded.size > 0 && (
                  <div className="mt-4 flex flex-wrap items-center gap-2 rounded-lg border border-dashed border-line px-3 py-2 text-sm text-ink-2">
                    <p className="flex-1">
                      {`この節には、ほかに ${folded.size} 問あります。「次に答える問い」に答えると、順に出ます。`}
                    </p>
                    <Button
                      variant="ghost"
                      onClick={() => setRevealed((now) => ({ ...now, [`${id}:${section}`]: true }))}
                    >
                      この節の問いを全て出す
                    </Button>
                  </div>
                )}
                {here.length > 0 && !todoHere && nextSection && (
                  <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-sm">
                    <p className="flex-1 text-ink-2">
                      {`この節の問いは全て済みました。${errorsHere > 0 ? `直すところが ${errorsHere} 件残っています。` : ''}次は「${nextSection.title}」の節です。`}
                    </p>
                    <Button
                      id="field-section-forward"
                      icon={ArrowRight}
                      onClick={() => select(nextSection.number)}
                    >
                      先へ進む
                    </Button>
                  </div>
                )}
                {here.length > 0 && !todoHere && !nextSection && (
                  <FinishNote
                    problem={problem}
                    pending={
                      pendingQuestion
                        ? {
                            id: pendingQuestion.id,
                            section: pendingQuestion.section,
                            title:
                              problem.progress.sections.find(
                                (s) => s.number === pendingQuestion.section,
                              )?.title ?? '',
                          }
                        : null
                    }
                    errorCount={errorCount}
                    openErrorCount={openErrors.length}
                    firstError={firstErrorQuestion ?? null}
                    go={go}
                    onJump={jump}
                    onSection={select}
                    onSupport={goSupport}
                    onExport={(index) => {
                      // ダイアログで書き出すので, 主なボタンで出たエラーは消す
                      goWrite.reset()
                      setExporting(index)
                    }}
                  />
                )}
                <p role="status" aria-live="polite" className="mt-2 text-xs text-ink-3">
                  {skipNote ||
                    (saved?.title && !answer.isPending && !columns.isPending
                      ? `「${saved.title}」を保存しました。${saved.next ? `次は「${saved.next}」です。` : ''}`
                      : '')}
                </p>
                <RereadNote
                  reading={reread.isPending && reread.variables.problem === id}
                  changes={rereadChanges?.problem === id ? rereadChanges.list : null}
                  error={reread.variables?.problem === id ? (reread.error?.message ?? null) : null}
                  stale={(problem.reread ?? []).length > 0}
                  onRead={() => {
                    failed.current.clear()
                    readAgain(problem)
                  }}
                  onClose={() => setRereadChanges(null)}
                />
                <p role="status" aria-live="polite" className="mt-1 text-xs text-warning-text">
                  {reloaded
                    ? '問題のファイルが他の段階で書き換えられたので、読み込み直しました。'
                    : ''}
                </p>
              </Card>
            </div>
          </div>
          {/* 確認のエラーは ① に置く (直すところは段階を済みにさせず, 次にすることのバーの「直すところを
            直す」もここを指すため). 注意と参考は段階を止めないので ③ に分ける */}
          {/* 2 列のときは, 問いを下へ送る間も確認のカードを右の列の上に残す (右の列が空にならないように.
            高さの上限は節の一覧とそろえる) */}
          <div className="flex min-w-0 flex-col gap-6 text-[15px] @min-[38rem]:sticky @min-[38rem]:top-0 @min-[38rem]:col-start-2 @min-[38rem]:row-start-2 @min-[38rem]:max-h-[calc(100vh-8rem)] @min-[38rem]:self-start @min-[38rem]:overflow-auto">
            <FindingsCard
              problem={problem}
              all={allFindings.filter((f) => !ahead(f))}
              pending={todoIds}
              left={leftTotal}
              nextIn={(number) => focused(visible, todoIds, number).next}
              onJump={jump}
              onOpenNotes={goNotes}
            />
          </div>
        </div>
      </div>
      <div className="mt-6 flex flex-col gap-6">
        {/* ② 調整する欄. たたんだ行に, 答えた任意の問いと読み方を決めたデータの数を出す */}
        <div ref={adjustRef} className="flex flex-col">
          <Fold
            key={`${id}:${adjustCount}`}
            title="調整する"
            summary={adjustSummary}
            defaultOpen={adjustCount > 0}
          >
            <div className="flex flex-col gap-6 text-[15px]">
              <section aria-labelledby="adjust-questions" className="flex flex-col">
                <h3 id="adjust-questions" className="text-[15px] font-bold">
                  {`${section}. ${title}の任意の問い`}
                </h3>
                <p className="mt-1 text-[13px] text-ink-2">
                  {own
                    ? '答えなくても、問題の設定を終えられる問いです。答えると、書いた課題の形に加わります。'
                    : '答えなくても書き出せる問いです。答えると、後の段階の既定の値が変わります。'}
                </p>
                {adjustHere.length === 0 && (
                  <p className="mt-2 text-sm text-ink-3">この節には、任意の問いはありません。</p>
                )}
                {adjustQuestions.map((question, index, list) =>
                  questionBlock(question, index, list, true),
                )}
              </section>
              {readings.length > 0 && (
                <section aria-labelledby="adjust-readings" className="flex flex-col gap-2">
                  <h3 id="adjust-readings" className="text-[15px] font-bold">
                    データの読み方
                  </h3>
                  <p className="text-[13px] text-ink-2">
                    入れた CSV の列の名前の行、使う列、作る列などを変えられます。
                  </p>
                  <ul className="flex flex-col gap-2">
                    {readings.map(({ question, part, path, shaped }) => (
                      <li key={question.id} className="flex flex-col gap-1">
                        <div className="flex flex-wrap items-center gap-2 text-sm">
                          {/* ファイルの名前だけを出し, 全体のパスは title と下の「場所」に置く */}
                          <span className="break-all" title={path}>
                            {part === null
                              ? fileName(path)
                              : `「${problem.parts[part] ? partLabel(problem.parts[part]) : `${part + 1} 段目`}」の段: ${fileName(path)}`}
                          </span>
                          <Badge tone="todo" mark={false}>
                            {shaped ? '読み方を決めた' : '既定の読み方'}
                          </Badge>
                          <Button
                            disabled={reshape.isPending || attach.isPending}
                            onClick={() => reshape.mutate({ path, part })}
                          >
                            読み方を変える
                          </Button>
                        </div>
                        <PlaceDetails path={path} />
                      </li>
                    ))}
                  </ul>
                  {reshape.error && <ErrorBox error={reshape.error} />}
                </section>
              )}
              {!chained && partsPanel}
              <div className="flex flex-col gap-2">
                <h3 className="text-[15px] font-bold">この問題</h3>
                <p className="text-ink-2">更新 {formatTime(problem.updated_at)}</p>
                <div className="flex flex-wrap gap-2">
                  <Button icon={Pencil} onClick={() => setRenaming(problem.name)}>
                    名前を変える
                  </Button>
                  <a
                    href={api.downloadUrl(id)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface-2 px-3 text-[15px] font-medium hover:bg-line/40"
                  >
                    <Download className="size-4" aria-hidden />
                    problem.yaml
                  </a>
                  {/* たまにしか使わない取り消せない操作なので, 「…」のメニューに入れる */}
                  <MoreMenu
                    actions={[
                      {
                        label: 'この問題を消す',
                        danger: true,
                        disabled: remove.isPending,
                        onSelect: () =>
                          window.confirm(`「${problem.name}」を消しますか。`) && remove.mutate(),
                      },
                    ]}
                  />
                </div>
                {/* 「…」のメニューは閉じた後なので, 消せなかった理由はここに出す */}
                {remove.error && <ErrorBox error={remove.error} />}
                {renaming !== null && (
                  <form
                    className="flex flex-wrap items-center gap-2"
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
                      className="h-8 w-full rounded-lg border border-line bg-surface px-2 text-sm"
                    />
                    <Button type="submit" disabled={!renaming.trim() || rename.isPending}>
                      変える
                    </Button>
                    <Button variant="ghost" onClick={closeRename}>
                      やめる
                    </Button>
                    {rename.error && <ErrorBox error={rename.error} />}
                  </form>
                )}
              </div>
            </div>
          </Fold>
        </div>
        {/* ③ 詳しく見る欄. 次にすることのバーが段だけを指して (?handoff=<段>) 開いたときは,
          受け渡しの欄を見せるために開いて始める */}
        <div ref={detailsRef} className="flex flex-col">
          <Fold
            key={`${id}:${detailsKey}:${detailsCount}`}
            title="詳しく見る"
            defaultOpen={handoffOnly || detailsCount > 0}
          >
            <div className="flex flex-col gap-6 text-[15px]">
              {/* ① の「注意と参考を開く」で focus を移す先 */}
              <div id="notes-pane" tabIndex={-1} className="rounded-xl focus:outline-none">
                <FindingsCard
                  notes
                  problem={problem}
                  all={allFindings.filter((f) => !ahead(f))}
                  pending={todoIds}
                  left={0}
                  nextIn={(number) => focused(visible, todoIds, number).next}
                  onJump={jump}
                />
              </div>
              {decisionQuestion && (
                <Card title="値を決める手伝い">
                  <p className="text-[13px] text-ink-2">
                    {`${decisionQuestion.section} の節の「${decisionQuestion.title}」で保存した値に幅を書き、値を変えたときに結論が変わるかを確かめます。`}
                  </p>
                  <SensitivityPanel
                    problemId={id}
                    question={decisionQuestion}
                    fields={info.data?.sensitivity_fields}
                  />
                </Card>
              )}
              <RequiresCard requires={problem.requires} />
              {/* 要点の「書いた課題の形を読む」で focus を移す先 */}
              <div id="summary-pane" tabIndex={-1} className="rounded-xl focus:outline-none">
                <Card
                  title={own ? '書いた課題の形' : '課題から行動までの筋道'}
                  actions={
                    problem.summary.length > 0 && <CopySummary sentences={problem.summary} />
                  }
                >
                  {problem.summary.length === 0 ? (
                    <p className="text-sm text-ink-3">答えると、ここに筋道がまとまります。</p>
                  ) : (
                    <>
                      <ul
                        id="summary-list"
                        aria-label="筋道"
                        className="flex list-disc flex-col gap-1 pl-5 text-sm"
                      >
                        {(pathOpen || own
                          ? problem.summary
                          : problem.summary.slice(0, PATH_HEAD)
                        ).map((sentence) => (
                          <li key={sentence} className="whitespace-pre-line">
                            {sentence}
                          </li>
                        ))}
                      </ul>
                      {/* 合うテンプレートの無い課題では, 書いた形そのものが残るものなので, 初めから全て出す */}
                      {!own && problem.summary.length > PATH_HEAD && (
                        <Button
                          variant="ghost"
                          className="mt-2"
                          aria-expanded={pathOpen}
                          aria-controls="summary-list"
                          onClick={() => setPathOpenFor(pathOpen ? null : id)}
                        >
                          {pathOpen ? '閉じる' : `全てを見る (${problem.summary.length} 件)`}
                        </Button>
                      )}
                    </>
                  )}
                </Card>
              </div>
              {shownPart ? (
                <div className="flex flex-col gap-2">
                  {/* 受け渡しは段ごと. 見る段を選び, 段の問いの識別子は段の場所に戻して移る */}
                  <div
                    role="group"
                    aria-label="受け渡しを見る段"
                    className="flex flex-wrap gap-1.5"
                  >
                    {problem.parts.map((part) => (
                      <Button
                        key={part.index}
                        aria-pressed={part.index === shownPart.index}
                        className={clsx(
                          part.index === shownPart.index &&
                            'border-accent bg-accent-soft text-accent-text',
                        )}
                        onClick={() => selectPart(part.index)}
                      >
                        {partLabel(part)}
                      </Button>
                    ))}
                  </div>
                  <HandoffCard
                    problem={partProblem(problem, shownPart)}
                    splits={info.data?.splits}
                    onJump={(questionId) => jump(partKey(shownPart.index, questionId))}
                  />
                </div>
              ) : (
                <HandoffCard problem={problem} splits={info.data?.splits} onJump={jump} />
              )}
            </div>
          </Fold>
        </div>
      </div>
      {graphing && (
        <GraphDialog
          key={`${graphing.path}:${graphing.part}`}
          fileName={fileName(graphing.path)}
          tables={graphing.tables}
          current={graphing.current}
          reason={graphing.reason}
          busy={attach.isPending}
          error={attach.error}
          onClose={() => {
            setGraphing(null)
            attach.reset()
          }}
          onSubmit={(options) =>
            attach.mutate({ path: graphing.path, part: graphing.part, options })
          }
        />
      )}
      {shaping && (
        <ShapeDialog
          // 開き直すたびに案から選び直す
          key={`${shaping.path}:${shaping.part}`}
          fileName={shaping.path.split(/[\\/]/).at(-1) ?? shaping.path}
          shape={shaping.shape}
          current={shaping.current}
          fromPart={fromPartName(problem, shaping.fromPart)}
          changing={shaping.changing}
          reason={shaping.reason}
          busy={attach.isPending}
          error={attach.error}
          onClose={() => {
            setShaping(null)
            attach.reset()
          }}
          onSubmit={(options) => attach.mutate({ path: shaping.path, part: shaping.part, options })}
        />
      )}
      {exporting !== false &&
        (typeof exporting === 'number' && problem.parts[exporting] ? (
          <ProjectDialog
            problem={partProblem(problem, problem.parts[exporting])}
            part={exporting}
            onClose={() => setExporting(false)}
            onWritten={() => setExportMissed(null)}
          />
        ) : (
          <ProjectDialog
            problem={problem}
            onClose={() => setExporting(false)}
            onWritten={() => setExportMissed(null)}
            optionalLeft={optionalLeft}
            reviews={reviews}
          />
        ))}
    </>
  )
}
