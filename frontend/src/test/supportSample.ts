import type { FormState, FormSupport } from '../api/types'

/** 答えた所の画面の名前 */
const AXIS_NAMES: Record<string, string> = {
  keeps: '手元に残したいもの',
  materials: '材料',
  shapes: '出すものの形',
  clues: '手がかり',
}

/** 課題の形の答えの 1 つ */
export const formValue = (axis: string, label: string) => ({
  axis,
  axis_name: AXIS_NAMES[axis] ?? axis,
  value: label,
  label,
})

/** 雛形が使えるかを付けた, 課題の形の答えの 1 つ */
export const formState = (axis: string, label: string, state: FormState) => ({
  ...formValue(axis, label),
  state,
})

/** 学習のコードを書き出せるかの答え (ML-Quest の form_support の形) */
export const supportOf = (
  status: FormSupport['status'],
  extra: Partial<FormSupport> = {},
): FormSupport => ({
  status,
  templates: [],
  values: [],
  needs: [],
  stages: [],
  text: '結論の文。',
  next: [],
  ...extra,
})

/** 写真と指示の文からロボットの次の動作を出す課題 (始点にできる雛形も無い) */
export const ROBOT = supportOf('missing', {
  values: [
    formState('keeps', '動き方', 'apart'),
    formState('materials', '画像', 'apart'),
    formState('materials', 'テキスト', 'apart'),
    formState('clues', '人の実演や好み', 'absent'),
  ],
  text: '学習のコードの始点にできる雛形がまだありません。',
  next: ['課題の形を最後まで書けます。'],
})

/** 傷の種類と傷の領域の両方を出す課題 (段に分ければ全て学べる) */
export const DEFECT = supportOf('stages', {
  values: [formState('shapes', 'クラス', 'used'), formState('shapes', '位置ごとのクラス', 'used')],
  stages: [
    {
      shapes: ['class'],
      labels: ['クラス'],
      role: 'predict',
      role_name: '予測する',
      ready: true,
    },
    { shapes: ['dense'], labels: ['位置ごとのクラス'], role: null, role_name: null, ready: false },
  ],
  text: '段に分ければ、出すものの全てを学べます。',
})
