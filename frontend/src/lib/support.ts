import type { FormState, FormSupport, FormValue } from '../api/types'

/** 段に分ければ, 出すものの全てか一部を学べる課題か */
export const splittable = (support: FormSupport) =>
  support.status === 'stages' || support.status === 'some_stages'

/** 指した状態の答えだけを取り出す */
export const valuesIn = (support: FormSupport, state: FormState): FormValue[] =>
  support.values.filter((value) => value.state === state)

/**
 * 答えを, 答えた所ごとにまとめて文にする (「材料の「画像」「テキスト」、出すものの形の「動作の系列」」の形.
 * 雛形の選択肢に添える, その雛形が使わない答えの文と同じ形)
 */
export function valuesText(values: FormValue[]): string {
  const names = new Map<string, string[]>()
  for (const { axis_name, label } of values)
    names.set(axis_name, [...(names.get(axis_name) ?? []), label])
  return [...names]
    .map(([axis, labels]) => `${axis}の${labels.map((label) => `「${label}」`).join('')}`)
    .join('、')
}

/**
 * 学習のコードを書き出さない理由の, 文の前半 (後ろに「、学習のコードは書き出しません。」などをつなぐ).
 * 足りないものの全ては課題の形の問いの下に出すので, ここでは一番の理由だけを言う
 *
 * @param support - 合う雛形の無い問題か段の, 書き出せるかの答え (課題の形を書いていなければ無い)
 */
export function noCodeCause(support: FormSupport | null | undefined): string {
  if (!support) return '合う雛形が無いので'
  if (support.status === 'ready') return '「合う雛形は無い」を選んだので'
  if (support.status === 'untrained') return '学習をしないので'
  if (splittable(support)) return '出すものの全てを 1 つの段で学べる雛形が無いので'
  const absent = valuesIn(support, 'absent')
  if (absent.length > 0) return `${valuesText(absent)}に合う雛形がまだ無いので`
  return valuesIn(support, 'apart').length > 0
    ? '今の答えの組み合わせに合う雛形がまだ無いので'
    : '答えの全てに合う雛形が無いので'
}

/**
 * 課題の形の答えで学習のコードを書き出せるかの案内を出すか. 答えの全てを使う雛形がある課題では出さない
 * (よくある予測の課題を解く人の, 読む量を増やさないため). 近い雛形を選んだ後も出さない (使わない答えは,
 * 選んだ雛形の選択肢と確認の欄に出るため). どちらも, 雛形が要るものが答えに無ければ出す
 *
 * @param support - 書き出せるかの答え (課題の形を答え終えていなければ無い)
 * @param chosen - 学習のコードを始める雛形を選んだか
 */
export function supportShown(
  support: FormSupport | null | undefined,
  chosen: boolean,
): support is FormSupport {
  if (!support) return false
  if (support.needs.length > 0) return true
  return support.status !== 'ready' && !(support.status === 'partial' && chosen)
}
