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

/** 文の終わりの句点 (ML-Quest の文は句点で終わらないことがある. 既にあれば重ねない) */
export function withPeriod(text: string): string {
  return text.endsWith('.') || text.endsWith('。') ? text : `${text}。`
}

/**
 * 進み具合を節の単位で書いた文 (答え終えた最後の節 through と, 節の数 count から). 問題の画面の要点と
 * 問題の一覧で同じ言い方にする. 答えで後の節の問いが増えても下がって見えないように, 問いの数でなく
 * 節で出す
 */
export function throughText(through: number, count: number): string {
  if (count > 0 && through >= count) return '全ての節に答えた'
  if (through <= 0) return 'これから答える'
  return `${through} の節まで答えた`
}
