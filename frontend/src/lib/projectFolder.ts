/** 問題の名前から作る, 書き出し先の安全なフォルダ名 (文字と数と - と _ 以外は - にまとめる) */
export function projectFolderName(name: string): string {
  const safe = name
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
  // 長い名前でも path が長くなりすぎないように
  return safe.slice(0, 60).replace(/-+$/, '') || 'problem'
}
