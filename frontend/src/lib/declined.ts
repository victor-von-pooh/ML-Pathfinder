import { useCallback, useState } from 'react'

/** 「答えない」を選んだ問いを保存する localStorage のキー (問題ごと) */
function keyOf(problemId: string): string {
  return `pathfinder-declined:${problemId}`
}

/** 保存した問いの識別子 (読めなければ空) */
function load(problemId: string): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(keyOf(problemId)) ?? '[]')
    return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

/**
 * 流れで問う任意の問い (ML-Quest の ask) のうち, 「答えない」を選んだ問いを問題ごとに保存する.
 * 答えではないので問題のファイルには書かず, この画面だけが使う (再読み込みしても, 同じ問いを
 * 「次に答える問い」に戻さないように localStorage に置く)
 *
 * @param problemId - 問題の識別子
 * @returns 選んだ問いの識別子の組と, 問いを足す関数
 */
export function useDeclined(problemId: string): [Set<string>, (questionId: string) => void] {
  const [state, setState] = useState(() => ({ id: problemId, ids: load(problemId) }))
  // 問題が替わったら読み直す (描く途中で替えるので, 前の問題の組を一度も使わない)
  let current = state
  if (state.id !== problemId) {
    current = { id: problemId, ids: load(problemId) }
    setState(current)
  }
  const decline = useCallback(
    (questionId: string) => {
      setState((now) => {
        if (now.id !== problemId || now.ids.includes(questionId)) return now
        const ids = [...now.ids, questionId]
        try {
          localStorage.setItem(keyOf(problemId), JSON.stringify(ids))
        } catch {
          // 保存できない環境でも, 開いている間はメモリに持つ
        }
        return { id: problemId, ids }
      })
    },
    [problemId],
  )
  return [new Set(current.ids), decline]
}

/**
 * 問題の「答えない」を選んだ問いの記録を消す (問題を消したとき)
 *
 * @param problemId - 問題の識別子
 */
export function forgetDeclined(problemId: string): void {
  try {
    localStorage.removeItem(keyOf(problemId))
  } catch {
    // 消せない環境では残す (同じ識別子の問題は作られない)
  }
}
