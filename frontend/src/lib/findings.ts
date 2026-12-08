import type { Finding, Question } from '../api/types'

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

/** まだ答えていない問いのうち, 問いの並びで最初のもの (無ければ undefined) */
export function nextTodo(questions: Question[], todo: Finding[]): Question | undefined {
  const ids = new Set(todo.map((f) => f.id))
  return questions.find((q) => ids.has(q.id))
}
