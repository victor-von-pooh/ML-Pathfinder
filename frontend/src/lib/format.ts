import type { Problem } from '../api/types'

/** ファイルの大きさを読みやすい単位で */
export function formatBytes(value: number | null | undefined): string {
  if (value === null || value === undefined) return ''
  const units = ['B', 'KB', 'MB', 'GB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${unit === 0 ? size : size.toFixed(1)} ${units[unit]}`
}

/** ISO 8601 の時刻を, 手元の日付と時刻で */
export function formatTime(value: string | null | undefined): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return date.toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' })
}

/**
 * ホームの下を ~ にした短いパス. 全体のパスは title などで見せる
 *
 * ホームはサーバー (backend) が動いているユーザーのホームで, `/api/info` の `home` から受け取る.
 * まだ受け取っていないか受け取れないとき (home が無い) は, 間違って縮めないよう全体のパスのまま
 */
export function shortPath(path: string, home?: string | null): string {
  if (!home || home === '/') return path
  const root = home.endsWith('/') ? home.slice(0, -1) : home
  if (path === root) return '~'
  if (path.startsWith(`${root}/`)) return `~${path.slice(root.length)}`
  return path
}

/**
 * パスの最後の名前 (ファイルかフォルダの名前). 画面には名前だけを出し, 全体のパスは慣れた人が見る所に置く
 * (末尾の区切りは見ない. 区切りは `/` と `\\`)
 */
export function fileName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '')
  return trimmed.split(/[\\/]/).pop() || path
}

/** 文の終わりの句点 (ML-Quest の文は句点で終わらないことがある. 既にあれば重ねない) */
export function withPeriod(text: string): string {
  return text.endsWith('.') || text.endsWith('。') ? text : `${text}。`
}

/**
 * 一覧の行と要点の進み具合の文. 止まる節と, 全体の書き出しに要る問いの残りの数を書く (ほぼ終わった
 * 問題が, 始めたばかりに見えないように. 数は確認の欄と同じ). through は答え終えた最後の節, left は
 * 書き出しに要る問いの残りの数, count は節の数, started は 1 問でも答えたか
 */
export function nextSectionText(
  through: number,
  left: number,
  count: number,
  started: boolean,
): string {
  if (count > 0 && through >= count) return '全ての節に答えた'
  if (!started) return 'これから答える'
  return `次は ${through + 1} の節 (全体で残り ${left} 問)`
}

/**
 * 型を選んだときの, 答える問いの数が変わった理由の文 (後ろに「答える問いが <数> 問増えました。」が続く).
 * 型が答えた問いの数を書く. 型を選ぶと答えた問いに合わせて新しい問いが出て, 節の「残り」が増えることが
 * あり, 理由が分からないと答えたのに戻ったように見えるため. 型の答えから決まっただけの問い (derived) は,
 * 型のカードの一覧に並ばないので数えない. 型を外したときは, 外したことを書く
 *
 * @param before - 型を選ぶ前の問題
 * @param after - 型を選んだ後の問題
 */
export function typeCause(before: Problem, after: Problem): string {
  const old = new Map(before.questions.map((q) => [q.id, q]))
  const filled = after.questions.filter(
    (q) => q.applies && q.answered && !q.derived && old.get(q.id)?.answered !== true,
  ).length
  const chosen = (problem: Problem) =>
    (problem.part_types ?? []).filter(({ state }) => state.value !== null).length
  if (chosen(after) < chosen(before)) return '型を外したので、'
  return filled > 0
    ? `型を選んで ${filled} 問に答えが入りました。この答えによって、`
    : '型を選んだので、'
}
