import type { Problem } from '../api/types'

/**
 * 作る課題か知る課題か (行動を決めない課題. 種類を答えていない問題は, 何かを決める課題として扱う)
 */
export function buildsOrLearns(problem: Problem): boolean {
  const kind = problem.questions.find((q) => q.id === 'issue.kind')?.value
  return kind === 'build' || kind === 'learn'
}

/**
 * 行動の損得を聞く問題か. モデルを作る課題とデータから知る課題では, 値が無くても進める型の問題なら
 * 聞かない (ML-Quest が決め, 問いの applies で返す)
 */
export function asksDecision(problem: Problem): boolean {
  return problem.questions.find((q) => q.id === 'action.decision')?.applies !== false
}
