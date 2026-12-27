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

/** 写真から決まった数の座標を出す課題 (答えの全てを使う雛形があり, 出せないものの注意が付く) */
export const POSITION = supportOf('ready', {
  templates: [{ role: 'predict', role_name: '予測する', kind: 'items', unused: {} }],
  text: '「予測する」の雛形 (座標の予測) が、答えの全てに合います。',
  notes: [
    '出せるのは 1 件ごとに決まった数の座標だけで、数の変わるバウンディングボックスは出せません。',
  ],
})

/** 傷の種類と傷の領域の両方を出す課題 (段に分ければ全て学べる. 残したいものと手がかりはどの段も同じ) */
export const DEFECT = supportOf('stages', {
  stages: [
    {
      shapes: ['class'],
      labels: ['クラス'],
      role: 'predict',
      role_name: '予測する',
      ready: true,
    },
    {
      shapes: ['dense'],
      labels: ['位置ごとのクラス'],
      role: 'predict',
      role_name: '予測する',
      ready: true,
    },
  ],
  text: '学習のコードが学ぶ出力は 1 つだけなので、出すものの形の「クラス」「位置ごとのクラス」のうち、一度に学べるのはどちらか 1 つだけです。課題を「クラス」を出す段と「位置ごとのクラス」を出す段に分ければ、どの段のモデルも、今ある雛形で学習できます。',
  next: ['「段を足す」で段を足し、段ごとに、その段で出すものの形だけを選んでください。'],
})

/** 段に分けても一部だけ学べる課題 (段ごとに使うものが違う) */
export const PARTLY = supportOf('some_stages', {
  stages: [
    {
      shapes: ['program'],
      labels: ['プログラムや数式'],
      keeps: [],
      clues: [],
      role: null,
      role_name: null,
      ready: false,
    },
    {
      shapes: ['image'],
      labels: ['画像や動画'],
      keeps: [{ value: 'work', label: '生成物' }],
      clues: [{ value: 'self', label: 'データ自身' }],
      role: 'generate',
      role_name: '生成する',
      ready: false,
    },
    {
      shapes: ['class', 'score'],
      labels: ['クラス', 'スコア'],
      keeps: [{ value: 'answers', label: '1 件ごとの答え' }],
      clues: [
        { value: 'labels', label: '正解がある' },
        { value: 'weak', label: '弱い正解' },
      ],
      role: 'predict',
      role_name: '予測する',
      ready: true,
    },
  ],
  text: '課題を段に分ければ、「クラス」「スコア」を出す段のモデルは、今ある雛形で学習できます。',
  next: [
    '「段を足す」で段を足し、段ごとに、その段で出すものの形だけを選んでください。',
    '手元に残したいものと手がかりも、段ごとに、その段で使うものだけを選んでください。',
  ],
})
