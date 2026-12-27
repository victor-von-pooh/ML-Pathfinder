import type { FormSupport } from '../api/types'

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
  text: 'この課題に使える雛形は、まだありません。手がかりの「人の実演や好み」に対応する雛形は、まだ 1 つもありません。「画像」と「テキスト」を受け取り、「動作の系列」を出す雛形も、まだありません。',
  next: [
    '学習のコードは、自分で用意してください。',
    '残りの問いに答えると、書いた形を要約の文で残せます。',
  ],
})

/** 数値の観測と報酬から次の行動を選ぶ課題 (雛形はあるが, 試す環境が答えに無い) */
export const POLICY = supportOf('ready', {
  needs: [
    {
      axis: 'materials',
      axis_name: '材料',
      value: 'environment',
      label: '環境やシミュレータ',
    },
  ],
  text: '「効果を見積もる」の雛形 (強化学習) が、答えの全てに合います。学習には、材料の「環境やシミュレータ」も要ります。',
  next: ['材料の「環境やシミュレータ」があれば、答えに足してください。'],
})

/** 傷の種類と傷の領域の両方を出す課題 (段に分ければ全て学べる) */
export const DEFECT = supportOf('stages', {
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
