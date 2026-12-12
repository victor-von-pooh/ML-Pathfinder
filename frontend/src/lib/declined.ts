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
 * 流れで問う任意の問い (ML-Quest の ask) のうち, 「答えない」を選んだがまだバックエンドに記録できて
 * いない問いを, まだ送っていない記録として問題ごとに保存する. 正はバックエンドの記録 (`declined`) で,
 * 記録できた問いと, 記録に失敗した問い (画面で「答えない」を取り消す) はここから外す. 応答が来る前に画面を
 * 閉じた問いと, バックエンドに記録する前の画面で選んだ問いは, 問題を開いたときに送り直す (再読み込みしても, 同じ問いを「次に答える問い」に戻さないように localStorage に置く)
 *
 * @param problemId - 問題の識別子
 * @returns まだ送っていない問いの識別子の組, 問いを足す関数, 問いを外す関数 (null で全て)
 */
export function useDeclined(
  problemId: string,
): [Set<string>, (questionId: string) => void, (questionIds: string[] | null) => void] {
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
  const drop = useCallback(
    (questionIds: string[] | null) => {
      setState((now) => {
        if (now.id !== problemId) return now
        const ids = questionIds === null ? [] : now.ids.filter((v) => !questionIds.includes(v))
        if (ids.length === now.ids.length) return now
        try {
          if (ids.length === 0) localStorage.removeItem(keyOf(problemId))
          else localStorage.setItem(keyOf(problemId), JSON.stringify(ids))
        } catch {
          // 保存できない環境でも, 開いている間はメモリから外す
        }
        return { id: problemId, ids }
      })
    },
    [problemId],
  )
  return [new Set(current.ids), decline, drop]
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
