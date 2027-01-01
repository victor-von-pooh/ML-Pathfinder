/** 迷っている問いへの LLM の返事 (画面で使うのは text だけ) */
export interface Advice {
  text: string
}

/** ディレクトリの中身の 1 件 */
export interface Entry {
  name: string
  path: string
  is_dir: boolean
  size: number | null
  /** ML-Found のプロジェクトのディレクトリか */
  project: boolean
  /** ML-EDA のデータセットのディレクトリ (dataset.yaml を持つ) か */
  dataset: boolean
}

/** ディレクトリの中身 */
export interface Listing {
  path: string
  parent: string | null
  home: string
  entries: Entry[]
  truncated: boolean
}

/** リポジトリの ml-studio フォルダに置いた問題のファイルの 1 件 */
export interface RepositoryItem {
  /** 問題を作るときに送るファイルの名前 */
  file: string
  /** ファイルの場所 (絶対パス) */
  path: string
  /** ファイルに書いた問題の名前 (書いていなければ null) */
  name: string | null
  /** 読めない理由 (読めれば null) */
  error: string | null
}

/** リポジトリの ml-studio フォルダの中身 */
export interface RepositoryListing {
  /** リポジトリのフォルダ */
  path: string
  /** ml-studio フォルダの場所 */
  folder: string
  /** ml-studio フォルダがあるか (無いときと空のときで案内を分けるため) */
  exists: boolean
  /** 問題のファイル (ml-studio フォルダが無ければ空) */
  items: RepositoryItem[]
}

/** リポジトリから作った問題 (書いてあったデータを読めなかった理由も返す) */
export interface RepositoryProblem extends Problem {
  data_errors: string[]
}

/** 手元のデータを入れる前の確認 (コピーも読み込みもせずに, 拡張子, ファイルの数, 先頭の数行から決める) */
export interface DataCheck {
  /** 読めそうか */
  readable: boolean
  /** 読めない理由と直し方 (読めるなら null) */
  reason: string | null
  /** 読めても使わないものなどの通知の文 */
  notes: string[]
  /** 大きさの合計 (バイト) */
  bytes: number
  /** ファイルの数 */
  files: number
  /** ファイルが多く, 数え切らなかったか */
  truncated: boolean
  /** 入れるのにかかる秒の目安 [短い, 長い] (読めなければ null) */
  seconds: [number, number] | null
  /** 表を読むのに使うメモリのバイトの目安 [少ない, 多い] (表でなければ null) */
  memory: [number, number] | null
  /** そのままでは読めないが, 頂点と辺の表のフォルダとして, 列を選べば読めるかもしれないか */
  choosable?: boolean
}

/** Finder のダイアログで選ぶ種類 */
export type FinderKind = 'file' | 'folder'

/** Finder のダイアログを使えるか (macOS で osascript があるとき) */
export interface FinderInfo {
  available: boolean
}

/** Finder のダイアログで選んだ場所 (選ばずに閉じたら null) */
export interface FinderResult {
  path: string | null
}

/** 問いの種類 */
export type QuestionKind =
  | 'text'
  | 'number'
  | 'choice'
  | 'choices'
  | 'boolean'
  | 'column'
  | 'columns'
  | 'list'
  | 'numbers'
  | 'levers'
  | 'decision'
  | 'source'
  | 'baseline'
  | 'links'
  | 'uses'

/** 選択肢 (段のつなぎの問いでは value と label の代わりに part と output) */
export interface Choice {
  value: string
  label: string
  /** 前の段の名前 (段のつなぎの問いだけ) */
  part?: string
  /** 前の段の出力の列 (段のつなぎの問いだけ) */
  output?: string
  /** 相手をまとめる列の同じ値を同じ分割に入れるか (受け渡しの分割の名前だけ. ML-Quest の SPLITS の grouped) */
  grouped?: boolean
  /** 意思決定の型の欄 (意思決定の問いの選択肢だけ) */
  fields?: DecisionField[]
  /**
   * 選択肢の説明の文. 指標の選択肢では ML-Quest の metric_note の文 (範囲と, 1 に届かないことがある指標では
   * そのことを含む), テンプレートを選ぶ役割の選択肢では, そのテンプレートが使わない答え
   */
  note?: string
}

/** 意思決定の欄 (ML-Quest が返す. 名前, 説明, 要るか, 選んで書くなら選択肢) */
export interface DecisionField {
  key: string
  label: string
  required: boolean
  choices?: Choice[]
  /** 選ばないときの意味 */
  unset?: string
  /** 他の欄の値で要るかが決まる */
  when?: { key: string; equals: string }
  /** 数の並びの欄 (値段の候補. カンマで区切って書く) */
  list?: boolean
}

/** 要因と施策の 1 行 */
export interface Lever {
  cause: string
  lever: string
  ml: boolean
}

/** 意思決定の型と損得と制約 (ML-Inference の形. 値は数か列の名前か, 値段の候補の数の並び) */
export interface Decision {
  type: 'quantity' | 'select' | 'triage' | 'treat' | 'price' | 'order' | 'search' | 'move' | 'none'
  [field: string]: string | number | number[] | undefined
}

/** 問い (今の答え, 答えたか, 今要るかを含む) */
export interface Question {
  id: string
  section: number
  kind: QuestionKind
  title: string
  help: string
  required: boolean
  choices: Choice[]
  /** 選べる段の名前 (ほかの段から受け取るものの問いだけ) */
  parts?: string[]
  value: unknown
  /** ML-Quest が答えの値に付けた名前 (選択肢から外れた古い答えにも付く. 名前を付けられない値では無い) */
  value_label?: string
  answered: boolean
  applies: boolean
  /** 複数行の欄で答えるか (ML-Quest の問いの欄の形. 文の問いだけ真になりうる) */
  multiline: boolean
  /**
   * 任意でも流れの中で一度は問うか (ML-Quest の ask. 答えで後が変わる任意の問いだけ真).
   * 真なら, 必須の問いと同じく「次に答える問い」になり, 「答えない」を選べる
   */
  ask?: boolean
  /**
   * 答えで他の問いを出すか決める問いか (他の問いの条件が見る問い). 任意の問いでも ② 調整する欄に
   * 置かず ① に残す (答えで後の問いが変わり, 問題の形を決めるため)
   */
  gate?: boolean
  /**
   * 他の答えから自動で決まった答えか (課題の形の答えから入った役割と, 型か役割から決まった成果物).
   * 古いバックエンドでは無い
   */
  derived?: boolean
  /** 段に分けた問題での段の番号 (課題に 1 つの問いは null. 段が 1 つの問題では無い) */
  part?: number | null
  /** 書き方の見本 (式を書く問いだけが持つ) */
  examples?: { write: string; means: string }[]
  /** 式で使える名前と, その名前を書いた行か何かを表す文 (前の欄で名前を書いた式の問いだけが持つ) */
  known?: { name: string; text: string }[]
}

/** 確認の 1 件 */
export interface Finding {
  level: 'error' | 'warning' | 'info'
  id: string
  message: string
}

/** 節ごとの進み具合 */
export interface SectionProgress {
  number: number
  title: string
  answered: number
  required: number
}

/** 進み具合 */
export interface Progress {
  answered: number
  required: number
  sections: SectionProgress[]
}

/** 段の役割の, 型に依らない答え (ML-Quest のバージョン 2) */
export interface Part {
  role: string | null
  unit: string | null
  output: string | null
  target_kind: string | null
  target_source: string | null
  /** 正解が今の処理の出力なら, その処理の名前と設定 */
  target_process: { name: string; settings: string | null } | null
  method: string | null
}

/** 方策の守り (効果の見積もりで方策と答えたときだけ. ML-Found の make_guards と同じ名前) */
export interface Policy {
  /** 行動の範囲 (行動の下限と上限か, 選んでよい行動の番号を数で答えた文) */
  action_limits: string | null
  /** 1 歩ごとに方策の出力を止める条件 (文) */
  stop: string | null
  /** 外れたときの動き (stop, handover, action) */
  fallback: string | null
  /** fallback が action のときの決めた行動 */
  fallback_action: string | number | number[] | null
  /** 安全の違反の信号の名前 (答えていなければ cost) */
  safety_key: string | null
  /** 方策を使ってよいかと守りの範囲を決める人 */
  approver: string | null
  /** Gymnasium の環境の登録名 (答えていなければ null. 骨組みは自作の環境のテンプレートを書き出す) */
  env_id: string | null
}

/** ランキングの反応の表の列と並べる件数 (ランキングで学習するときだけ. ML-Quest の rank_of) */
export interface Rank {
  user: string | null
  item: string | null
  time: string | null
  /** 反応の強さの列 (答えていなければ null. 全ての行を反応とみなす) */
  reaction: string | null
  /** 表示だけのフラグの列 (答えていなければ null. 選んだ反応だけで学ぶ) */
  shown: string | null
  /** 提示の列 (答えていなければ null. 同じユーザーと時刻の行を 1 回の提示とみなす) */
  presentation: string | null
  /** ユーザーごとに並べる件数 (Recall@K と NDCG の K) */
  k: number | null
}

/** クラスタリングの群を作る列, 群の数と安定性の数え方 (クラスタリングで学習するときだけ. ML-Quest の group_of) */
export interface Group {
  /** 群を作る列の名前の並び */
  columns: string[]
  /** 行を見分ける列 (答えていなければ null. 群を作るのには使わない) */
  id: string | null
  /** 群の数 */
  k: number | null
  /** 群の安定性の数え方 (問いの選択肢の値. 種を変えるか標本を変えて作り直す) */
  stability: string | null
}

/** 異常の検知の列と度合いの決め方, 件数の上限 (異常の検知のときだけ. ML-Quest の受け渡しの anomaly) */
export interface Anomaly {
  /** 度合いの決め方 (問いの選択肢の値. autoencoder か distance) */
  score: string | null
  /** 異常の正解の列 (正解が無ければ null) */
  label: string | null
  /** 行の id の列 (答えていなければ null) */
  id: string | null
  /** 度合いに使う列の名前の並び */
  columns: string[]
  /** 人が 1 回に確かめる件数の上限 */
  capacity: number | null
  /** 評価の上位 K 件の K (件数の上限と同じ) */
  k: number | null
}

/** 効果の見積もりの処置, 結果, 列と上位の割合 (効果の見積もりのときだけ. ML-Quest の受け渡しの uplift) */
export interface Uplift {
  /** 処置の列 (配ったら 1, 配らなければ 0) */
  treatment: string | null
  /** 結果の列 */
  outcome: string | null
  /** 結果の種類 (問いの選択肢の値. binary か amount) */
  outcome_kind: string | null
  /** 行の id の列 (答えていなければ null) */
  id: string | null
  /** 効果の見積もりに使う列の名前の並び */
  columns: string[]
  /** 評価の上位 K 割の K (0 より大きく 1 以下) */
  k: number | null
  /** 効果の決め方 (t_learner は処置の群と対照の群の 2 つの予測, s_learner は処置の列を入力の終わりに足した 1 つの予測. 答えていなければ t_learner) */
  learner: string
}

/** 価格の最適化の値段, 売れた数, 原価, 商品と行の id と予測に使う列 (価格の最適化のときだけ. ML-Quest の受け渡しの price) */
export interface Price {
  /** 値段の列 */
  price: string | null
  /** 売れた数の列 */
  units: string | null
  /** 原価の列 (答えていなければ null) */
  cost: string | null
  /** 商品の id の列 (答えていなければ null. 行ごとに選ぶ) */
  product: string | null
  /** 行の id の列 (答えていなければ null) */
  id: string | null
  /** 売れ行きの予測に使う列の名前の並び (値段の列は含まない) */
  columns: string[]
}

/** 需要の予測と発注の列, 先の期間の日数と学ぶ水準 (需要の予測と発注のときだけ. ML-Quest の受け渡しの demand) */
export interface Demand {
  /** 商品の id の列 (発注の数を決める単位) */
  product: string | null
  /** 日付の列 (日ごと) */
  date: string | null
  /** 日ごとの売れた数の列 */
  units: string | null
  /** 在庫の数の列 (答えていなければ null. 在庫を 0 として発注する) */
  stock: string | null
  /** 行の id の列 (答えていなければ null) */
  id: string | null
  /** 需要の予測に使う商品の特徴の列の名前の並び */
  columns: string[]
  /** 先の期間の日数 */
  horizon: number
  /** 学ぶ分位点の水準 (小さい順. 0.5 と発注に使う水準 τ を含む) */
  levels: number[]
}

/** 推論の段階のたどり直しで数える守る指標 (列の予測で, 名前を答えたときだけ. ML-Quest の guard_of) */
export interface Guard {
  name: string
  unit: string | null
  /** lower (小さいほど良い) か higher */
  better: string | null
  /** しきい値 */
  line: number | null
  /** 測り方 (文) */
  measure: string | null
  /** たどり直しで数える量の名前 (ML-Inference の GUARD_COUNTS. 指さないか答えていなければ null) */
  counted?: string | null
}

/** 要る機能の入れ方 (ML-Found の登録簿 describe_requirements から) */
export interface FeatureInstall {
  /** pip で入るか, 公式の手順に従うか */
  kind: 'pip' | 'guide' | null
  command: string | null
  /** ML-Found に足す依存として入れるコマンド */
  extra_command: string | null
  url: string | null
}

/** 要る機能 1 つ (ML-Quest の required_features. 受け渡しの前から出る) */
export interface FeatureRequirement {
  name: string
  /** ML-Quest の FEATURES の名前 */
  label: string
  description: string | null
  /** 入れ方 (ML-Found が無ければ null) */
  install: FeatureInstall | null
  note: string | null
  /** 入れ方の出どころ */
  source: 'ml_found' | 'ml_quest'
}

/** 後ろの段階ごとの値 (列の予測でなければ, data の目的の列, タスク, 分割は null) */
export interface Handoff {
  part: Part
  /**
   * 課題の形の答え (ML-Quest の form_of. 形を書いていなければ null. 古い受け渡しには無い).
   * own は合うテンプレートが無いか, texts は値 value を画面の言葉にしたもの
   */
  form?: {
    own: boolean
    items: { id: string; name: string; value: unknown; texts: string[] }[]
  } | null
  /** 段に分けた問題で, 段のつなぎ (ML-Quest の part_link. 段が 1 つなら無い). final は, その段が最後かどうか */
  chain?: { final: boolean } | null
  data: {
    target: string | null
    task: string | null
    time_column: string | null
    series_by: string[]
    split: string | null
    /** 同じ相手の行をまとめる列 (分割をまたがせない) */
    group_column?: string | null
    /** ファイルの組の役割で, 件の id ごとのグループの名前 (無ければ null) */
    groups?: Record<string, string> | null
    /** 過去の値の列に使ってよい最も小さいずらし幅 (時系列の予測だけ) */
    min_lag: number | null
    known: string[]
    drop: string[]
    /** データの場所と ML-EDA の読み方 (入れていなければ null) */
    source: {
      source: string
      loader: string | null
      options: Record<string, unknown> | null
    } | null
    /** 書き出したプロジェクトのデータセットの保存場所 (絶対パス. 書き出していなければ null) */
    project_dataset?: string | null
    /** 行の id の列 (異常の検知, 効果の見積もり, 価格の最適化, 需要の予測と発注だけ. 答えていなければ null) */
    id?: string | null
    /** 正解の欠けた行の扱い (異常の検知で正解の列があれば normal, 効果の見積もり, 価格の最適化, 需要の予測と発注は drop) */
    unlabeled?: string | null
    /** 処置の列 (効果の見積もりだけ) */
    treatment?: string | null
    /** 結果の種類 (効果の見積もりだけ. binary か amount) */
    outcome_kind?: string | null
    /** 値段の列 (価格の最適化だけ) */
    price?: string | null
    /** 原価の列 (価格の最適化だけ. 答えていなければ null) */
    cost?: string | null
    /** 商品の id の列 (価格の最適化と需要の予測と発注だけ. 価格の最適化では答えていなければ null) */
    product?: string | null
    /** 日付の列 (需要の予測と発注だけ) */
    date?: string | null
    /** 在庫の数の列 (需要の予測と発注だけ. 答えていなければ null) */
    stock?: string | null
    /** 先の期間の日数 (需要の予測と発注だけ) */
    horizon?: number | null
  }
  model: {
    task: string | null
    outputs: number | null
    role: string | null
    target_kind: string | null
    /** 役割に合うモデルの作成・選定のテンプレート (ML-ModelControl の同梱の例の名前. 作り方が一から学習でないか, 合う例が無ければ null) */
    example: string | null
    /** 書き出したプロジェクトのモデルの定義の保存場所 (絶対パス. 書き出していなければ null) */
    project_model_spec?: string | null
  }
  /**
   * metric は最良を選ぶ指標 (その他なら, 書き出すテンプレートが記録する代わりの指標). other はその他の指標の
   * 名前と向き (その他でなければ null). 距離に基づく異常スコア (学習しない) なら 4 つとも null
   */
  training: {
    metric: string | null
    monitor: string | null
    mode: string | null
    other: { name: string; better: 'lower' | 'higher' } | null
    role: string | null
    target_kind: string | null
  }
  inference: {
    decision: Decision | null
    conclusion: Record<string, unknown>
    horizon: number | null
    /** 何期先の当て方 (point は N 期先だけ, range は 1〜N 期先の全て. 時系列の予測でなければ null. 古い受け渡しには無い) */
    horizon_mode?: 'point' | 'range' | null
    /** 守る指標 (列の予測でなければ null) */
    guard?: Guard | null
  }
  /** 要る機能の名前 (ML-Quest の FEATURES) */
  requires: string[]
  /** 方策の守り (方策でなければ null) */
  policy: Policy | null
  /** ランキングの反応の表の列と件数 (ランキングで学習しなければ null) */
  rank?: Rank | null
  /** クラスタリングの群を作る列, 群の数と安定性の数え方 (クラスタリングで学習しなければ null) */
  group?: Group | null
  /** 異常の検知の列と度合い (異常の検知でなければ null) */
  anomaly?: Anomaly | null
  /** 効果の見積もりの処置, 結果, 列と上位の割合 (効果の見積もりでなければ null) */
  uplift?: Uplift | null
  /** 価格の最適化の列 (価格の最適化でなければ null) */
  price?: Price | null
  /** 需要の予測と発注の列, 期間と水準 (需要の予測と発注でなければ null) */
  demand?: Demand | null
  /** 書き出したプロジェクト (書き出していなければ path は null) */
  project?: { path: string | null }
}

/** 書き出した学習のプロジェクトの記録 (ML-Quest の record_project. どれも絶対パス) */
export interface ProjectRecord {
  path: string | null
  /** train.py がデータセットを読む場所 (config の data.dataset) */
  dataset: string | null
  /** train.py がモデルの定義を読む場所 (config の model.spec. 書いていなければ null) */
  model_spec: string | null
}

/** 骨組みの型 (ML-Quest の SKELETON_TYPES) */
export type SkeletonType =
  | 'policy'
  | 'rank'
  | 'group'
  | 'anomaly'
  | 'uplift'
  | 'price'
  | 'demand'
  | 'table'
  | 'compose'
  | 'generate'
  | 'items'
  | 'assembly'
  | 'column'

/** 課題の形の答えの 1 つ (axis は成果物, 入力データなどの答えた所. 名前はどれも画面の言葉) */
export interface FormValue {
  axis: string
  axis_name: string
  value: string
  label: string
}

/**
 * 課題の形の答えをテンプレートが使えるか. used は今の候補のテンプレートが使う, apart は使うテンプレートがあるがほかの答えとの
 * 組み合わせではまだ使えない, absent は使うテンプレートが 1 つも無い, own_words は自分の言葉の答えなので判定できない
 */
export type FormState = 'used' | 'apart' | 'absent' | 'own_words'

/** 段で使う, 課題の形の答えの 1 つ */
export type StageValue = Pick<FormValue, 'value' | 'label'>

/** 出すものごとに分けた段の案の 1 つ */
export interface FormStage {
  /** この段が出すものの形 (値と画面の名前) */
  shapes: string[]
  labels: string[]
  /** この段で使う, 成果物と手がかり (段ごとに選び直すものが無いか, 始点のテンプレートが無ければ空) */
  keeps: StageValue[]
  clues: StageValue[]
  /** この段の始点にするテンプレートの役割 (無ければ null) */
  role: string | null
  role_name: string | null
  /** この段だけの課題にすれば, 答えの全てを使うテンプレートがあるか */
  ready: boolean
}

/** 課題の形の答えで学習のコードを書き出せるかと, 書き出せないときに足りないもの (ML-Quest の form_support) */
export interface FormSupport {
  /**
   * ready は答えの全てを使うテンプレートがある, partial は近いテンプレートがあるが使わない答えがある, stages と some_stages は
   * 段に分ければ出すものの全てか一部を学べる, untrained は学習しない, missing は始点にできるテンプレートも無い
   */
  status: 'ready' | 'partial' | 'stages' | 'some_stages' | 'untrained' | 'missing'
  /** 使えるか始点にできるテンプレートと, そのテンプレートが使わない答え (答えた所の名前から値) */
  templates: {
    role: string
    role_name: string
    kind: string | null
    unused: Record<string, string[]>
  }[]
  values: (FormValue & { state: FormState })[]
  /** テンプレートが要るのに, 答えに無いもの */
  needs: FormValue[]
  /** 段の分け方 (stages と some_stages のときだけ. ほかでは空). 後ろに置く段があるので, 並べ替えない */
  stages: FormStage[]
  /** テンプレートが出せないものなど, ready でも必ず見せる注意の文 (ほかでは空) */
  notes: string[]
  /** 結論の文 */
  text: string
  /** 次にできることの文 */
  next: string[]
}

/** 前の問題から引き継いだ環境 (env.py と, 環境が読むファイル) */
export interface CarriedEnvironment {
  /** 前の問題で学習に使った環境のコピーか (偽なら, 前のプロジェクトにあった env.py だけ) */
  trained: boolean
  /** env.py のほかのファイルの数 */
  others: number
  /** 環境が使うのに引き継いでいない, 使う人がコピーするファイル */
  left: string[]
}

/** 問題の設定の全て */
export interface Problem {
  id: string
  name: string
  created_at: string | null
  updated_at: string | null
  uses_ml: boolean | null
  questions: Question[]
  progress: Progress
  findings: Finding[]
  summary: string[]
  handoff: Handoff | null
  handoff_error: string | null
  /** 要る機能と入れ方 (答えの途中から. 学習・評価の段階の準備) */
  requires: FeatureRequirement[]
  ready: boolean
  /**
   * 学習のプロジェクトの骨組みを組めるか (機械学習を使い, 骨組みを組めない直すところが無く,
   * ML-Quest が骨組みを書ける役割と答え. 決まりは ML-Quest の project_error だけが持ち,
   * 画面はコピーしない. 受け渡せるかは条件にしない)
   */
  exportable: boolean
  /** 骨組みを組めない理由 (ML-Quest の project_error の文) */
  export_error: string | null
  /** 前の問題から引き継いだ環境 (無いか, 書き出す学習のコードが使わなければ null) */
  environment?: CarriedEnvironment | null
  /**
   * 書き出す骨組みの型 (ML-Quest の skeleton_type. 機械学習を使わないときは null).
   * 書き出すダイアログの説明の文の出し分けだけに使う
   */
  skeleton_type: SkeletonType | null
  /** 入れたデータが列を読める表のファイルか (ディレクトリのデータセットは false) */
  data_table: boolean
  /**
   * データの分析の段階が要るか (ML-Quest の stage_needs. シミュレータで集める方策では false).
   * 段に分けた問題では段ごとの parts の値を見る. 古いバックエンドでは無い
   */
  data_needed?: boolean
  /**
   * 一から学習するか学習済みの重みを元に学ぶ列の予測で, データセットの入力の種類 (table や image など) ごとの
   * モデルの作成・選定のテンプレート (ML-Quest の column_model_example. 画面に出す順. 当たらなければ空).
   * テンプレートはモデルの作成・選定の段階が書き出したデータセットの入力の種類から選ぶ
   */
  column_examples?: Record<string, string>
  /**
   * 書き出すときに残っている直すところ (ML-Quest の open_errors. 問題の設定の確認と入れた
   * データの確認の error. 書き出せないときは空). 残っていれば「それでも書き出す」の確認が要る
   */
  open_errors: Finding[]
  /** 書き出した学習のプロジェクト (書き出していなければ null) */
  project?: ProjectRecord | null
  /** 手元のデータを読み方を決めて入れたか (段に分けた問題では段ごとの parts の値を見る) */
  shaped?: boolean
  /** グラフとして読んだデータのグラフの枚数 (グラフでなければ null. 段に分けた問題では段ごとの parts) */
  graph_count?: number | null
  /** 組として読んだ画像, 音声, 点群のフォルダ (組でなければ null. 段に分けた問題では段ごとの parts) */
  pairs?: FolderPairs | null
  /**
   * 数値の配列の名前と 1 件の形 (配列でなければ null. 段に分けた問題では段ごとの parts).
   * 古いバックエンドでは無い
   */
  arrays?: ArrayShape[] | null
  /**
   * 元にする公開のモデルと層 (ML-Studio で選んで書く. 無ければ null. 段に分けた問題では段ごとの parts).
   * 古いバックエンドでは無い
   */
  base?: ChosenBase | null
  /**
   * 書き出した後にすることの並び. 画面が自分の文を持つ課題では null. 段に分けた問題では段ごとの parts の
   * 値を見る. 古いバックエンドでは無い
   */
  next_steps?: NextStep[] | null
  /** 実験の名前を省略したときに使う名前 (書き出せなければ null). 古いバックエンドでは無い */
  default_name?: string | null
  /** 機械学習を使わないと決めて終えたか */
  finished: boolean
  /**
   * 合うテンプレートの無い課題か (役割の答えが「合うテンプレートは無い」. 段に分けた問題では全ての段がそうか). 学習の
   * プロジェクトは書き出さず, 書いた課題の形を残して終える. 古いバックエンドでは無い
   */
  own?: boolean
  /**
   * 課題の形の答えで学習のコードを書き出せるか (成果物, 出すものの形, 手がかりに答えるまでは null.
   * 段に分けた問題では null で, 段ごとの parts の値を見る). 古いバックエンドでは無い
   */
  support?: FormSupport | null
  /** 合うテンプレートの無い課題の形を書き終えたか (必須の問いと直すところが残っていないか) */
  written?: boolean
  /** ファイルに書いてあるバージョン (古いバージョンは ML-Quest が移して読み, 次の保存で今のバージョンに) */
  file_version: number | null
  /** 問題のファイルの中身のハッシュ値 (他のアプリが書き換えたことに気付くため) */
  version: string
  /**
   * 流れで問う任意の問いのうち「答えない」を選んだ問い (ML-Studio の「次にすること」も, この問いを
   * 飛ばす). 古いバックエンドでは無い
   */
  declined?: string[]
  /**
   * 1 の節から順に答え終えた最後の節 (まだ 1 の節も終えていなければ 0). 要点の進み具合に使う.
   * 問題の一覧の through と同じく, バックエンドの answered_through が数える
   */
  through: number
  /** 書き出しに要る問いの残りの数 (全ての節を終えていれば 0. 流れで問う任意の問いは数えない. 節の一覧の「残り」の合計) */
  left: number
  /** 段に分けた問題の段ごとの様子 (段が 1 つの問題では空) */
  parts: ProblemPart[]
  /** 作れなかった画面の値 (無ければ空). 古いバックエンドでは無い */
  failed?: ViewFailure[]
  /**
   * 入れたデータの読み直しが要る段. データを入れた後に, 時刻の列や入力データのような, 読み方に関わる答えが
   * 変わった段で, 読み直しが要らなければ空. 古いバックエンドでは無い
   */
  reread?: RereadPart[]
  /**
   * 段ごとの型 (段の順に並ぶ. 段が 1 つの問題と, 役割にまだ答えていない問題では, 要素は 1 つ).
   * 古いバックエンドでは無い
   */
  part_types?: PartTypePair[]
}

/** 作れなかった画面の値の 1 つ */
export interface ViewFailure {
  /** 作れなかった値を見分ける名前 ('findings' は確認の一覧) */
  key: string
  /** 画面に出す値の名前 */
  name: string
  /** 作れなかった理由の文 */
  reason: string
}

/** 入れたデータの読み直しが要る段 */
export interface RereadPart {
  /** 段の番号 (段が 1 つの問題では null) */
  part: number | null
  /**
   * 読み方に関わる答えが変わった問い. 読み直している間は, 終われば消える「直す」が付くことがあるので,
   * この問いの「直す」は出さない
   */
  ids: string[]
  /** どのデータを何の答えで読み直すかを表す文字列. 同じなら, 読めなかった読み直しを自動で繰り返さない */
  key: string
}

/** 入れたデータを読み直した結果 */
export interface RereadResult {
  view: Problem
  /** 変わった項目の文 (「時刻の間隔: 1 日 → 31 日」の形) */
  changes: string[]
}

/** 書き出した後にすることの 1 つ (ML-Quest の next_steps) */
export interface NextStep {
  /** 手順を進める段階 */
  stage: 'data' | 'model' | 'train' | 'infer'
  text: string
  /** しなくても次に進めるか */
  optional: boolean
}

/** 段の型の 1 つ (ML-Quest の PART_TYPES の項目) */
export interface PartType {
  value: string
  /** 型の名前 */
  label: string
  /** 説明の 1 行 */
  description: string
  /** カードに出す, 型が入れる答えの一覧 (「役割: 予測する」の形) */
  shown: string[]
}

/** 段で選んでいる型 (ML-Quest の part_type) */
export interface PartTypeState {
  /** 選んでいる型の値 (まだ選んでいないか 1 つずつ答える形なら null) */
  value: string | null
  /** 型を選んだ記録が段にあるか (偽なら記録は無く, 答えが全て型と同じなので, その型を選んだ形で出す) */
  chosen: boolean
  /** 1 つずつ答える形か */
  manual: boolean
  /** 型が答えを入れる問いの識別子 */
  keys: string[]
  /** keys のうち, 型から外れた答えの問い */
  changed: string[]
}

/** 段で選べる型と, 選んでいる型の組 */
export interface PartTypePair {
  types: PartType[]
  state: PartTypeState
}

/** 元にする公開のモデルと層. 使う人は直さず, 読むだけ */
export interface ChosenBase {
  /** モデルの名前と層の言い方 (someone/speech の 6 番目の層の後 (層 6) など) */
  text: string
  /** 配布元での変更の番号 (無ければ null) */
  revision: string | null
  /** モデルに渡すデータの種類の名前 */
  kind_name: string
  /** その層から組むテンプレートの名前 (今の答えと入れたデータで使わなければ null) */
  example: string | null
  /** データの分析の手順の下書きも, その層に合わせて作るか (レシピを反映してあれば偽) */
  drafted: boolean
}

/** 組として読むファイルの種類 */
export type PairKind = 'image' | 'audio' | 'pointcloud'

/** フォルダに分けた画像, 音声, 点群を, 同じ名前どうしの組として読んだときの読み方 */
export interface FolderPairs {
  /** 1 件ずつのデータにした側の種類 */
  kind: PairKind
  /** 組の数 */
  count: number
  /** 式で使う名前と, その名前で使うフォルダと, 中のファイルの種類 (古いバックエンドでは無い) */
  items: { name: string; folder: string; kind?: PairKind }[]
}

/** 数値の配列の, 元の名前と 1 件の形 */
export interface ArrayShape {
  name: string
  shape: number[]
}

/** 段に分けた問題の 1 つの段の受け渡しと書き出しの様子 (Problem の同じ名前の項目の段の分) */
export interface ProblemPart {
  index: number
  /** 段の名前 */
  name: string | null
  /** 最終の答えを決める最後の段か */
  final: boolean
  /** 合うテンプレートの無い段か (学習のプロジェクトを書き出さない). 古いバックエンドでは無い */
  own?: boolean
  /** この段の課題の形の答えで学習のコードを書き出せるか. 古いバックエンドでは無い */
  support?: FormSupport | null
  /** 段の筋道の文 (ML-Quest の describe に段を渡した結果). 古いバックエンドでは無い */
  summary?: string[]
  handoff: Handoff | null
  handoff_error: string | null
  exportable: boolean
  export_error: string | null
  skeleton_type: SkeletonType | null
  data_table: boolean
  /** データの分析の段階が要るか (ML-Quest の stage_needs). 古いバックエンドでは無い */
  data_needed?: boolean
  column_examples?: Record<string, string>
  open_errors: Finding[]
  project?: ProjectRecord | null
  requires: FeatureRequirement[]
  /** 手元のデータを読み方を決めて入れたか */
  shaped?: boolean
  /** グラフとして読んだデータのグラフの枚数 (グラフでなければ null) */
  graph_count?: number | null
  /** 組として読んだ画像, 音声, 点群のフォルダ (組でなければ null) */
  pairs?: FolderPairs | null
  /** 数値の配列の名前と 1 件の形 (配列でなければ null). 古いバックエンドでは無い */
  arrays?: ArrayShape[] | null
  /** 元にする公開のモデルと層 (無ければ null). 古いバックエンドでは無い */
  base?: ChosenBase | null
  /** 書き出した後にすることの並び (画面が自分の文を持つ段では null). 古いバックエンドでは無い */
  next_steps?: NextStep[] | null
  /** 実験の名前を省略したときに使う名前. 古いバックエンドでは無い */
  default_name?: string | null
}

/** 一覧の 1 行 */
export interface ProblemItem {
  id: string
  name: string
  updated_at: string | null
  uses_ml: boolean | null
  progress: Progress
  ready: boolean
  finished: boolean
  /** 合うテンプレートの無い課題の形を書き終えたか (古いバックエンドでは無い) */
  written?: boolean
  errors: number
  /** 段に分けた問題の段の名前 (段が 1 つの問題では空) */
  parts?: (string | null)[]
  /** 1 の節から順に答え終えた最後の節 (まだ 1 の節も終えていなければ 0. 問題の応答の through と同じ値) */
  through: number
  /** 書き出しに要る問いの残りの数 (全ての節を終えていれば 0. 流れで問う任意の問いは数えない. 節の一覧の「残り」の合計) */
  left: number
  /** 作れなかった画面の値 (無ければ空). 古いバックエンドでは無い */
  failed?: ViewFailure[]
}

/** 節, 問題の設定の形のバージョン, 受け渡しの分割など */
export interface Info {
  format_version: number
  sections: { number: number; title: string }[]
  /** このアプリを動かしているユーザーのホーム (場所を ~ から書くため) */
  home: string
  /** 学習のプロジェクトの書き出し先の既定の親 (環境変数 ML_PATHFINDER_PROJECTS か ~/ml-projects の実パス) */
  projects_dir: string
  /** 受け渡しの分割の値と説明 (ML-Quest の SPLITS) */
  splits: Choice[]
  /** 意思決定の型ごとの, 幅を渡せる損得と制約の項目 (ML-Quest の SENSITIVITY_FIELDS) */
  sensitivity_fields: Record<string, string[]>
}

/** 画面に出す名前の表 (GET /api/names) */
export interface Names {
  /** 前処理の手順の名前 (ML-EDA の STEP_NAMES. キーは手順の op) */
  steps: Record<string, string>
  /** データの種類の名前 (ML-EDA の KIND_NAMES. キーはデータの kind) */
  kinds: Record<string, string>
  /** 読み込みの設定の名前 (ML-EDA の OPTION_NAMES. キーは読み込みに渡す options の名前) */
  options: Record<string, string>
  /** 手順の引数の名前 (ML-EDA の PARAM_NAMES. キーは引数の名前) */
  params: Record<string, string>
  /** 意思決定の欄の名前 (ML-Quest の DECISION_FIELD_NAMES. キーは欄の key) */
  decision_fields: Record<string, string>
  /** 意思決定の型ごとに名前の変わる欄 (ML-Quest の DECISION_TYPE_FIELD_NAMES. 型ごとの辞書) */
  decision_type_fields: Record<string, Record<string, string>>
  /** 効果の単位の名前 (ML-Quest の EFFECT_UNIT_NAMES. キーは結果の種類 binary と amount) */
  effect_units: Record<string, string>
  /** 意思決定の型の名前 (ML-Quest の DECISION_TYPE_NAMES. キーは action.decision.type) */
  decision_types: Record<string, string>
  /** 指標の名前 (ML-Quest の METRIC_NAMES. キーは evaluation.metric と学習の記録の名前) */
  metrics: Record<string, string>
  /** 式に使える関数の一覧 (ML-Quest の formula_functions). 古いバックエンドでは無い */
  formula_functions?: FormulaFunction[]
}

/** 式に使える関数の 1 つ */
export interface FormulaFunction {
  name: string
  /** 式として読める書き方の例 */
  write: string
  means: string
}

/** 骨組みの書き出しの結果 */
export interface ProjectResult {
  path: string
  files: string[]
  /** 前の問題から引き継いだ env.py を置かずに, 既にある env.py を残したか */
  kept_environment?: boolean
  /** 問題の設定に保存したプロジェクトの記録 */
  project: ProjectRecord
}

/** データからの答えの候補 */
export interface Suggestion {
  id: string
  values: string[]
  reason: string
}

/**
 * 入れたデータからの概要, 答えの候補, 確認 (ML-EDA のバージョン 2 のデータセットは表でないので,
 * 概要は null で, 件数と正解の種類, 合わない理由, 検証用の分割が無いことを確認で通知する)
 */
export interface Insight {
  overview: {
    rows: number
    columns: number
    kind: string
    /** 大きなデータを見本の行で分析したか */
    sampled: boolean | null
    sample_rows: number | null
    start: string | null
    end: string | null
    interval_seconds: number | null
  } | null
  suggestions: Suggestion[]
  findings: Finding[]
  /** 今のやり方の損か得 (書いていなければ null) */
  baseline?: { kind: string; total: number; per_30_days: number | null; sentence: string } | null
}

/** 振り分けのやり方 (今のやり方と, 予測の要らない素朴なやり方) */
export type TriagePlan = 'current' | 'none' | 'all'

/** 1 つの損得の値の組での結論 (ML-Quest の decision_sensitivity) */
export interface SensitivityOutcome {
  /** 決め方の値 (列で書いた値があれば null) */
  rule: number | null
  /** 対象を選ぶ型で, 得になる対象がありうるか (対象を選ぶ型だけ) */
  acts?: boolean | null
  /** 件数の上限 (量を決める型には無い. 上限が無ければ null) */
  limit?: number | null
  /** データの上のやり方ごとの損 (求めなければ無い) */
  loss?: Partial<Record<TriagePlan, number>>
  per_30_days?: Partial<Record<TriagePlan, number>> | null
  /** 振り分けで損の最も小さいやり方と, その名前 */
  best?: TriagePlan
  best_label?: string
}

/** 1 つの項目を幅の中で変えた結論 */
export interface SensitivityField {
  field: string
  label: string
  points: (SensitivityOutcome & { value: number })[]
  /** 決め方の値と今のやり方の損の振れ幅 (求めなければ null) */
  swing: { rule: number | null; loss: number | null }
  sentence: string
}

/** 損得の値の幅から求めた結論の変わり方 */
export interface Sensitivity {
  type: 'quantity' | 'select' | 'triage'
  /** 決め方の値の名前 */
  rule: string
  base: SensitivityOutcome
  fields: SensitivityField[]
  /** 損を求めた行の数と日数 (求めなければ null) */
  data: { rows: number; days: number | null } | null
  notes: string[]
}

/** 段階の進捗 (GET /progress. partial は答えていない必須の問いを残して書き出した途中) */
export interface StageProgress {
  state: 'none' | 'partial' | 'done' | 'stale'
  summary: string
  back: null
  /** 次にすること. part は段に分けた問題で指す段の名前 (段が 1 つの問題には無い) */
  next: { label: string; detail: string; path: string | null; part?: string } | null
}

/** 「読み方を決める」の列ごとの案 (ML-EDA の suggest_shape の columns) */
export interface ShapeColumn {
  /** 左端を 0 とする列の位置 */
  position: number
  /** 列の名前の行の文字 */
  header: string
  /** 補足の行の文字 (気象庁の品質情報など) */
  note: string
  /** 見本の値 */
  values: string[]
  /** 案で使うか */
  used: boolean
}

/** 読み方の案 (ML-EDA の suggest_shape の戻り値) */
export interface Shape {
  encoding: string
  sep: string
  /** 先頭の行をセルに分けたもの (空行は空の並び) */
  rows: string[][]
  /** おすすめの設定 (header_row, data_start, columns, names, headers) */
  options: Record<string, unknown>
  /** 設定なしでは読めないか, 読み違えるか */
  needed: boolean
  columns: ShapeColumn[]
}

/** 読み方の案と, 入れたデータの今の読み方 */
export interface ShapeResult {
  /** CSV でないか, 表の形の行が見つからなければ null */
  shape: Shape | null
  /**
   * 入れたデータの今の読み方. 場所を渡したときは, 段に分けた問題で同じファイルを入れた他の段の
   * 読み方 (無ければ null)
   */
  options: Record<string, unknown> | null
  /** options を取った他の段の番号 (無ければ null) */
  from_part: number | null
  /**
   * 頂点と辺の表として読むときに選べる列 (表のファイルの名前ごと). フォルダと, グラフとして読んで
   * 入れたファイル以外は空
   */
  tables?: Record<string, string[]>
}
