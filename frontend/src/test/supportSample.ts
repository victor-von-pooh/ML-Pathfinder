import type { FormStage, FormSupport, StageValue } from '../api/types'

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
  notes: [],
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

/** 雛形が要るのに, 答えに無い材料 */
const ENVIRONMENT = {
  axis: 'materials',
  axis_name: '材料',
  value: 'environment',
  label: '環境やシミュレータ',
}

/** 今ある記録と報酬から次の行動を選ぶ課題 (近い雛形はあるが, 試す環境が答えに無い) */
export const POLICY = supportOf('partial', {
  templates: [{ role: 'effect', role_name: '強化学習', kind: null, unused: {} }],
  needs: [ENVIRONMENT],
  text: '一番近いのは「強化学習」の雛形ですが、「環境やシミュレータ」が無いと、この雛形では学べません。行動を試し、その結果から学ぶためです。今ある記録だけから方策を学ぶ雛形は、まだありません。',
  next: [
    '材料の「環境やシミュレータ」が実際にあるなら、答えに足してください。',
    '近い雛形を使わないなら、「合う雛形は無い」を選ぶと、書いた形をそのまま残せます。',
  ],
})

/** 写真から決まった数の座標を出す課題 (答えの全てを使う雛形があり, 出せないものの注意が付く) */
export const POSITION = supportOf('ready', {
  templates: [{ role: 'predict', role_name: '予測する', kind: 'column', unused: {} }],
  text: '「予測する」の雛形 (座標の予測) が、答えの全てに合います。出せるのは 1 件ごとに決まった数の座標だけで、数の変わるバウンディングボックスは出せません。',
  next: ['残りの問いに答えると、学習のコードを書き出せます。'],
  notes: [
    '出せるのは 1 件ごとに決まった数の座標だけで、数の変わるバウンディングボックスは出せません。',
  ],
})

/** 段の案の 1 つ */
const stageOf = (
  shape: StageValue,
  role: StageValue | null,
  extra: Partial<FormStage> = {},
): FormStage => ({
  shapes: [shape.value],
  labels: [shape.label],
  role: role?.value ?? null,
  role_name: role?.label ?? null,
  ready: role !== null,
  keeps: [],
  clues: [],
  ...extra,
})

const PREDICT = { value: 'predict', label: '予測する' }
const CLASS = { value: 'class', label: 'クラス' }
const ANSWERS = { value: 'answers', label: '1 件ごとの答え' }
const LABELS = { value: 'labels', label: '正解がある' }
const REWARD = { value: 'reward', label: '報酬や目的関数' }

/** 傷の種類と傷の領域の両方を出す課題 (段に分ければ全て学べる. 残したいものと手がかりはどの段も同じ) */
export const DEFECT = supportOf('stages', {
  stages: [
    stageOf(CLASS, PREDICT),
    stageOf({ value: 'dense', label: '位置ごとのクラス' }, PREDICT),
  ],
  text: '課題を「クラス」を出す段と「位置ごとのクラス」を出す段に分ければ、どの段のモデルも、今ある雛形で学習できます。学習のコードが学ぶ出力は 1 つだけなので、出すものの形の「クラス」「位置ごとのクラス」のうち、一度に学べるのはどちらか 1 つだけです。段ごとに別々のモデルを学習するので、段の出力どうしが食い違うことがあります。',
  next: [
    '「段を足す」で段を足し、段ごとに、その段で出すものの形だけを選んでください。',
    '段に分けずに 1 つのモデルで全てを学習するなら、「学習のコードは、どの雛形から始めますか」で「合う雛形は無い」を選び、学習のコードを自分で用意してください。',
  ],
})

/** 商品の並び順と発注の数の両方を出す課題 (段ごとに, 残したいものと手がかりも選び直す) */
export const ORDER = supportOf('stages', {
  stages: [
    stageOf(
      { value: 'order', label: '順列やルート' },
      { value: 'rank', label: 'ランキング' },
      { keeps: [ANSWERS], clues: [LABELS] },
    ),
    stageOf({ value: 'distribution', label: '分布' }, PREDICT, {
      keeps: [{ value: 'solution', label: '良い解' }],
      clues: [LABELS, REWARD],
    }),
  ],
  text: '課題を「順列やルート」を出す段と「分布」を出す段に分け、次の条件がそろえば、どの段のモデルも、今ある雛形で学習できます。「順列やルート」を出す段は、手元に残したいものが「1 件ごとの答え」で、手がかりが「正解がある」のときに学習できます。「分布」を出す段は、手元に残したいものが「良い解」のときに学習できます。学習のコードが学ぶ出力は 1 つだけなので、出すものの形の「順列やルート」「分布」のうち、一度に学べるのはどちらか 1 つだけです。段ごとに別々のモデルを学習するので、段の出力どうしが食い違うことがあります。「分布」を出す段では、学べるのは、商品ごと、日ごとの販売数から当てる需要だけです。',
  next: [
    '「段を足す」で段を足し、段ごとに、その段で出すものの形だけを選んでください。',
    '手元に残したいものは、「順列やルート」を出す段では「1 件ごとの答え」、「分布」を出す段では「良い解」を選んでください。',
    '手がかりは、「順列やルート」を出す段では「正解がある」、「分布」を出す段では「正解がある」か「報酬や目的関数」を選んでください。',
    '「分布」を出す段は、最後に置いてください。',
    '段に分けずに 1 つのモデルで全てを学習するなら、「学習のコードは、どの雛形から始めますか」で「合う雛形は無い」を選び、学習のコードを自分で用意してください。',
  ],
})

/** 写真から種類と音声を出す課題 (種類の段だけ学べて, 音声の段は始点にできる雛形も無い) */
export const PARTLY = supportOf('some_stages', {
  stages: [stageOf(CLASS, PREDICT), stageOf({ value: 'series', label: '時系列や波形' }, null)],
  text: '課題を段に分ければ、「クラス」を出す段のモデルは、今ある雛形で学習できます。「時系列や波形」を出す雛形はありますが、ほかの答え (手元に残したいもの、材料、手がかり) と組み合わせては、まだ使えません。段ごとに別々のモデルを学習するので、段の出力どうしが食い違うことがあります。',
  next: [
    '「段を足す」で段を足し、段ごとに、その段で出すものの形だけを選んでください。',
    '「時系列や波形」を出す段の学習のコードは、自分で用意してください。',
    '段に分けずに 1 つのモデルで全てを学習するなら、「学習のコードは、どの雛形から始めますか」で「合う雛形は無い」を選び、学習のコードを自分で用意してください。',
  ],
})

/** 種類と次の行動の両方を出す課題 (行動の段は近い雛形があるが, 試す環境が答えに無い) */
export const NEAR = supportOf('some_stages', {
  needs: [ENVIRONMENT],
  stages: [
    stageOf(CLASS, PREDICT, { keeps: [ANSWERS], clues: [LABELS] }),
    stageOf(
      { value: 'motion', label: '動作の系列' },
      { value: 'effect', label: '強化学習' },
      { ready: false, keeps: [{ value: 'behavior', label: '動き方' }], clues: [REWARD] },
    ),
  ],
  text: '課題を段に分け、次の条件がそろえば、「クラス」を出す段のモデルは、今ある雛形で学習できます。「クラス」を出す段は、手元に残したいものが「1 件ごとの答え」で、手がかりが「正解がある」のときに学習できます。「動作の系列」を出す段に一番近いのは「強化学習」の雛形ですが、「環境やシミュレータ」が無いと、この雛形では学べません。行動を試し、その結果から学ぶためです。今ある記録だけから方策を学ぶ雛形は、まだありません。段ごとに別々のモデルを学習するので、段の出力どうしが食い違うことがあります。',
  next: [
    '「段を足す」で段を足し、段ごとに、その段で出すものの形だけを選んでください。',
    '手元に残したいものは、「クラス」を出す段では「1 件ごとの答え」を選んでください。',
    '手がかりは、「クラス」を出す段では「正解がある」を選んでください。',
    '「動作の系列」を出す段では、材料の「環境やシミュレータ」が実際にあるなら、答えに足してください。無ければ、学習のコードを自分で用意してください。',
    '段に分けずに 1 つのモデルで全てを学習するなら、「学習のコードは、どの雛形から始めますか」で「合う雛形は無い」を選び、学習のコードを自分で用意してください。',
  ],
})
