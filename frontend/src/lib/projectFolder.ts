/**
 * 問題の名前から作る, 書き出し先の安全なフォルダ名. 空白は 1 つの空白のまま残し (読みやすくするため),
 * 文字と数と空白と - と _ 以外は - にまとめる. 空白の隣の - は空白に寄せ, 先頭と末尾の空白, -, . は除く
 */
export function projectFolderName(name: string): string {
  const safe = name
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .replace(/[^\p{L}\p{N}_ -]+/gu, '-')
    .replace(/ -+|-+ /g, ' ')
    .replace(/ {2,}/g, ' ')
    .replace(/^[-. ]+|[-. ]+$/g, '')
  // 長い名前でも path が長くなりすぎないように
  return safe.slice(0, 60).replace(/[- ]+$/, '') || 'problem'
}

/**
 * 問題の名前に, フォルダ名にするときに替えるか取り除く記号があるか. 書き出すダイアログが, 名前と
 * フォルダ名が違う理由を出すために使う. 名前は NFKC に直し, 空白をまとめてから見る (全角の英数字と
 * 空白は NFKC で直るだけなので, 記号に数えない)
 */
export function hasReplacedSymbols(name: string): boolean {
  const plain = name.normalize('NFKC').replace(/\s+/gu, ' ').trim()
  return /[^\p{L}\p{N}_ -]/u.test(plain)
}

/**
 * 書き出し先の既定の親の既定 (`/api/info` の `projects_dir` を読めないときに使う. 後続の段階は問題の記録から
 * 読むので, 入力し直す必要はない)
 */
export const DEFAULT_PROJECTS_DIR = '~/ml-projects'

/**
 * 書き出す場所の既定. 書き出し済みなら記録の場所 (書き出し直しで別の場所を作らない). 記録が
 * 空か相対パス (壊れている) なら, 書き出し先の既定の親 (`/api/info` の `projects_dir`) の下に, 問題の名前から
 * 作ったフォルダ名を足した場所
 */
export function defaultProjectPath(
  problem: {
    name: string
    project?: { path: string | null } | null
  },
  projectsDir: string = DEFAULT_PROJECTS_DIR,
): string {
  const recorded = problem.project?.path
  if (typeof recorded === 'string' && recorded.startsWith('/')) return recorded
  return `${projectsDir}/${projectFolderName(problem.name)}`
}
