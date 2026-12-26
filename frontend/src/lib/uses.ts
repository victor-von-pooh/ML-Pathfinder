/**
 * ほかの段から受け取るもの (ML-Quest の kind が uses の問い) の, 答えと書きかけの形. 書きかけは文の欄と同じ
 * 場所 (lib/textDraft) に残すので, 欄の中では 1 つの文 (行の並びの JSON) で持つ
 */

import type { Choice, Question } from '../api/types'
import { chosenName, typedValue } from './choices'
import { oneLine } from './draft'

/** 受け取るもの 1 件 (ML-Quest の答えの形. gives は選択肢の値か自分の言葉) */
export interface Use {
  part: string
  gives: string
  how?: string
}

/** 書いている途中の 1 件 (own は, 受け取るものを自分の言葉で書くと選んだか) */
export interface UseRow {
  part: string
  gives: string
  how: string
  own: boolean
}

/** まだ何も選んでいない 1 件 */
export const BLANK_USE: UseRow = { part: '', gives: '', how: '', own: false }

/** 確定できない行の, 足りない項目 (target はその入力の id) */
export interface Missing {
  row: number
  field: 'part' | 'gives'
  target: string
}

/**
 * 行の項目の入力の id. 1 件目の最初に答える項目を問いの入力とする (問いへ移ったときの focus を受ける. 選べる
 * 段が 1 つなら段は選んであるので, 受け取るもの)
 *
 * @param question - 問い
 * @param row - 行の番号
 * @param field - 項目 (own は自分の言葉で書く欄)
 * @returns 入力の id
 */
export function fieldId(
  question: Question,
  row: number,
  field: 'part' | 'gives' | 'own' | 'how',
): string {
  const first = question.parts?.length === 1 ? 'gives' : 'part'
  return row === 0 && field === first ? `q-${question.id}` : `q-${question.id}-${row}-${field}`
}

/**
 * 段か受け取るものが足りない最初の行を探す (何も書いていない行は除く)
 *
 * @param question - 問い
 * @param rows - 行の並び
 * @returns 足りない項目 (無ければ null)
 */
export function missingIn(question: Question, rows: UseRow[]): Missing | null {
  const parts = question.parts ?? []
  const row = rows.findIndex(
    (item) => !blankUse(item, parts) && (item.part === '' || item.gives.trim() === ''),
  )
  const lacking = rows[row]
  if (!lacking) return null
  const field = lacking.part === '' ? 'part' : 'gives'
  return {
    row,
    field,
    target: fieldId(question, row, field === 'gives' && lacking.own ? 'own' : field),
  }
}

/** 辞書の項目を文にする (文でなければ空の文字列) */
const textOf = (item: unknown) => (typeof item === 'string' ? item : '')

/** 保存した答えか書きかけの並びを, 行の並びにする (辞書でないものは除く) */
function rowsOf(value: unknown): UseRow[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
    .map((item) => ({
      part: textOf(item.part),
      gives: textOf(item.gives),
      how: textOf(item.how),
      own: item.own === true,
    }))
}

/**
 * 行の並びを書きかけの文にする
 *
 * @param rows - 行の並び
 * @returns 書きかけの文 (行が無ければ空の文字列)
 */
export function rowsText(rows: UseRow[]): string {
  return rows.length > 0 ? JSON.stringify(rows) : ''
}

/**
 * 保存した答えを書きかけの文にする
 *
 * @param value - 保存した答え
 * @returns 書きかけの文 (答えが無ければ空の文字列)
 */
export function usesText(value: unknown): string {
  return rowsText(rowsOf(value))
}

/**
 * 書きかけの文を行の並びに戻す (読めなければ空の並び)
 *
 * @param text - 書きかけの文
 * @returns 行の並び
 */
export function textRows(text: string): UseRow[] {
  try {
    return rowsOf(JSON.parse(text || '[]'))
  } catch {
    return []
  }
}

/**
 * 段の並びが変わった後も, 書きかけの行が同じ段を指すようにする. 段の数が同じで, 同じ位置に前は無かった名前が
 * あれば, 段の名前が変わったとみなして新しい名前にする
 *
 * @param rows - 書きかけの行の並び
 * @param before - 変わる前の選べる段の名前
 * @param after - 変わった後の選べる段の名前
 * @returns 行の並び (段の数が違えばそのまま)
 */
export function renamedRows(rows: UseRow[], before: string[], after: string[]): UseRow[] {
  if (before.length !== after.length) return rows
  return rows.map((row) => {
    const name = after[before.indexOf(row.part)]
    // 前からある名前なら, 段が消えて後ろの段が詰めて来ている
    return name === undefined || before.includes(name) ? row : { ...row, part: name }
  })
}

/**
 * 今は無い段を指す行の段を, 選んでいない形に戻す (段を消した後に, 無い段のまま確定しないように)
 *
 * @param rows - 書きかけの行の並び
 * @param parts - 選べる段の名前
 * @returns 行の並び
 */
export function currentRows(rows: UseRow[], parts: string[]): UseRow[] {
  return rows.map((row) => (parts.includes(row.part) ? row : { ...row, part: '' }))
}

/**
 * 何も選んでも書いてもいない行か. 選べる段が 1 つのときは, 初めから選んである段を数えない
 *
 * @param row - 行
 * @param parts - 選べる段の名前
 * @returns 空の行か
 */
export function blankUse(row: UseRow, parts: string[]): boolean {
  const only = parts.length === 1 ? parts[0] : ''
  return (
    row.gives.trim() === '' &&
    row.how.trim() === '' &&
    !row.own &&
    (row.part === '' || row.part === only)
  )
}

/**
 * 行を答えの形にする. 選択肢の名前を自分の言葉で書いたときは, その選択肢の値にする (ML-Quest が保存する
 * ときと同じ)
 *
 * @param choices - 受け取るものの選択肢
 * @param row - 行
 * @returns 答えの 1 件 (使い方が空なら how を付けない)
 */
export function receivedOf(choices: Choice[], row: UseRow): Use {
  const how = oneLine(row.how)
  return { part: row.part, gives: typedValue(choices, row.gives), ...(how ? { how } : {}) }
}

/**
 * 2 つの書きかけの文を同じ答えと見るか (前後の空白と, 空の行の違いは見ない)
 *
 * @param a - 比べる文
 * @param b - 比べる文
 * @returns 同じ答えと見るか
 */
export function sameUses(a: string, b: string): boolean {
  const shape = (text: string) =>
    JSON.stringify(
      textRows(text)
        .map((row) => [row.part, oneLine(row.gives), oneLine(row.how)])
        .filter((row) => row.some((item) => item !== '')),
    )
  return shape(a) === shape(b)
}

/**
 * 受け取るもの 1 件を画面の言葉にする (「「潜在空間」の表現 (固定して入力に)」)
 *
 * @param choices - 受け取るものの選択肢
 * @param use - 受け取るもの
 * @returns 画面の言葉
 */
export function receivedWords(choices: Choice[], use: Use): string {
  const how = oneLine(use.how ?? '')
  return `「${oneLine(use.part)}」の${oneLine(chosenName(choices, use.gives))}${how ? ` (${how})` : ''}`
}

/**
 * 保存した答えを画面の言葉の並びにする
 *
 * @param choices - 受け取るものの選択肢
 * @param value - 保存した答え
 * @returns 1 件ずつの言葉 (段か受け取るものの無い, 崩れた行は除く)
 */
export function receivedList(choices: Choice[], value: unknown): string[] {
  return rowsOf(value)
    .filter((row) => row.part !== '' && row.gives !== '')
    .map((row) => receivedWords(choices, row))
}
