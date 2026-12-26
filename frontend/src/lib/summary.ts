import type { Question } from '../api/types'
import { chosenName } from './choices'
import { oneLine } from './draft'
import { receivedList } from './uses'

/** 要約で選択肢の名前の代わりに使う文 (はいかいいえの問い) */
const BOOLEAN_TEXT = { true: 'はい', false: 'いいえ' } as const

/**
 * 選んだ値に当たる選択肢の名前 (見つからなければ値をそのまま返す)
 *
 * @param question - 問い
 * @param value - 選んだ値
 * @returns 名前
 */
function choiceText(question: Question, value: unknown): string {
  const found = question.choices.find((choice) => choice.value === String(value))
  return found ? found.label : String(value)
}

/**
 * 答えた問いを畳んだときに出す, 答えの 1 行の要約.
 * 文は改行を空白にし, 並びは「、」でつなぐ. 形の決まらない答え (段のつなぎなど) は「回答済み」
 *
 * @param question - 答えた問い
 * @returns 要約の文
 */
export function answerSummary(question: Question): string {
  const value = question.value
  if (typeof value === 'boolean') return BOOLEAN_TEXT[`${value}`]
  if (question.kind === 'choice') return choiceText(question, value)
  // 複数選ぶ問いは名前だけを並べる (括弧の説明まで並べると, 何を選んだかが 1 行で読めないため)
  if (question.kind === 'choices' && Array.isArray(value))
    return value.map((item) => oneLine(chosenName(question.choices, String(item)))).join('、')
  if (question.kind === 'uses')
    return receivedList(question.choices, value).join('、') || '回答済み'
  if (question.kind === 'decision' && value && typeof value === 'object' && 'type' in value)
    return choiceText(question, (value as { type: unknown }).type)
  if (question.kind === 'levers' && Array.isArray(value))
    return (
      value
        .map((row: unknown) =>
          row && typeof row === 'object' && 'lever' in row ? String(row.lever) : '',
        )
        .filter((text) => text !== '')
        .map(oneLine)
        .join('、') || '回答済み'
    )
  if (Array.isArray(value) && value.every((item) => typeof item !== 'object')) {
    const text = value.map(String).join('、')
    return text === '' ? '回答済み' : text
  }
  if (typeof value === 'string') return oneLine(value) || '回答済み'
  if (typeof value === 'number') return String(value)
  return '回答済み'
}
