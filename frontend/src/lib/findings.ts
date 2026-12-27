import type { Finding, Problem, Question } from '../api/types'
import { localOf, partKey } from './parts'

/** 確認の一覧を作れなかったか (空の一覧を「直すところが無い」と出さないため) */
export function isUnchecked(problem: Pick<Problem, 'failed'>): boolean {
  return (problem.failed ?? []).some((item) => item.key === 'findings')
}

/**
 * 確認の場所の問い. 手元のデータの項目そのもの (data) と元の場所 (data.origin) の確認は,
 * それを直す欄の 5 の「手元のデータはどこにありますか」(data.source) の問い
 */
export function findingQuestion(
  problem: Pick<Problem, 'questions'>,
  id: string,
): Question | undefined {
  const { part, local } = localOf(id)
  const target =
    local === 'data' || local === 'data.origin'
      ? part === null
        ? 'data.source'
        : partKey(part, 'data.source')
      : id
  return problem.questions.find((q) => q.id === target)
}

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
 * 次に答える問いとして先に入れる手元のデータの欄かを決める関数を返す. データの分析の段階が要らない
 * 問題 (問題の応答の data_needed. 段に分けた問題ではその段の値) では, データの欄を先にしない. ML-Studio
 * の「次にすること」も, そのときはデータを指さないため (バーと画面の「次は」が違う問いを指さないように).
 * 値の無い古いバックエンドでは, 今までどおり先にする
 */
export function sourceFirst(
  problem: Pick<Problem, 'data_needed' | 'parts'>,
): (id: string) => boolean {
  return (id) => {
    const { part, local } = localOf(id)
    if (local !== 'data.source') return false
    const needed = part === null ? problem.data_needed : problem.parts[part]?.data_needed
    return needed !== false
  }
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
 * 流れで問う任意の問いなど. 画面の pendingOf) の数と, 次に答える問い. 数は全ての段の合計. 次に答える
 * 問いは, 書き出しに要る問い (必須の問いと, 印を付けている途中の列を選ぶ問い. 節の一覧の「残り」と同じ)
 * が残る最初の節で, nextIn (節の画面と同じ求め方. 開いている段の問いと, 先に入れる手元のデータの欄を
 * 先にする) から求める. 前の節に流れで問う任意の問いが残っていても, そちらは指さない. 右の確認の欄が,
 * 要点の進み具合, 書き出すダイアログの一覧, ML-Studio の「次にすること」と同じ節を指すようにするため.
 * 書き出しに要る問いが残らなければ, 流れで問う問いが残る最初の節で求める (節の一覧の「任意」と同じ節)
 */
export function pendingSummary(
  questions: Question[],
  pending: Set<string>,
  nextIn: (section: number) => Question | undefined,
): { count: number; next: Question | undefined } {
  const left = questions.filter((q) => q.applies && pending.has(q.id))
  const needed = left.filter((q) => q.required || q.answered)
  const first = (needed.length > 0 ? needed : left).reduce<Question | undefined>(
    (low, q) => (low === undefined || q.section < low.section ? q : low),
    undefined,
  )
  const next = first && (nextIn(first.section) ?? first)
  return { count: left.length, next }
}

/**
 * 見直すところの問いが, 後の段階のどの文に使われるか (使われなければ null). 書き出す前に, 答えると
 * 何が良くなるかを確認の欄に添えるため. 問題の言葉 (action.terms) は ML-Quest の handoff.py の
 * terms_of で推論パッケージに渡り, ML-Provide が結論の文 (briefs.py の decision_headline と
 * conclusion.ts の conclusionNote) に使う. 行動の言い方は数え方と両方あるときだけ使われる
 */
export function laterUse(id: string): string | null {
  const key = /(?:^|\.)action\.terms\.(action|unit|loss_unit)$/.exec(id)?.[1]
  if (key === 'action')
    return '推論の結論の文に使います。数え方と合わせて答えると、「80 人のうち 20 人に連絡する」のように、誰に何をするかが結論に出ます。'
  if (key === 'unit')
    return '推論の結論の文に使います。「80 件のうち 20 件」の「件」が、この数え方になります。'
  if (key === 'loss_unit')
    return '推論の結論の文に使います。結論の下に出る費用や見込みの損得に、この単位が付きます。'
  return null
}
