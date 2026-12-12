import type { Finding, Question } from '../api/types'
import { localOf } from './parts'

/**
 * まだ答えていない問いへの確認か. 今の答えで問う必須の問いのうち, 答えが空のものに付いたエラー
 * (ML-Quest の「〜に答えてください」など) は, 直すところでなく残りの問いとして出す (答えていないだけの
 * ユーザーに, 最初から赤いエラーを並べないため). 任意の問いに条件付きで付くエラー (意思決定に要る当たりの
 * クラスなど) は, 理由を出すために直すところのまま. 問いでない場所の確認 (手元のデータで項目の形が
 * 合わないなど) も直すところのまま
 */
export function isTodo(questions: Question[], finding: Finding): boolean {
  if (finding.level !== 'error') return false
  const question = questions.find((q) => q.id === finding.id)
  return question !== undefined && question.required && question.applies && !question.answered
}

/** 確認を, まだ答えていない問い (todo) とそれ以外 (rest) に分ける */
export function splitTodo(
  questions: Question[],
  findings: Finding[],
): { todo: Finding[]; rest: Finding[] } {
  // まだ答えていない問いは問いの数で数えるので, 1 つの問いに 1 つだけ残す (答えの無い必須の問いに
  // ML-Quest が付けるのは答えの催促なので, 2 つ目を落としても理由は失われない)
  const todo: Finding[] = []
  const rest: Finding[] = []
  for (const finding of findings) {
    if (!isTodo(questions, finding)) rest.push(finding)
    else if (!todo.some((f) => f.id === finding.id)) todo.push(finding)
  }
  return { todo, rest }
}

/**
 * 節の中で, 次に答える問いと, まだ答えていない最初の必須の問い (first) を求める. 次に答える問いは
 * first だが, それより前にまだ入れていない手元のデータの欄があれば, そちらを先にする (任意だが, 入れると
 * 後の問いの候補が出るため). 必須の問いが残っていなければ, データの欄も次に答える問いにしない
 * (データが要らない作り方で, 節を終えられなくならないように)
 */
export function nextInSection(
  questions: Question[],
  todoIds: Set<string>,
  section: number,
  isSource: (id: string) => boolean,
): { questions: Question[]; first: Question | undefined; next: Question | undefined } {
  const inSection = questions.filter((q) => q.section === section)
  const first = inSection.find((q) => todoIds.has(q.id))
  const source = first
    ? inSection
        .slice(0, inSection.indexOf(first))
        .find((q) => isSource(q.id) && q.applies && !q.answered)
    : undefined
  return { questions: inSection, first, next: source ?? first }
}

/**
 * 段を選んで開いたときの, 節の次に答える問い (nextInSection の結果). 段に分けた問題を検索の引数
 * handoff で段を選んで開いたときは, その段の問いと段に関係のない問いから先に選ぶ (ML-Studio の
 * 「次にすること」がその段を指すため). その段の問いが節に残っていなければ, 他の段の問いから選ぶ
 * (他の段の必須の問いが残るのに, 次に答える問いが消えて, 何に答えればよいか分からなくならないように).
 * part が null (引数が無いときと段が 1 つの問題) なら, 全ての問いから選ぶ
 */
export function nextInPart(
  questions: Question[],
  todoIds: Set<string>,
  section: number,
  isSource: (id: string) => boolean,
  part: number | null,
): ReturnType<typeof nextInSection> {
  const own =
    part === null ? questions : questions.filter((q) => [null, part].includes(localOf(q.id).part))
  const found = nextInSection(own, todoIds, section, isSource)
  return found.first || part === null ? found : nextInSection(questions, todoIds, section, isSource)
}

/**
 * 次に答える問いの候補 (pending. 答えていない必須の問いと, 答えておらず「答えない」も選んでいない
 * 流れで問う任意の問いなど. 画面の pendingOf) の数と, 最初の節で次に答える問い. 右の確認の欄が, 節の
 * 一覧と ML-Studio の「次にすること」と同じ問いを数えて指すようにするため (必須の問いだけを数えると,
 * 流れで問う問いが残る節を飛ばして次の節を指してしまう). 数は全ての段の合計. 次に答える問いは, 候補が
 * 残る最初の節で nextIn (節の画面と同じ求め方. 開いている段の問いと, 先に入れる手元のデータの欄を
 * 先にする) から求める
 */
export function pendingSummary(
  questions: Question[],
  pending: Set<string>,
  nextIn: (section: number) => Question | undefined,
): { count: number; next: Question | undefined } {
  const left = questions.filter((q) => q.applies && pending.has(q.id))
  const first = left.reduce<Question | undefined>(
    (low, q) => (low === undefined || q.section < low.section ? q : low),
    undefined,
  )
  const next = first && (nextIn(first.section) ?? first)
  return { count: left.length, next }
}

/**
 * 1 の節から順に答え終えた最後の節 (through) と, 次の節に残る問いの数 (left) を求める. 止まる節は 2 つ.
 * 必須の問いに答えた数が足りない節と, 次に答える問いの候補 (pending) が今の答えでまだ残っている節. 問いの無い節は
 * 終えたとみなす. 一覧の進み具合 (backend の answered_through) と同じ数え方で, 同じ固定のテストデータ
 * (test/throughCases.json) で確かめる. 残る問いの数は, 節の一覧の「残り」と同じく, 必須の問いの足りない
 * 数と候補の数のうち大きい方. 全ての節を終えていれば 0
 */
export function throughOf(
  sections: { number: number; answered: number; required: number }[],
  questions: Pick<Question, 'id' | 'section' | 'applies'>[],
  pending: Set<string>,
): { through: number; left: number } {
  const waiting: Record<number, number> = {}
  for (const q of questions) {
    if (q.applies && pending.has(q.id)) waiting[q.section] = (waiting[q.section] ?? 0) + 1
  }
  let through = 0
  for (const section of sections) {
    const missing = section.required - section.answered
    const rest = waiting[section.number] ?? 0
    if (missing > 0 || rest > 0) return { through, left: Math.max(missing, rest) }
    through = section.number
  }
  return { through, left: 0 }
}
