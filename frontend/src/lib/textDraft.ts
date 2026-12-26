/**
 * 書いて答える欄 (文, 数, 数の並び, 列, 並び) と複数選ぶ欄の書きかけ (まだ「確定」していない値) を, 問題と問いごとに
 * localStorage に残す. 書きかけは確定するまで問題のファイルに保存しないので, 再読み込みや別の画面へ
 * 移ったときに消えないようにブラウザに置き, 開き直したときに欄へ戻す
 */

import { listText, splitLines } from './draft'

/** 書きかけのキーの頭 (後ろに問題の識別子と問いの識別子) */
const PREFIX = 'pathfinder-draft:'

/** 残した書きかけ (text は書いた文, base は書き始めたときの保存した答えの文) */
export interface TextDraft {
  text: string
  base: string
}

/**
 * 欄の 2 つの文を同じ答えと見るか. 前後の空白の違いは同じと見る. 数の並び (`numbers`) は,
 * 区切りの前後の空白の違いも同じと見る. 複数選ぶ問い (`choices`. 1 行に 1 つ) は, 選んだ順の違いも同じと
 * 見る (ML-Quest が選択肢の順に並べ直すため). 欄が書きかけを残すかと, 問いを畳まないかの両方で使う
 * (2 か所で比べ方が違うと, 残した書きかけがあるのに畳むことがあるため)
 *
 * @param kind - 問いの形 (ML-Quest の kind)
 * @param a - 比べる文
 * @param b - 比べる文
 * @returns 同じ答えと見るか
 */
export function sameDraft(kind: string, a: string, b: string): boolean {
  const shape = (value: string) =>
    kind === 'numbers'
      ? listText(value.trim())
      : kind === 'choices'
        ? [...new Set(splitLines(value))].sort().join('\n')
        : value.trim()
  return shape(a) === shape(b)
}

/**
 * 書きかけのキー
 *
 * @param problemId - 問題の識別子
 * @param questionId - 問いの識別子
 * @returns localStorage のキー
 */
export function draftKey(problemId: string, questionId: string): string {
  return `${PREFIX}${problemId}:${questionId}`
}

/**
 * 残した書きかけを読む (無いか読めなければ null)
 *
 * @param key - draftKey で作ったキー
 * @returns 書きかけ
 */
export function loadDraft(key: string): TextDraft | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (typeof value !== 'object' || value === null) return null
    const { text, base } = value as Record<string, unknown>
    return typeof text === 'string' && typeof base === 'string' ? { text, base } : null
  } catch {
    return null
  }
}

/**
 * 書きかけを残す
 *
 * @param key - draftKey で作ったキー
 * @param draft - 書きかけ
 */
export function saveDraft(key: string, draft: TextDraft): void {
  try {
    localStorage.setItem(key, JSON.stringify(draft))
  } catch {
    // 残せない環境でも, 開いている間は欄に残る
  }
}

/**
 * 書きかけを消す (確定したときと, 保存した答えと同じ文に戻したとき)
 *
 * @param key - draftKey で作ったキー
 */
export function dropDraft(key: string): void {
  try {
    localStorage.removeItem(key)
  } catch {
    // 消せない環境では残す (開き直したとき, 保存した答えと同じ文なら使わない)
  }
}

/**
 * 問題の書きかけを全て消す (問題を消したとき)
 *
 * @param problemId - 問題の識別子
 */
export function forgetDrafts(problemId: string): void {
  try {
    const head = `${PREFIX}${problemId}:`
    const keys: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key?.startsWith(head)) keys.push(key)
    }
    for (const key of keys) localStorage.removeItem(key)
  } catch {
    // 消せない環境では残す (同じ識別子の問題は作られない)
  }
}
