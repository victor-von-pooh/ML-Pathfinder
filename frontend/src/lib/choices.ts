import type { Choice } from '../api/types'

/** 選択肢の言葉を, 短い名前と説明に分けたもの */
export interface ChoiceWords {
  name: string
  /** 括弧の中の説明 (無ければ空の文字列) */
  hint: string
}

/**
 * 選択肢の言葉「<名前> (<説明>)」を, 名前と説明に分ける. 選択肢が多い問いで, 名前だけを追って
 * 探せるようにするため. 括弧で終わらない言葉は分けない (説明でない括弧を切り離さないように)
 *
 * @param label - 選択肢の言葉 (ML-Quest の label)
 * @returns 名前と説明
 */
export function choiceWords(label: string): ChoiceWords {
  const at = label.indexOf(' (')
  if (at < 0 || !label.endsWith(')')) return { name: label, hint: '' }
  return { name: label.slice(0, at), hint: label.slice(at + 2, -1) }
}

/**
 * 複数選ぶ問いの答えの 1 つを, 画面の言葉にする. 選択肢の値なら名前, 選択肢に無ければ自分の言葉なので
 * そのまま返す
 *
 * @param choices - 選択肢
 * @param value - 答えの 1 つ
 * @returns 画面の言葉
 */
export function chosenName(choices: Choice[], value: string): string {
  const found = choices.find((choice) => choice.value === value)
  return found ? choiceWords(found.label).name : value
}

/**
 * 自分の言葉で書いた文を答えの値にする. 選択肢の名前か言葉の全体と同じなら, その選択肢の値にする
 * (同じものが, 選択肢と自分の言葉の 2 つに分かれないように)
 *
 * @param choices - 選択肢
 * @param text - 書いた文
 * @returns 答えの値 (空なら空の文字列)
 */
export function typedValue(choices: Choice[], text: string): string {
  const typed = text.trim()
  const found = choices.find(({ label }) => label === typed || choiceWords(label).name === typed)
  return found?.value ?? typed
}

/**
 * 選んでいるものを, 選択肢の順に並べて自分の言葉を後ろに置く (ML-Quest が保存するときと同じ順. 確定した
 * ときに並びが動かないように)
 *
 * @param choices - 選択肢
 * @param values - 選んでいるもの
 * @returns 並べ直したもの
 */
export function orderedValues(choices: Choice[], values: string[]): string[] {
  const known = choices.map((choice) => choice.value)
  return [
    ...known.filter((value) => values.includes(value)),
    ...values.filter((value) => !known.includes(value)),
  ]
}

/** 探すときの文字の形 (大文字と小文字, 全角と半角の違いを見ない) */
const folded = (text: string) => text.normalize('NFKC').toLowerCase()

/**
 * 選択肢の名前か説明に, 探す文字を含むものだけを返す (空白で区切った語は, 全て含むもの)
 *
 * @param choices - 選択肢
 * @param text - 探す文字
 * @returns 残った選択肢 (並びはそのまま)
 */
export function searchChoices(choices: Choice[], text: string): Choice[] {
  const words = folded(text).split(/\s+/).filter(Boolean)
  return choices.filter(({ label }) => words.every((word) => folded(label).includes(word)))
}
