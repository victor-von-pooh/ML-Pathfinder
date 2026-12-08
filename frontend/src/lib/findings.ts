import type { Finding, Question } from '../api/types'

/**
 * まだ答えていない問いへの確認か. 答えの無い問いに付いたエラー (ML-Quest の「〜に答えてください」など)
 * は, 直すところでなく残りの問いとして出す (答えていないだけのユーザーに, 最初から赤いエラーを並べないため).
 * 問いそのものに付いた確認だけを見る (手元のデータの項目の形のエラーなど, 別の場所の確認は直すところのまま)
 */
export function isTodo(questions: Question[], finding: Finding): boolean {
  if (finding.level !== 'error') return false
  const question = questions.find((q) => q.id === finding.id)
  return question !== undefined && question.applies && !question.answered
}

/** 確認を, まだ答えていない問い (todo) とそれ以外 (rest) に分ける */
export function splitTodo(
  questions: Question[],
  findings: Finding[],
): { todo: Finding[]; rest: Finding[] } {
  const todo: Finding[] = []
  const rest: Finding[] = []
  for (const finding of findings) (isTodo(questions, finding) ? todo : rest).push(finding)
  return { todo, rest }
}

/** まだ答えていない問いのうち, 問いの並びで最初のもの (無ければ undefined) */
export function nextTodo(questions: Question[], todo: Finding[]): Question | undefined {
  const ids = new Set(todo.map((f) => f.id))
  return questions.find((q) => ids.has(q.id))
}
