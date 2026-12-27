import type { FormSupport } from '../api/types'

/** 段に分ければ, 出すものの全てか一部を学べる課題か */
export const splittable = (support: FormSupport) =>
  support.status === 'stages' || support.status === 'some_stages'

/** 雛形に足りないものがあるか (要約に「雛形の状況」の行が出る課題と同じ) */
export const lacking = (support: FormSupport) =>
  support.status !== 'ready' && support.status !== 'untrained'

/**
 * 学習のコードを書き出さない理由の, 文の前半 (後ろに「、書き出しません。」などをつなぐ). 何が足りないかは
 * 課題の形の問いの下の案内と要約に ML-Quest の文で出るので, ここでは繰り返さない
 *
 * @param support - 合う雛形の無い問題か段の, 書き出せるかの答え (課題の形を書いていなければ無い)
 */
export function noCodeCause(support: FormSupport | null | undefined): string {
  if (!support || support.status === 'missing') return '合う雛形が無いので'
  if (support.status === 'ready') return '「合う雛形は無い」を選んだので'
  if (support.status === 'untrained') return '学ばない課題なので'
  return '答えの全てに合う雛形が無いので'
}

/**
 * 答えの全てを使う雛形があるときに, 雛形の問いの下に出す注意の文. 別の雛形か「合う雛形は無い」を選んだ
 * 後は, 注意が当てはまらないので出さない
 *
 * @param support - 書き出せるかの答え (課題の形を答え終えていなければ無い)
 * @param role - 雛形の問いの答え (まだ無ければ null)
 */
export function readyNotes(support: FormSupport | null | undefined, role: unknown): string[] {
  if (support?.status !== 'ready') return []
  const fits = role === null || support.templates.some((template) => template.role === role)
  return fits ? support.notes : []
}

/**
 * 課題の形の答えで学習のコードを書き出せるかの案内を出すか. 答えの全てを使う雛形がある課題では出さない
 * (よくある予測の課題を解く人の, 読む量を増やさないため). 近い雛形を自分で選んだ後も出さない (使わない
 * 答えは, 選んだ雛形の選択肢と確認の欄に出るため). どちらも, 雛形に要るものが答えに無ければ出す
 *
 * @param support - 書き出せるかの答え (課題の形を答え終えていなければ無い)
 * @param chosen - 学習のコードを始める雛形を, 自分で選んだか (自動で入ったときは選んでいない)
 */
export function supportShown(
  support: FormSupport | null | undefined,
  chosen: boolean,
): support is FormSupport {
  if (!support) return false
  if (support.needs.length > 0) return true
  return support.status !== 'ready' && !(support.status === 'partial' && chosen)
}
