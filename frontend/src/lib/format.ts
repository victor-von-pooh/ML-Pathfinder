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
 * 問題の画面の要点の進み具合の文. 答えで問いが増えても下がって見えないように, 問いの数でなく節で書く.
 * through は答え終えた最後の節, count は節の数
 */
export function throughText(through: number, count: number): string {
  if (count > 0 && through >= count) return '全ての節に答えた'
  if (through <= 0) return 'これから答える'
  return `${through} の節まで答えた`
}

/**
 * 問題の一覧の行の進み具合の文. 止まった節と, その節に残る問いの数を書く (ほぼ終わった問題が,
 * 始めたばかりに見えないように). through は答え終えた最後の節, left は次の節に残る問いの数, count は
 * 節の数, started は 1 問でも答えたか
 */
export function nextSectionText(
  through: number,
  left: number,
  count: number,
  started: boolean,
): string {
  if (count > 0 && through >= count) return '全ての節に答えた'
  if (!started) return 'これから答える'
  return `次は ${through + 1} の節 (残り ${left} 問)`
}
