import { createContext, Fragment, useContext, useState, type ReactNode } from 'react'

import type { Choice, Decision, Handoff, Problem } from '../../api/types'
import { Badge, Card } from '../../components/common'
import { useShortPath } from '../../lib/useShortPath'
import { STAGE_NAMES } from '../../lib/stage'
import { useDecisionFieldName, useKindName, useNameOf } from '../../lib/useNames'

/** 欄の「詳しく」を開いているか (答えで欄の形が替わっても, 開いたままにするため) */
const OpenContext = createContext<{ open: boolean; setOpen: (open: boolean) => void }>({
  open: false,
  setOpen: () => {},
})

/**
 * 渡せるときの欄. 要点 (状態のラベルと 1 文) を出し, 段階ごとの値は「詳しく」に畳む
 * (値の並びが長く, ③ 詳しく見る欄を埋めるため)
 */
function HandoffShell({ children }: { children: ReactNode }) {
  const { open, setOpen } = useContext(OpenContext)
  return (
    <Card title="後続の段階に渡す値">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="done">渡せる</Badge>
        <span className="text-sm text-ink-2">
          {STAGE_NAMES.data}から{STAGE_NAMES.infer}までに渡す値です。
        </span>
      </div>
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)} className="mt-3">
        <summary className="cursor-pointer text-sm font-medium">詳しく</summary>
        <dl className="mt-3 flex flex-col gap-3 text-sm">{children}</dl>
      </details>
    </Card>
  )
}

/** 役割の問いの識別子の頭 (ML-Quest のバージョン 2. 役割は今は 1 つ) */
const PART = 'ml.parts.0'

/** 意思決定しない予測で, 予測の使い道ごとに何が起きるか (ML-Quest の筋道の文と同じ言い方) */
const NONE_REASONS: Record<string, string> = {
  human: '人が予測を見て決める',
  rule: '決まりで決める損得が未入力',
  system: '予測を次の仕組みに渡す',
  model: '予測を次の機械学習に渡す',
  deliver: '予測をそのまま届ける',
}

/**
 * 意思決定しない予測の文. 「しない」を繰り返さず「なし」とし, 括弧に予測の使い道を書く.
 * 最後でない段は次の段に渡す. 使い道を答えていないか, 今は要らない答え (applies が偽) なら括弧を付けない
 */
function noneText(problem: Problem, handoff: Handoff): string {
  // ML-Quest と同じく, 今は要らない問いの古い答えは使わない
  const question = problem.questions.find((q) => q.id === `${PART}.consumer`)
  const consumer = question?.applies ? question.value : null
  const reason =
    handoff.chain?.final === false
      ? '予測を次の段に渡す'
      : typeof consumer === 'string'
        ? NONE_REASONS[consumer]
        : undefined
  return reason ? `なし (${reason})` : 'なし'
}

/** 問いの選択肢 (ML-Quest が返すもの) */
function choicesOf(problem: Problem, id: string): Choice[] {
  return problem.questions.find((question) => question.id === id)?.choices ?? []
}

/** 選択肢の短い名前 (説明の括弧の前まで) */
function shortLabel(choices: Choice[], value: string): string {
  return choices.find((choice) => choice.value === value)?.label.split(' (')[0] ?? value
}

/** 相手をまとめる列の役目 (分割の grouped から. 分からなければ null) */
function groupRole(splits: Choice[], split: string | null): string | null {
  const grouped = splits.find((choice) => choice.value === split)?.grouped
  if (grouped === undefined) return null
  return grouped ? '同じ値を同じ分割に' : '分割をまたぐ重なりを確認する'
}

/** 役割の問いの答えの短い名前 (答えが無ければ null) */
function partLabel(problem: Problem, key: string, value: string | null): string | null {
  return value === null ? null : shortLabel(choicesOf(problem, `${PART}.${key}`), value)
}

/** 1 行の値 (コードの形) */
function Code({ children, title }: { children: string; title?: string }) {
  // 長い値 (データの場所など) は欄の中で折り返す
  return (
    <code
      title={title}
      className="rounded bg-surface-2 px-1 font-mono text-xs [overflow-wrap:anywhere]"
    >
      {children}
    </code>
  )
}

/** 場所はホームの下を ~ にした短い形で出し, 全体のパスは title で見せる */
function PathCode({ path }: { path: string }) {
  const short = useShortPath()
  return <Code title={path}>{short(path)}</Code>
}

/** 値が無いときの表示 (「-」. 理由は後ろに小さな字で添える) */
function Absent({ reason }: { reason?: string }) {
  return (
    <span className="text-ink-3">
      -
      {reason && (
        <>
          {' '}
          <span className="text-xs">({reason})</span>
        </>
      )}
    </span>
  )
}

/** 名前の並び */
function Names({ names }: { names: string[] }) {
  if (!names.length) return <Absent />
  return (
    <span className="flex flex-wrap gap-1">
      {names.map((name) => (
        <Code key={name}>{name}</Code>
      ))}
    </span>
  )
}

/** 学習・評価の段階に渡す, 監視する指標と向き (その他の指標は置き換えた指標と, 記録しないこと) */
function TrainingRow({ problem }: { problem: Problem }) {
  const training = problem.handoff?.training
  // 既製のモデルをそのまま使うと学習しない (監視する指標が無い)
  if (!training || training.monitor === null) return null
  const metric = problem.questions.find((q) => q.id === `${PART}.evaluation.metric`)
  // その他の指標は雛形が記録しないので, 受け渡しは代わりの指標 (ML-Quest の stand_in_metric)
  const other = training.other
  // 指標の名前を言葉でも添える (選択肢の説明の括弧の前まで). 同じ値 (loss など) でも役割ごとに
  // 説明が違うので, 今の答えに合う選択肢 (ML-Quest の choices_of が絞ったもの) から, 問いが要り,
  // 答えが渡す指標と同じか, その他で置き換えたときだけ探す
  const words =
    !metric?.applies || (metric.value !== training.metric && !other)
      ? null
      : (metric.choices.find((choice) => choice.value === training.metric)?.label.split(' (')[0] ??
        null)
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.train}</dt>
      <dd className="flex flex-col gap-1">
        <span className="flex flex-wrap items-center gap-1">
          監視する指標 <Code>{training.monitor}</Code>
          {words && ` (${words})`}
        </span>
        {training.mode !== null && (
          <span className="flex flex-wrap items-center gap-1">
            監視の向き <Code>{training.mode}</Code> ({training.mode === 'max' ? '大きい' : '小さい'}
            ほど良い)
          </span>
        )}
        {other && (
          <span className="text-xs text-ink-2">
            その他の指標 <Code>{other.name}</Code>{' '}
            {'は書き出す学習のスクリプトが記録しないので、候補の指標 '}
            <Code>{training.monitor}</Code>
            {' に置き換えて渡します。'}
          </span>
        )}
      </dd>
    </div>
  )
}

/** 列の予測の雛形の候補を出す入力の種類の順 (名前は ML-EDA の KIND_NAMES を /api/names で受け取る) */
const INPUT_KINDS = ['table', 'image', 'text', 'pointcloud'] as const

/** 既製の重みを元に学ぶ作り方 (ML-Quest の BASED_METHODS) */
const BASED_METHODS = new Set(['head', 'partial', 'finetune'])

/**
 * モデルの作成・選定の雛形 (役割に合う ML-ModelControl の同梱の例の名前). 一から学習するか
 * 既製の重みを元に学ぶ列の予測は, データセットの入力の種類ごとの候補を出す (モデルの作成・選定の
 * 段階が書き出したデータセットから選ぶため). 無ければ理由を言葉で出す
 */
function ModelExample({ problem }: { problem: Problem }) {
  const kindName = useKindName()
  const handoff = problem.handoff
  if (!handoff) return null
  const example = handoff.model.example
  if (example)
    return (
      <span className="flex flex-wrap items-center gap-1">
        {STAGE_NAMES.model}の雛形: <Code>{example}</Code> ({STAGE_NAMES.model}の段階で開ける例)
      </span>
    )
  const candidates = INPUT_KINDS.flatMap((kind) => {
    const name = problem.column_examples?.[kind]
    return name ? [{ kind, label: kindName(kind), name }] : []
  })
  const table = candidates.find((item) => item.kind === 'table')
  const text = candidates.find((item) => item.kind === 'text')
  // 入れたデータが表のファイルなら, 表の雛形を開く. 表の中の文の列を文として読むと
  // 文の雛形になるので, それも添える
  if (problem.data_table && table)
    return (
      <span className="flex flex-wrap items-center gap-1">
        {STAGE_NAMES.model}の雛形: <Code>{table.name}</Code> (入れたデータが表なので、
        {STAGE_NAMES.model}の段階でこの例を開きます
        {text && (
          <>
            。文の列を文として読むときは <Code>{text.name}</Code>
          </>
        )}
        )。
      </span>
    )
  // 表のファイルなのに表の雛形が無い (既製の重みを読む雛形は画像だけなど) なら, 他の入力の
  // 雛形を選ぶ雛形のように見せない
  if (problem.data_table && candidates.length > 0)
    return (
      <span>
        {STAGE_NAMES.model}の雛形:{' '}
        <span className="text-ink-3">
          入れたデータが表なので、この作り方に合う雛形はありません (
          {candidates.map((item, index) => (
            <Fragment key={item.kind}>
              {index > 0 && '、'}
              {item.label}なら <Code>{item.name}</Code>
            </Fragment>
          ))}
          )
        </span>
      </span>
    )
  if (candidates.length > 0)
    return (
      <span>
        {STAGE_NAMES.model}の雛形: データセットの入力の種類で決まります (
        {candidates.map((item, index) => (
          <Fragment key={item.kind}>
            {index > 0 && '、'}
            {item.label}なら <Code>{item.name}</Code>
          </Fragment>
        ))}
        )
      </span>
    )
  return (
    <span>
      {STAGE_NAMES.model}の雛形:{' '}
      <span className="text-ink-3">
        {handoff.part.method === 'scratch'
          ? `役割に合う雛形はありません (${STAGE_NAMES.model}の段階で定義を選ぶ)`
          : BASED_METHODS.has(handoff.part.method ?? '')
            ? `この作り方と役割に合う既製の重みの雛形はありません (${STAGE_NAMES.model}の段階で既製の重みを読む部品を置く)`
            : '一から学習しないので、合う雛形はありません'}
      </span>
    </span>
  )
}

/**
 * 既製のモデルをそのまま使う予測の推論の欄 (出どころ, モデル, 重み, hash). 似た写真を探す
 * (ランキングで既製のモデル) は, 検索の判断 (返す件数) と評価の正解の出どころも添える
 */
function ReadyRow({ problem }: { problem: Problem }) {
  const fieldName = useDecisionFieldName()
  const ready = problem.handoff?.inference.ready
  const decision = problem.handoff?.inference.decision
  if (!ready) return null
  // 判断の言葉は問いの選択肢から (引けなければ型の名前のまま). 待ち時間の上限は問いの答えから
  // (受け渡しの判断は件数だけで, 上限は骨組みの config で推論パッケージに渡すため)
  const search = decision?.type === 'search'
  // 既製の埋め込みの群分け (クラスタリングで既製のモデル) は, 群の数と数え方を問いの答えから読む
  // (受け渡しの group は空. 骨組みが問題の設定の答えを config に書くため)
  const groupK = problem.questions.find((q) => q.id === `${PART}.group.k`)
  const stabilityQuestion = problem.questions.find((q) => q.id === `${PART}.group.stability`)
  // 型の決まりは ML-Quest の skeleton_type だけが持つ
  const readyGroup = problem.skeleton_type === 'group_ready'
  const stabilityLabel =
    stabilityQuestion?.applies && typeof stabilityQuestion.value === 'string'
      ? (stabilityQuestion.choices.find((choice) => choice.value === stabilityQuestion.value)
          ?.label ?? null)
      : null
  const searchLabel =
    choicesOf(problem, 'action.decision')
      .find((choice) => choice.value === 'search')
      ?.label.split(' (')[0] ?? 'search'
  const answered = problem.questions.find((q) => q.id === 'action.decision')?.value
  const limit =
    answered && typeof answered === 'object' && !Array.isArray(answered)
      ? (answered as Record<string, unknown>).max_latency_ms
      : undefined
  const library = ready.library
    ? shortLabel(choicesOf(problem, `${PART}.ready.library`), ready.library)
    : null
  const rows: [string, string | null][] = [
    ['出どころ', library],
    ['モデル', ready.model],
    ['重み', ready.weights],
    ['重みの hash', ready.sha256],
  ]
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
      <dd className="flex flex-col gap-1">
        <span>既製のモデルをそのまま使います (学習しません)</span>
        {rows.map(([name, value]) => (
          <span key={name} className="flex flex-wrap items-center gap-1">
            {name}
            {value ? <Code>{value}</Code> : <Absent reason="決めていません" />}
          </span>
        ))}
        {!ready.sha256 && (
          <span className="text-xs text-ink-2">
            {'hash (重みのファイルの指紋) が無いので、重みのバージョンを固定していません。'}
            {'推論パッケージを作ると hash が出るので、問題に書くと固定できます。'}
          </span>
        )}
        {readyGroup && (
          <>
            <span>
              グループ分け:{' '}
              {groupK?.applies &&
              Number.isFinite(Number(groupK.value)) &&
              groupK.value !== null &&
              groupK.value !== ''
                ? `写真を既製のモデルの埋め込みで ${Number(groupK.value)} つのグループに分ける`
                : 'グループの数はまだ答えていません'}
              {stabilityLabel && ` (グループの安定性: ${stabilityLabel})`}
            </span>
            <span className="text-xs text-ink-2">
              {'写真を既製のモデルの埋め込みにし、k-means でグループに分けます。'}
              {'グループの安定性と要約 (写真の幅と高さ) を残し、推論パッケージを作ります。'}
              {'写真を縮めた画素をそのまま分けたグループと比べます。'}
            </span>
          </>
        )}
        {search && (
          <>
            <span className="flex flex-wrap items-center gap-1">
              意思決定: {searchLabel}
              <Code>{`${fieldName('k')}: ${String(decision.k)}`}</Code>
              {typeof limit === 'number' && (
                <Code>{`${fieldName('max_latency_ms')}: ${String(limit)} ms (ガードレール指標)`}</Code>
              )}
            </span>
            <span className="text-xs text-ink-2">
              写真を既製のモデルの埋め込みにし、クエリの写真に近い写真を返します。近さはコサイン類似度で、登録した写真
              (索引) から上位 {String(decision.k)} 件です。写真が &lt;種類&gt;/&lt;写真&gt;
              の形なら、種類を評価の正解に使います (Recall@K と
              NDCG@K)。そうでなければ、評価は近さと見本だけです。
            </span>
          </>
        )}
      </dd>
    </div>
  )
}

/**
 * 方策の守り (方策と答えたときだけ). 方策を使ってよいかと守りの範囲は人が決め,
 * 実機で動かすのはツールの外であることを添える
 */
function PolicyRow({ problem }: { problem: Problem }) {
  const policy = problem.handoff?.policy
  if (!policy) return null
  const fallback = partLabel(problem, 'policy.fallback', policy.fallback)
  const action = policy.fallback_action
  const rows: [string, string | null][] = [
    ['行動の範囲', policy.action_limits],
    ['止める条件', policy.stop],
    ['外れたときの動き', fallback],
    [
      '決めた行動',
      action === null || action === undefined
        ? null
        : Array.isArray(action)
          ? action.join('、')
          : String(action),
    ],
    ['安全の違反の信号', policy.safety_key],
    ['決める人', policy.approver],
  ]
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">方策の安全上の制約 (学習、評価、推論)</dt>
      <dd className="flex flex-col gap-1">
        {rows
          .filter(([, value]) => value !== null && value !== '')
          .map(([name, value]) => (
            <span key={name} className="whitespace-pre-line">
              {name}: {value}
            </span>
          ))}
        <span className="text-xs text-ink-2">
          方策を実機に出してよいかと、安全上の制約の範囲は、
          {policy.approver
            ? `人 (${policy.approver}) が決めます。`
            : '人が決めます (決める人はまだ答えていません)。'}
          ツールは方策を作り、安全上の制約と一緒に書き出すまでです。実機で動かすのはツールの外です。
        </span>
      </dd>
    </div>
  )
}

/**
 * 方策を学ぶ環境 (方策で, 環境の登録名の問いが要るときだけ). 登録名を答えていれば
 * Gymnasium のその環境, 答えていなければ自作の環境の雛形 (env.py) を骨組みに書き出すことを出す
 */
function EnvRow({ problem, onJump }: { problem: Problem; onJump?: (questionId: string) => void }) {
  const policy = problem.handoff?.policy
  const question = problem.questions.find((item) => item.id === `${PART}.env_id`)
  // 今ある記録から学ぶ (環境とやり取りしない) ときは問いが要らないので出さない
  if (!policy || !question?.applies) return null
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">方策を学ぶ環境 (学習、評価)</dt>
      <dd className="flex flex-col gap-1">
        {policy.env_id ? (
          <span>
            Gymnasium の <Code>{policy.env_id}</Code> (雛形は config の env.id
            に書き、登録名で環境を作ります)。
          </span>
        ) : (
          <>
            <span>自作の環境 (環境の登録名は答えていません)</span>
            <span className="text-xs text-ink-2">
              雛形には自作の環境の雛形 (env.py) を書き出します。中身 (実機とのつなぎなど)
              は自分で書きます。Gymnasium に登録された環境なら、
              {onJump ? (
                <button
                  type="button"
                  onClick={() => onJump(question.id)}
                  className="text-accent-text underline"
                >
                  {question.section} の「{question.title}」
                </button>
              ) : (
                `${question.section} の「${question.title}」`
              )}
              に答えると、その環境で学びます。
            </span>
          </>
        )}
      </dd>
    </div>
  )
}

/**
 * 並べ方 (ランキングで学習するときだけ). ユーザーごとに上位何件を並べるかと, 反応の表の列の役割を
 * 問いの言葉で出す (列の名前だけでは, どの列を何に使うかが分からないため)
 */
function RankRow({ problem }: { problem: Problem }) {
  const rank = problem.handoff?.rank
  if (!rank) return null
  const rows: [string, string | null, string][] = [
    ['ユーザーの列', rank.user, 'ユーザーごとにアイテムを並べる'],
    ['アイテムの列', rank.item, '並べるアイテム'],
    ['反応の時刻の列', rank.time, '古い反応で学び、新しい反応で確認する'],
    ['反応の強さの列', rank.reaction, '0 より大きい行だけを反応とみなす'],
    [
      '表示だけのフラグの列',
      rank.shown,
      '表示だけのアイテムを負の例にし、1 回の提示の中で選んだアイテムを上に並べたかも確認する',
    ],
    ['提示の列', rank.presentation, '同じユーザーと提示の行を 1 回の提示とみなす'],
  ]
  // 答えていない列の言葉 (提示の列は表示だけのフラグの列があるときだけ)
  const absent: Record<string, string | undefined> = {
    反応の強さの列: '全ての行を反応とみなす',
    表示だけのフラグの列: '選んだ反応だけで学ぶ',
    提示の列: rank.shown ? '同じユーザーと時刻の行を 1 回の提示とみなす' : undefined,
  }
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">並べ方 (データの分析、学習、評価)</dt>
      <dd className="flex flex-col gap-1">
        <span>
          {rank.k !== null
            ? `ユーザーごとに上位 ${rank.k} 件を並べる (ランキングの件数 K。Recall@K と NDCG もこの K で数える)`
            : 'ランキングの件数 (K) はまだ答えていません'}
        </span>
        {rows.map(([name, value, role]) =>
          value ? (
            <span key={name} className="flex flex-wrap items-center gap-1">
              {name} <Code>{value}</Code> ({role})
            </span>
          ) : absent[name] ? (
            <span key={name}>
              {name}: <Absent reason={absent[name]} />
            </span>
          ) : null,
        )}
      </dd>
    </div>
  )
}

/**
 * まとめ方 (クラスタリングで学習するときだけ). 群の数, 群を作る列, 行を見分ける列と, 群の安定性の
 * 数え方を問いの言葉で出し, 評価が群の安定性と群の要約であることを添える (正解が無いので,
 * 当たり具合でなく群のまとまりと作り直しての一致で見るため)
 */
function GroupRow({ problem }: { problem: Problem }) {
  const group = problem.handoff?.group
  if (!group) return null
  // 数え方は今の答えに合う選択肢の言葉で出す (問いが要るときだけ. 引けなければ答えていない扱い)
  const question = problem.questions.find((q) => q.id === `${PART}.group.stability`)
  const stability =
    question?.applies && group.stability
      ? (question.choices.find((choice) => choice.value === group.stability)?.label ?? null)
      : null
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">
        グループ分け (データの分析、学習、評価)
      </dt>
      <dd className="flex flex-col gap-1">
        <span>
          {group.k !== null
            ? `${group.k} つのグループに分ける (グループの数。${STAGE_NAMES.train}の段階で、数を変えた実験どうしのまとまりと安定性を比べられる)`
            : 'グループの数はまだ答えていません'}
        </span>
        <span className="flex flex-wrap items-center gap-1">
          グループ分けに使う列 <Names names={group.columns} /> (数の列は標準化し、他の列は値ごとに 0
          と 1 の列にして使う)
        </span>
        {group.id ? (
          <span className="flex flex-wrap items-center gap-1">
            行を見分ける列 <Code>{group.id}</Code>{' '}
            (グループの割り当ての表に書く。グループ分けには使わない)
          </span>
        ) : (
          <span>
            行を見分ける列: <Absent reason="グループの割り当ての表には行の番号を書く" />
          </span>
        )}
        <span>グループの安定性の測り方: {stability ?? <Absent reason="まだ答えていません" />}</span>
        <span className="text-xs text-ink-2">
          {'評価は、グループの安定性 (作り直したときの一致) とグループの要約で見ます。'}
          {'要約は、グループごとの行の数、割合と、列の平均か最も多い値です。'}
          {'正解が無いので、列をそのままグループに分けたものと比べます。'}
        </span>
      </dd>
    </div>
  )
}

/**
 * 推論の段階のたどり直しで数える守る指標 (列の予測で名前を答えたときだけ). 数える量は
 * 名前でなく選択肢の言葉 (説明) で出す (名前だけでは何を数えるか分からないため)
 */
function GuardRow({ problem }: { problem: Problem }) {
  const guard = problem.handoff?.inference.guard
  if (!guard) return null
  const question = problem.questions.find((q) => q.id === 'issue.guard.counted')
  // 今の意思決定の型に合う選択肢 (ML-Quest が絞ったもの) から, 問いが要るときだけ探す
  const label = (value: string | null | undefined) =>
    question?.applies && value
      ? (question.choices.find((choice) => choice.value === value)?.label ?? null)
      : null
  const counted = guard.counted ? (label(guard.counted) ?? guard.counted) : null
  // 指さないと答えたときは, その言葉 (課題の場で数える) を出す
  const none = !guard.counted && question?.value === 'none' ? label('none') : null
  const better =
    guard.better === 'lower'
      ? '小さいほど良い'
      : guard.better === 'higher'
        ? '大きいほど良い'
        : null
  return (
    <span className="flex flex-col gap-1">
      <span>
        ガードレール指標: {guard.name}
        {better && ` (${better})`}
        {guard.line !== null && `、しきい値は ${guard.line}${guard.unit ? ` (${guard.unit})` : ''}`}
      </span>
      {counted ? (
        <span>バックテストで数える量: {counted}</span>
      ) : (
        none && <span>バックテストで数える量: {none}</span>
      )}
    </span>
  )
}

/** 要る機能の名前 (ML-Quest の FEATURES の見出し. 入れ方は画面の上のカード) */
function RequiresRow({ problem }: { problem: Problem }) {
  const names = problem.handoff?.requires ?? []
  if (!names.length) return null
  const labels = new Map(problem.requires.map((item) => [item.name, item.label]))
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.train}の段階に必要な機能</dt>
      <dd className="flex flex-col gap-1">
        <span>{names.map((name) => labels.get(name) ?? name).join('、')}</span>
        <span className="text-xs text-ink-2">
          入れ方は、画面の上の「{STAGE_NAMES.train}の段階の準備」に出ます。
        </span>
      </dd>
    </div>
  )
}

/**
 * 書き出した学習のプロジェクト. データの分析の書き出し先, モデルの定義の保存場所, 学習の
 * プロジェクトは, 後ろの段階がこの記録から写さずに使う
 */
function ProjectRow({ problem }: { problem: Problem }) {
  const project = problem.project
  if (!project?.path) return null
  return (
    <div>
      <dt className="mb-1 text-xs font-medium text-ink-2">学習のプロジェクト (書き出した場所)</dt>
      <dd className="flex flex-col gap-1">
        <span>
          場所 <PathCode path={project.path} />
        </span>
        {project.dataset && (
          <span>
            データセットの書き出し先 <PathCode path={project.dataset} />
          </span>
        )}
        {project.model_spec && (
          <span>
            モデルの定義の保存場所 <PathCode path={project.model_spec} />
          </span>
        )}
        <span className="text-xs text-ink-2">
          {STAGE_NAMES.data}、{STAGE_NAMES.model}、{STAGE_NAMES.train}
          の段階は、この場所を使います。書き出し直すと、記録を書き換えます。
        </span>
      </dd>
    </div>
  )
}

/**
 * 列の予測でない役割の値 (目的の列と意思決定は渡さない. ファイルの組は分割とグループ, 画像と表の
 * 生成は分割, 並べるは分割と反応の時刻の列と並べ方, まとめるは分割とまとめ方を渡す)
 */
function PartHandoff({
  problem,
  splits,
  onJump,
}: {
  problem: Problem
  splits: Choice[]
  onJump?: (questionId: string) => void
}) {
  const handoff = problem.handoff
  if (!handoff) return null
  const { part, data } = handoff
  const rows: [string, string | null][] = [
    ['役割', partLabel(problem, 'role', part.role)],
    ['1 件の単位', partLabel(problem, 'unit', part.unit)],
    ['出力の形', partLabel(problem, 'output', part.output)],
    ['正解の種類', partLabel(problem, 'target.kind', part.target_kind)],
    ['正解の出どころ', partLabel(problem, 'target.source', part.target_source)],
    ['作り方', partLabel(problem, 'method', part.method)],
  ]
  return (
    <HandoffShell>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">機械学習の役割</dt>
        <dd className="flex flex-col gap-1">
          {rows
            .filter(([, value]) => value !== null)
            .map(([name, value]) => (
              <span key={name}>
                {name}: {value}
              </span>
            ))}
          {part.target_process && (
            <span className="flex flex-col gap-1">
              <span>
                正解を作る処理 <Code>{part.target_process.name}</Code>
              </span>
              {part.target_process.settings && (
                <span className="whitespace-pre-line">
                  処理の設定: {part.target_process.settings}
                </span>
              )}
              <span className="text-xs text-ink-2">
                正解はこの処理の出力なので、評価と結論はこの処理を超えられません。
              </span>
            </span>
          )}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.data}</dt>
        <dd className="flex flex-col gap-1">
          {data.source ? (
            <span>
              データ <PathCode path={data.source.source} /> ({STAGE_NAMES.data}から
              {STAGE_NAMES.infer}までのアプリも、コピーしたこのファイルを同じ読み方で開く)
            </span>
          ) : (
            <Absent reason="データは入れていません" />
          )}
          {data.split && (
            <span>
              分割は{shortLabel(splits, data.split)}
              {handoff.rank && data.time_column && (
                <>
                  {' '}
                  (反応の時刻の列 <Code>{data.time_column}</Code> の順)
                </>
              )}
              {data.groups && Object.keys(data.groups).length > 0 && (
                <>
                  {' '}
                  (グループ {new Set(Object.values(data.groups)).size} 種類,{' '}
                  {Object.keys(data.groups).length} 件)
                </>
              )}
            </span>
          )}
          <div className="text-xs text-ink-2">
            目的変数と使う列は、列の予測だけで渡します。役割ごとに渡すものは次の通りです。
            <ul className="list-disc pl-5">
              <li>ファイルの組 (領域、点群): 反映した分割とグループ</li>
              <li>画像と表の生成、クラスタリング: 分割</li>
              <li>ランキング: 分割と反応の時刻の列</li>
            </ul>
          </div>
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.model}</dt>
        <dd className="flex flex-col gap-1">
          {handoff.inference.ready ? (
            'モデルは作りません (既製のモデルを使うため)'
          ) : (
            <>
              <ModelExample problem={problem} />
              <span>役割と出力の形から選ぶ (出力の大きさは列の予測だけで渡します)</span>
            </>
          )}
        </dd>
      </div>
      <RankRow problem={problem} />
      <GroupRow problem={problem} />
      <TrainingRow problem={problem} />
      <RequiresRow problem={problem} />
      <EnvRow problem={problem} onJump={onJump} />
      <PolicyRow problem={problem} />
      <ProjectRow problem={problem} />
      {handoff.inference.ready ? (
        <ReadyRow problem={problem} />
      ) : (
        <div>
          <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
          <dd className="flex flex-col gap-1">
            <span>意思決定の材料は作りません (列の予測だけ)</span>
            {handoff.rank && (
              <span>
                学習の後に、推論パッケージを実験の inference/
                に作ります。作れない定義のときは、その理由を train.log に書きます。
              </span>
            )}
            {handoff.group && (
              <>
                <span>
                  推論パッケージは作りません。実験には重み、グループの割り当て、列のエンコードとグループの中心が残ります。その実験で、新しい行をグループに割り当てられます。
                </span>
                <span className="text-xs text-ink-2">
                  クラスタリングではガードレール指標を問いません
                  (グループは人が解釈して使い、使われたかは運用の後に見るため)
                </span>
              </>
            )}
          </dd>
        </div>
      )}
    </HandoffShell>
  )
}

/**
 * 異常の検知の値 (受け渡しの anomaly があるときだけ). 列の予測の欄と分け, 度合いの決め方, 件数の
 * 上限と K, 正解の有る無しで変わる評価と, 件数の上限で回す振り分けを言葉で出す (度合いは確率で
 * ないので, 列の予測の振り分けと回し方が違うため)
 */
function AnomalyHandoff({ problem, splits }: { problem: Problem; splits: Choice[] }) {
  const handoff = problem.handoff
  const anomaly = handoff?.anomaly
  const typeName = useNameOf('decision_types')
  if (!handoff || !anomaly) return null
  const { data, model, inference } = handoff
  // 度合いの決め方は今の答えに合う選択肢の言葉 (問いが要るときだけ. 引けなければ値のまま)
  const question = problem.questions.find((q) => q.id === `${PART}.anomaly.score`)
  const score =
    question?.applies && anomaly.score
      ? (question.choices.find((choice) => choice.value === anomaly.score)?.label.split(' (')[0] ??
        anomaly.score)
      : anomaly.score
  const distance = anomaly.score === 'distance'
  const labeled = anomaly.label !== null
  const decision = inference.decision
  // 型の名前は今の答えに合う選択肢から引き, 引けなければ ML-Quest の型の名前の表から引く (異常の
  // 検知では 7 の型の問いが出ず, ML-Quest が選択肢を列の予測の型に絞ると振り分けが無いため)
  const triage = choicesOf(problem, 'action.decision').find((choice) => choice.value === 'triage')
  const triageName = triage?.label.split(' (')[0] ?? typeName('triage')
  return (
    <HandoffShell>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">機械学習の役割</dt>
        <dd className="flex flex-col gap-1">
          <span>役割: {partLabel(problem, 'role', handoff.part.role)}</span>
          <span>正解の種類: {partLabel(problem, 'target.kind', handoff.part.target_kind)}</span>
          <span>
            正解の出どころ: {partLabel(problem, 'target.source', handoff.part.target_source)}
          </span>
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.data}</dt>
        <dd className="flex flex-col gap-1">
          {labeled ? (
            <span className="flex flex-wrap items-center gap-1">
              異常の正解の列 <Code>{anomaly.label ?? ''}</Code> (正解が欠損した行は正常と見なす)
            </span>
          ) : (
            <span>
              異常の正解の列: <Absent reason="全ての行を正常と見なす" />
            </span>
          )}
          {anomaly.id ? (
            <span className="flex flex-wrap items-center gap-1">
              行の id の列 <Code>{anomaly.id}</Code> (人が確認した結果の記録が 1
              行を指す。異常スコアには使わない)
            </span>
          ) : (
            <span>
              行の id の列: <Absent reason="行の位置で指す" />
            </span>
          )}
          {data.split && <span>分割は{shortLabel(splits, data.split)} (学習用は正常の行だけ)</span>}
          <span className="flex flex-wrap items-center gap-1">
            異常スコアに使う列 <Names names={anomaly.columns} />
          </span>
          <span className="flex flex-wrap items-center gap-1">
            除く列 <Names names={data.drop} />
          </span>
          {data.source ? (
            <span>
              データ <PathCode path={data.source.source} /> ({STAGE_NAMES.data}から
              {STAGE_NAMES.infer}までのアプリも、コピーしたこのファイルを同じ読み方で開く)
            </span>
          ) : (
            <Absent reason="データは入れていません" />
          )}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">
          異常スコア (データの分析、学習、評価)
        </dt>
        <dd className="flex flex-col gap-1">
          <span>
            異常スコアの決め方: {score ?? <Absent reason="まだ答えていません" />} (大きいほど異常)
          </span>
          <span>
            {anomaly.capacity !== null
              ? `人が 1 回に確認する件数の上限は ${anomaly.capacity} 件 (ガードレール指標)`
              : '人が 1 回に確認する件数の上限はまだ答えていません'}
            {anomaly.k !== null && `、評価の上位 K 件の K は ${anomaly.k}`}
          </span>
          {distance && (
            <span className="text-xs text-ink-2">
              距離は学習用の正常の行の中心と散らばりを数えるだけで、学習の繰り返しはありません。
            </span>
          )}
          <span className="text-xs text-ink-2">
            {labeled
              ? '評価は、異常の行のある分割で Precision@K と PR-AUC を数えます。異常の割合が小さいと、Precision@K は低く出ます。'
              : '正解が無いので、当たり具合は数えません。評価は、異常スコアの分布と上位 K 行の要約 (行の id、異常スコア、最も外れた列) で見ます。'}
          </span>
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.model}</dt>
        <dd className="flex flex-col gap-1">
          {distance ? (
            'モデルは作りません (距離に基づく異常スコアは学習しないため)'
          ) : (
            <>
              <ModelExample problem={problem} />
              {model.outputs !== null && (
                <span>
                  出力の大きさ {model.outputs} (異常スコアに使う列の数。入力と同じ幅の再構成を出す)
                </span>
              )}
            </>
          )}
        </dd>
      </div>
      <TrainingRow problem={problem} />
      <RequiresRow problem={problem} />
      <ProjectRow problem={problem} />
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
        <dd className="flex flex-col gap-1">
          {decision && (
            <span className="flex flex-wrap items-center gap-1">
              意思決定: {triageName}
              {decision.capacity !== undefined && (
                <Code>{`件数の上限: ${String(decision.capacity)}`}</Code>
              )}
            </span>
          )}
          <span>
            異常スコアの高い順に、件数の上限まで人の確認に回します
            (確率としきい値でなく、件数の上限で回す)
          </span>
          <span>
            学習の後に、異常スコアを出す推論パッケージを実験の inference/ に作ります
            {!distance && ' (仮のモデルでは作りません)'}
          </span>
        </dd>
      </div>
    </HandoffShell>
  )
}

/**
 * 効果の見積もりの値 (受け渡しの uplift があるときだけ). 列の予測の欄と分け, 処置と結果の列,
 * 効果の意味, 上位 K 割の K と配る数の上限, 群の差で数える評価と, 配る数の上限で配る判断を
 * 言葉で出す (顧客ごとの正解の効果は見えず, 当たり具合を行ごとに数える型と違うため)
 */
function UpliftHandoff({ problem, splits }: { problem: Problem; splits: Choice[] }) {
  const fieldName = useDecisionFieldName()
  const unitName = useNameOf('effect_units')
  const handoff = problem.handoff
  const uplift = handoff?.uplift
  if (!handoff || !uplift) return null
  const { part, data, model, inference } = handoff
  // 結果の種類は今の答えに合う選択肢の言葉 (問いが要るときだけ. 引けなければ値のまま)
  const question = problem.questions.find((q) => q.id === `${PART}.uplift.outcome_kind`)
  const kind =
    question?.applies && uplift.outcome_kind
      ? shortLabel(question.choices, uplift.outcome_kind)
      : uplift.outcome_kind
  const amount = uplift.outcome_kind === 'amount'
  // 効果の決め方 (S-learner は処置の列を入力の終わりに足した 1 つの予測で, 推論パッケージもその形)
  const sLearner = uplift.learner === 's_learner'
  const learnerQuestion = problem.questions.find((q) => q.id === `${PART}.uplift.learner`)
  const learnerName = sLearner ? 'S-learner' : 'T-learner'
  // 選択肢の言葉の括弧の前まで (問いが無ければ名前だけ)
  const learner = learnerQuestion?.choices
    ? `${shortLabel(learnerQuestion.choices, uplift.learner)} (${learnerName})`
    : learnerName
  const decision = inference.decision
  const treat = choicesOf(problem, 'action.decision').find((choice) => choice.value === 'treat')
  const budget = treat?.fields?.find((field) => field.key === 'budget')
  const budgetName = budget?.label.split(' (')[0] ?? fieldName('budget', 'treat')
  const rows: [string, string | null][] = [
    ['役割', partLabel(problem, 'role', part.role)],
    ['出力の形', partLabel(problem, 'output', part.output)],
    ['正解の出どころ', partLabel(problem, 'target.source', part.target_source)],
  ]
  return (
    <HandoffShell>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">機械学習の役割</dt>
        <dd className="flex flex-col gap-1">
          {rows
            .filter(([, value]) => value !== null)
            .map(([name, value]) => (
              <span key={name}>
                {name}: {value}
              </span>
            ))}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.data}</dt>
        <dd className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-1">
            処置の列 <Code>{uplift.treatment ?? ''}</Code> (配ったら 1、配らなければ
            0。無作為に配った記録を前提にする。見積もりには使わない)
          </span>
          <span className="flex flex-wrap items-center gap-1">
            結果の列 <Code>{uplift.outcome ?? ''}</Code>
            {kind && ` (${kind})`}
          </span>
          {uplift.id ? (
            <span className="flex flex-wrap items-center gap-1">
              行の id の列 <Code>{uplift.id}</Code> (行ごとの効果と配る判断が 1
              行を指す。見積もりには使わない)
            </span>
          ) : (
            <span>
              行の id の列: <Absent reason="行の位置で指す" />
            </span>
          )}
          {data.split && (
            <span>
              分割は{shortLabel(splits, data.split)} (処置で層を作り、全ての分割に処置群と対照群
              (配らなかった行) が入る)
            </span>
          )}
          <span className="flex flex-wrap items-center gap-1">
            見積もりに使う列 <Names names={uplift.columns} />
          </span>
          <span className="flex flex-wrap items-center gap-1">
            除く列 <Names names={data.drop} />
          </span>
          {data.unlabeled === 'drop' && <span>結果の欠損のある行は削除する</span>}
          {data.source ? (
            <span>
              データ <PathCode path={data.source.source} /> ({STAGE_NAMES.data}から
              {STAGE_NAMES.infer}までのアプリも、コピーしたこのファイルを同じ読み方で開く)
            </span>
          ) : (
            <Absent reason="データは入れていません" />
          )}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">
          効果の見積もり (データの分析、学習、評価)
        </dt>
        <dd className="flex flex-col gap-1">
          <span>
            効果は処置したときの結果 − しないときの結果 (
            {uplift.outcome_kind === null
              ? '結果の種類はまだ答えていません'
              : unitName(amount ? 'amount' : 'binary')}
            )
          </span>
          <span>効果の決め方は {learner}</span>
          <span>
            {uplift.k !== null
              ? `評価の上位 K 割の K (効果の見積もりの高い順に上位の何割を見るか) は ${uplift.k}`
              : '評価の上位 K 割の K (効果の見積もりの高い順に上位の何割を見るか) はまだ答えていません'}
            {decision?.budget !== undefined &&
              `。${budgetName}は ${String(decision.budget)} (ガードレール指標)`}
          </span>
          <div className="text-xs text-ink-2">
            顧客ごとの正解の効果は見えません。評価は、効果の見積もりの高い順に次の 3 つで数えます。
            <ul className="list-disc pl-5">
              <li>Qini 曲線</li>
              <li>Qini 係数 (でたらめに配るよりどれだけ良いか)</li>
              <li>上位 K 割の効果の差 (処置群と対照群の結果の平均の差)</li>
            </ul>
          </div>
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.model}</dt>
        <dd className="flex flex-col gap-1">
          <ModelExample problem={problem} />
          {sLearner ? (
            <span>
              出力は結果の予測 outcome の 1 つ
              {model.outputs !== null && ` (大きさ ${model.outputs})`}。処置の列 (1 か 0)
              を入力の終わりに足すので、入力の幅は見積もりに使う列の数 + 1
            </span>
          ) : (
            <span>
              出力は処置したときの予測 treated としないときの予測 control の 2 つ
              {model.outputs !== null && ` (それぞれの大きさ ${model.outputs})`}
              。処置の列は入力に入れない。
            </span>
          )}
        </dd>
      </div>
      <TrainingRow problem={problem} />
      <RequiresRow problem={problem} />
      <ProjectRow problem={problem} />
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
        <dd className="flex flex-col gap-1">
          {decision ? (
            <span className="flex flex-wrap items-center gap-1">
              意思決定: {treat?.label.split(' (')[0] ?? decision.type}
              {decision.budget !== undefined && (
                <Code>{`${budgetName}: ${String(decision.budget)}`}</Code>
              )}
            </span>
          ) : (
            <span>
              意思決定: <Absent reason="まだ決めていません" />
            </span>
          )}
          <span>
            効果の高い順に、{budgetName}まで配ります (確率としきい値でなく、数の上限で配ります)。
          </span>
          <span>
            学習の後に、効果の決め方 (uplift_estimator.json) と行ごとの効果 (uplift_effects.csv)
            を実験に残します。効果の推論パッケージを実験の inference/ に作ります (
            {sLearner && '処置の列を入力の終わりに足した 1 つの予測の推論パッケージ。'}
            仮のモデルでは作りません)。
          </span>
          <span className="text-xs text-ink-2">
            効果は無作為に配った記録からの見積もりです。配った効果は、配る相手を無作為に分けて試して確認します。
          </span>
        </dd>
      </div>
    </HandoffShell>
  )
}

/** 今の値段に対する変える割合の言葉 (0.05 は +5 %) */
function ratioText(ratio: number): string {
  const percent = Math.round(ratio * 1000) / 10
  return `${percent > 0 ? '+' : ''}${percent} %`
}

/** 変える割合の絶対値の言葉 (0.1 は 10 %. 向きの符号を付けない) */
function limitText(ratio: number): string {
  return `${Math.round(ratio * 1000) / 10} %`
}

/**
 * 価格の最適化の値 (受け渡しの price があるときだけ). 列の予測と効果の見積もりの欄と分け,
 * 値段, 売れた数, 原価の列, 今の値段の決め方, 値段の候補と変える幅の上限, 誤差と弾力性と利益の
 * 比べで数える評価と, 利益が最も大きい値段を選ぶ判断を言葉で出す (配る判断の型と違う言葉のため)
 */
function PriceHandoff({ problem, splits }: { problem: Problem; splits: Choice[] }) {
  const fieldName = useDecisionFieldName()
  const handoff = problem.handoff
  const price = handoff?.price
  if (!handoff || !price) return null
  const { part, data, model, inference } = handoff
  const decision = inference.decision
  const choice = choicesOf(problem, 'action.decision').find((item) => item.value === 'price')
  // 欄の名前は ML-Quest の欄の言葉の括弧の前まで (引けなければ ML-Quest の DECISION_FIELD_NAMES の名前)
  const nameOf = (key: string, fallback: string) =>
    choice?.fields?.find((field) => field.key === key)?.label.split(' (')[0] ?? fallback
  const candidatesName = nameOf('candidates', fieldName('candidates'))
  const maxName = nameOf('max_change', fieldName('max_change'))
  const candidates = Array.isArray(decision?.candidates) ? decision.candidates : null
  const max = typeof decision?.max_change === 'number' ? decision.max_change : null
  const rows: [string, string | null][] = [
    ['役割', partLabel(problem, 'role', part.role)],
    ['出力の形', partLabel(problem, 'output', part.output)],
    ['正解の出どころ', partLabel(problem, 'target.source', part.target_source)],
  ]
  return (
    <HandoffShell>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">機械学習の役割</dt>
        <dd className="flex flex-col gap-1">
          {rows
            .filter(([, value]) => value !== null)
            .map(([name, value]) => (
              <span key={name}>
                {name}: {value}
              </span>
            ))}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.data}</dt>
        <dd className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-1">
            値段の列 <Code>{price.price ?? ''}</Code> (売ったときの値段。試しに値段を変えた記録
            (無作為に近い) を前提にする。売れ行きの予測の入力の最後の列)
          </span>
          <span className="flex flex-wrap items-center gap-1">
            販売数の列 <Code>{price.units ?? ''}</Code> (その値段での販売数。予測する値)
          </span>
          {price.cost ? (
            <span className="flex flex-wrap items-center gap-1">
              原価の列 <Code>{price.cost}</Code> (商品 1
              つを仕入れるか作るのにかかる値段。予測には使いません)。
            </span>
          ) : (
            <span>
              原価の列: <Absent reason="原価を 0 とし、売上で選びます" />
            </span>
          )}
          {price.product ? (
            <span className="flex flex-wrap items-center gap-1">
              商品の id の列 <Code>{price.product}</Code> (値段を選ぶ単位。予測には使いません)。
            </span>
          ) : (
            <span>
              商品の id の列: <Absent reason="行ごとに値段を選ぶ" />
            </span>
          )}
          {price.id ? (
            <span className="flex flex-wrap items-center gap-1">
              行の id の列 <Code>{price.id}</Code> (記録の 1 行を指す。予測には使いません)。
            </span>
          ) : (
            <span>
              行の id の列: <Absent reason="行の位置で指す" />
            </span>
          )}
          {data.split && (
            <span>
              分割は{shortLabel(splits, data.split)} (値段の段 (値段の高さで行を分けた組)
              で層を作る)
            </span>
          )}
          <span className="flex flex-wrap items-center gap-1">
            予測に使う列 <Names names={price.columns} />
            (値段の列は最後に足す)
          </span>
          <span className="flex flex-wrap items-center gap-1">
            除く列 <Names names={data.drop} />
          </span>
          {data.unlabeled === 'drop' && <span>販売数の欠損のある行は削除する</span>}
          {data.source ? (
            <span>
              データ <PathCode path={data.source.source} /> ({STAGE_NAMES.data}から
              {STAGE_NAMES.infer}までのアプリも、コピーしたこのファイルを同じ読み方で開く)
            </span>
          ) : (
            <Absent reason="データは入れていません" />
          )}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">
          値段の選び方 (データの分析、学習、評価)
        </dt>
        <dd className="flex flex-col gap-1">
          <span>
            今の値段は、
            {price.product
              ? '商品ごとの記録の値段の中央値 (試しに上げ下げした値段の真ん中)'
              : 'その行の記録の値段'}
          </span>
          <span>
            {candidates
              ? `${candidatesName} (今の値段に対する変える割合。候補の値段は「今の値段 × (1 + 割合)」) は ${candidates.map(ratioText).join(', ')}`
              : `${candidatesName} (今の値段に対する変える割合) はまだ決めていません`}
          </span>
          <span>
            {max !== null
              ? `${maxName} (変える割合の絶対値。ガードレール指標。上限を超える候補は選ばない) は ${limitText(max)}`
              : `${maxName} (変える割合の絶対値。ガードレール指標) はまだ決めていません`}
          </span>
          <span>
            利益は (値段 − 原価) ×
            予測した販売数。商品ごとに、候補の中で利益が最も大きい値段を選びます。
          </span>
          <span className="text-xs text-ink-2">
            {'評価は、記録の値段での販売数の誤差を数えます。'}
            {
              '弾力性も数えます。値段を 1 % 上げたときに、販売数が何 % 変わるかです (負なら値上げで売れる数が減る)。'
            }
            {'選んだ値段と今の値段で、見込みの利益を比べて数えます。'}
          </span>
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.model}</dt>
        <dd className="flex flex-col gap-1">
          <ModelExample problem={problem} />
          <span>
            入力の最後の列が値段で、出力は販売数の予測 units
            {model.outputs !== null && ` (大きさ ${model.outputs})`}
            。値段の列を候補の値段に置き換えて、候補ごとの販売数を予測します。
          </span>
        </dd>
      </div>
      <TrainingRow problem={problem} />
      <RequiresRow problem={problem} />
      <ProjectRow problem={problem} />
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
        <dd className="flex flex-col gap-1">
          {decision ? (
            <span className="flex flex-wrap items-center gap-1">
              意思決定: {choice?.label.split(' (')[0] ?? decision.type}
              {candidates && (
                <Code>{`${candidatesName}: ${candidates.map(ratioText).join(', ')}`}</Code>
              )}
              {max !== null && <Code>{`${maxName}: ${limitText(max)}`}</Code>}
            </span>
          ) : (
            <span>
              意思決定: <Absent reason="まだ決めていません" />
            </span>
          )}
          <span>
            商品ごとに、{maxName}を超えない候補の中で利益が最も大きい値段を選びます
            (今の値段も候補なので、見込みの利益は今の値段より小さくなりません)。
          </span>
          <span>
            学習の後に、値段の決め方 (price_estimator.json) と選んだ値段 (price_choices.csv)
            を実験に残します。値段の推論パッケージを実験の inference/ に作ります
            (仮のモデルでは作りません)。
          </span>
          <span className="text-xs text-ink-2">
            選ぶ値段は試しに値段を変えた記録からの見積もりです。値段を変えた効果は、値段を試して確認します。
          </span>
        </dd>
      </div>
    </HandoffShell>
  )
}

/** 分位点の水準の言葉 (小数の 3 桁まで. 1/3 のような水準を短く出す) */
function levelText(level: number): string {
  return String(Number(level.toFixed(3)))
}

/**
 * 発注に使う水準 τ = 品切れの損 / (品切れの損 + 売れ残りの損) (ML-Quest の docs/DESIGN.md の
 * 5 節の発注の判断の式. 出すだけで, 学ぶ水準と発注の数は ML-Quest と ML-Inference が決める).
 * 2 つの損が有限の正の数でなければ null
 */
function orderLevel(decision: Decision | null): number | null {
  if (decision?.type !== 'order') return null
  const shortage = decision.shortage_cost
  const holding = decision.holding_cost
  if (typeof shortage !== 'number' || typeof holding !== 'number') return null
  if (!Number.isFinite(shortage) || !Number.isFinite(holding) || shortage <= 0 || holding <= 0)
    return null
  return shortage / (shortage + holding)
}

/**
 * 需要の予測と発注の値 (受け渡しの demand があるときだけ). 列の予測の欄と分け, 商品の id,
 * 日付, 売れた数, 在庫の数の列, 先の期間の日数と学ぶ水準, 損の比から決まる水準 τ, 分位点の誤差と
 * pinball loss と発注の数の損の比べで数える評価と, 発注の判断を言葉で出す (列の予測の量を決める型と違う
 * 言葉のため)
 */
function DemandHandoff({ problem, splits }: { problem: Problem; splits: Choice[] }) {
  const fieldName = useDecisionFieldName()
  const handoff = problem.handoff
  const demand = handoff?.demand
  if (!handoff || !demand) return null
  const { part, data, model, inference } = handoff
  const decision = inference.decision?.type === 'order' ? inference.decision : null
  const choice = choicesOf(problem, 'action.decision').find((item) => item.value === 'order')
  // 欄の名前は ML-Quest の欄の言葉の括弧の前まで (引けなければ ML-Quest の DECISION_FIELD_NAMES の名前)
  const nameOf = (key: string, fallback: string) =>
    choice?.fields?.find((field) => field.key === key)?.label.split(' (')[0] ?? fallback
  const shortageName = nameOf('shortage_cost', fieldName('shortage_cost'))
  const holdingName = nameOf('holding_cost', fieldName('holding_cost'))
  const maxName = nameOf('max_order', fieldName('max_order'))
  const tau = orderLevel(decision)
  const values: [string, unknown][] = decision
    ? [
        [shortageName, decision.shortage_cost],
        [holdingName, decision.holding_cost],
        [maxName, decision.max_order],
      ]
    : []
  const rows: [string, string | null][] = [
    ['役割', partLabel(problem, 'role', part.role)],
    ['出力の形', partLabel(problem, 'output', part.output)],
    ['正解の出どころ', partLabel(problem, 'target.source', part.target_source)],
  ]
  return (
    <HandoffShell>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">機械学習の役割</dt>
        <dd className="flex flex-col gap-1">
          {rows
            .filter(([, value]) => value !== null)
            .map(([name, value]) => (
              <span key={name}>
                {name}: {value}
              </span>
            ))}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.data}</dt>
        <dd className="flex flex-col gap-1">
          <span className="flex flex-wrap items-center gap-1">
            商品の id の列 <Code>{demand.product ?? ''}</Code>{' '}
            (発注の数を決める単位。予測には使いません)。
          </span>
          <span className="flex flex-wrap items-center gap-1">
            日付の列 <Code>{demand.date ?? ''}</Code> (日ごと。曜日は{STAGE_NAMES.data}で列にする)
          </span>
          <span className="flex flex-wrap items-center gap-1">
            日ごとの販売数の列 <Code>{demand.units ?? ''}</Code>{' '}
            (予測期間の合計が予測する値。過去の販売数はずらした列にして予測に使う)
          </span>
          {demand.stock ? (
            <span className="flex flex-wrap items-center gap-1">
              在庫の数の列 <Code>{demand.stock}</Code>{' '}
              (その日の始めの在庫。発注の数から引く。予測には使いません)。
            </span>
          ) : (
            <span>
              在庫の数の列: <Absent reason="在庫を 0 として発注します" />
            </span>
          )}
          {demand.id ? (
            <span className="flex flex-wrap items-center gap-1">
              行の id の列 <Code>{demand.id}</Code> (記録の 1 行を指す。予測には使いません)。
            </span>
          ) : (
            <span>
              行の id の列: <Absent reason="行の位置で指す" />
            </span>
          )}
          {data.split && (
            <span>分割は{shortLabel(splits, data.split)} (発注を決める日の順に分ける)</span>
          )}
          <span className="flex flex-wrap items-center gap-1">
            予測に使う商品の特徴の列 <Names names={demand.columns} />
            (過去の販売数と曜日の列は{STAGE_NAMES.data}で足す)
          </span>
          <span className="flex flex-wrap items-center gap-1">
            除く列 <Names names={data.drop} />
          </span>
          {data.unlabeled === 'drop' && (
            <span>予測期間の合計が分からない行 (記録の終わりの近く) は学習・評価に使いません</span>
          )}
          {data.source ? (
            <span>
              データ <PathCode path={data.source.source} /> ({STAGE_NAMES.data}から
              {STAGE_NAMES.infer}までのアプリも、コピーしたこのファイルを同じ読み方で開く)
            </span>
          ) : (
            <Absent reason="データは入れていません" />
          )}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">
          発注の数の決め方 (データの分析、学習、評価)
        </dt>
        <dd className="flex flex-col gap-1">
          <span>
            商品と発注を決める日ごとに、先の {demand.horizon} 日の需要 (売れる数の合計)
            を分位点で予測します。
          </span>
          <span>
            学ぶ分位点の水準は {demand.levels.map(levelText).join(', ')} (
            {tau !== null ? '0.5 と発注に使う水準 τ を含む' : '0.5 を含む'}。0.9 は 9
            割の場合でこれより少ない数)
          </span>
          <span>
            {tau !== null
              ? `発注に使う水準 τ (${shortageName} / (${shortageName} + ${holdingName})) は ${levelText(tau)}`
              : `発注に使う水準 τ (${shortageName} / (${shortageName} + ${holdingName})) は、損を決めると出ます`}
          </span>
          <span>
            発注の数は τ の分位点から在庫の数を引いた数の切り捨てと切り上げ (0 より下は 0)
            のうち見込みの損の小さい方 (同じなら少ない方) を、{maxName}で切ったもの。2
            つの損は、商品 1 つあたりの同じお金の単位で書く。
          </span>
          <span className="text-xs text-ink-2">
            {'評価は、0.5 の分位点の誤差と pinball loss を数えます。'}
            {'実際の需要での発注の数の損は、前の期間と同じ数を発注した損と比べて数えます。'}
          </span>
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.model}</dt>
        <dd className="flex flex-col gap-1">
          <ModelExample problem={problem} />
          <span>
            入力は行 x (学習に使う列)、出力は水準の小さい順の分位点 quantiles
            {model.outputs !== null && ` (大きさ ${model.outputs}。学ぶ水準の数)`}
          </span>
        </dd>
      </div>
      <TrainingRow problem={problem} />
      <RequiresRow problem={problem} />
      <ProjectRow problem={problem} />
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
        <dd className="flex flex-col gap-1">
          {decision ? (
            <span className="flex flex-wrap items-center gap-1">
              意思決定: {choice?.label.split(' (')[0] ?? decision.type}
              {values.map(([name, value]) => (
                <Code key={name}>{`${name}: ${String(value)}`}</Code>
              ))}
              {tau !== null && <Code>{`水準 τ: ${levelText(tau)}`}</Code>}
            </span>
          ) : (
            <span>
              意思決定: <Absent reason="まだ決めていません" />
            </span>
          )}
          <span>
            {'新しい日ごとの記録で、商品ごとの最も遅い日を発注を決める日とします。'}
            {`先の ${demand.horizon} 日の需要の τ の分位点から在庫を引き、${maxName}の中で発注します。`}
          </span>
          <span>
            学習の後に、需要の決め方 (demand_estimator.json) と発注の数 (demand_orders.csv)
            を実験に残します。需要の推論パッケージを実験の inference/ に作ります
            (仮のモデルでは作りません)。
          </span>
          <span className="text-xs text-ink-2">
            発注の数は見積もりです。品切れの日の販売数は、需要より少なく記録されます。そのため、欠品で抑えられた過去の販売数から学ぶと需要を少なめに見積もります。実際の損は、発注の後の販売数で確認します。
          </span>
        </dd>
      </div>
    </HandoffShell>
  )
}

/** 後ろの段階ごとに, 各段階の画面で選ぶ値 */
function HandoffBody({
  problem,
  splits = [],
  onJump,
}: {
  problem: Problem
  /** 受け渡しの分割の値と説明 (/api/info の splits. 読むまでは値のまま出す) */
  splits?: Choice[]
  /** 問いへ移る (環境の登録名の問いへのリンク) */
  onJump?: (questionId: string) => void
}) {
  const paramName = useNameOf('params')
  const fieldName = useDecisionFieldName()
  const handoff = problem.handoff
  if (!handoff)
    return (
      <Card title="後続の段階に渡す値">
        <Badge tone="todo">{problem.finished ? '渡すものなし' : 'まだ渡せない'}</Badge>
        <p className="mt-2 text-sm text-ink-3">
          {problem.finished
            ? '機械学習を使わないので、渡す値はありません。'
            : problem.uses_ml !== true
              ? '5 の「機械学習を使いますか」で使うと決めると、各段階で選ぶ値がここに出ます。'
              : `まだ渡せません。${problem.handoff_error ?? ''}`}
        </p>
      </Card>
    )
  // 異常の検知は, タスクがあっても列の予測と別の欄
  if (handoff.anomaly) return <AnomalyHandoff problem={problem} splits={splits} />
  // 効果の見積もりも, タスクがあっても列の予測と別の欄
  if (handoff.uplift) return <UpliftHandoff problem={problem} splits={splits} />
  // 価格の最適化も, タスクがあっても列の予測と別の欄
  if (handoff.price) return <PriceHandoff problem={problem} splits={splits} />
  // 需要の予測と発注も, タスクがあっても列の予測と別の欄
  if (handoff.demand) return <DemandHandoff problem={problem} splits={splits} />
  // 列の予測でなければ, タスクが無い (役割ごとの表示)
  if (handoff.data.task === null)
    return <PartHandoff problem={problem} splits={splits} onJump={onJump} />
  const { data, model, inference } = handoff
  const decision = inference.decision
  const type = choicesOf(problem, 'action.decision').find(
    (choice) => choice.value === decision?.type,
  )
  const fields = type?.fields ?? []
  const role = groupRole(splits, data.split)
  return (
    <HandoffShell>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.data}</dt>
        <dd className="flex flex-col gap-1">
          <span>
            目的変数 <Code>{data.target ?? ''}</Code>、
            {shortLabel(choicesOf(problem, `${PART}.task`), data.task ?? '')}、分割は
            {data.split ? shortLabel(splits, data.split) : ''}
          </span>
          {data.group_column && (
            <span>
              相手をまとめる列 <Code>{data.group_column}</Code>
              {role && ` (${role})`}
            </span>
          )}
          {data.time_column && (
            <span>
              {paramName('time')} <Code>{data.time_column}</Code> (読み込みで日時の列に指定)
            </span>
          )}
          {data.min_lag !== null && data.min_lag !== undefined && (
            <span>
              過去の値の列は {data.min_lag} 期前より古い値だけで作ります
              (決める時点で分からない値は使いません)。
            </span>
          )}
          {data.series_by.length > 0 && (
            <span className="flex flex-wrap items-center gap-1">
              {paramName('by')} <Names names={data.series_by} />
            </span>
          )}
          <span className="flex flex-wrap items-center gap-1">
            学習に使ってよい列 <Names names={data.known} />
          </span>
          <span className="flex flex-wrap items-center gap-1">
            除く列 <Names names={data.drop} />
          </span>
          {data.source && (
            <span>
              データ <PathCode path={data.source.source} /> ({STAGE_NAMES.data}から
              {STAGE_NAMES.infer}までのアプリも、コピーしたこのファイルを同じ読み方で開く)
            </span>
          )}
        </dd>
      </div>
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.model}</dt>
        <dd className="flex flex-col gap-1">
          <ModelExample problem={problem} />
          <span>
            出力の大きさ{' '}
            {model.outputs ?? 'クラスの数 (確率にする前の値を出す。softmax は付けない)'}
            。入力の形は書き出したデータセットから決まる
            (表と時系列は学習に使う列の数、画像、文、点群の列は 1 件の配列の形)
          </span>
        </dd>
      </div>
      <TrainingRow problem={problem} />
      <RequiresRow problem={problem} />
      <EnvRow problem={problem} onJump={onJump} />
      <PolicyRow problem={problem} />
      <ProjectRow problem={problem} />
      <div>
        <dt className="mb-1 text-xs font-medium text-ink-2">{STAGE_NAMES.infer}</dt>
        <dd className="flex flex-col gap-1">
          <span>
            意思決定: {decision ? (type?.label ?? decision.type) : noneText(problem, handoff)}
          </span>
          {decision && (
            <span className="flex flex-wrap gap-1">
              {Object.entries(decision)
                .filter(([key]) => key !== 'type')
                .map(([key, value]) => (
                  <Code key={key}>{`${
                    fields.find((f) => f.key === key)?.label ??
                    (key === 'positive'
                      ? fieldName('positive')
                      : key === 'current'
                        ? '今のやり方の列 (バックテストで比べる)'
                        : key)
                  }: ${
                    fields
                      .find((f) => f.key === key)
                      ?.choices?.find((choice) => choice.value === value)?.label ?? String(value)
                  }`}</Code>
                ))}
            </span>
          )}
          {inference.horizon !== null && inference.horizon !== undefined && (
            <span>
              {inference.horizon_mode === 'range'
                ? `1〜${inference.horizon} 期先を全て予測します`
                : `${inference.horizon} 期先だけを予測します`}
            </span>
          )}
          <GuardRow problem={problem} />
        </dd>
      </div>
    </HandoffShell>
  )
}

/** 後続の段階に渡す値の欄 (「詳しく」を開いたかは, 答えで欄の形が替わっても残す) */
export function HandoffCard(props: {
  problem: Problem
  /** 受け渡しの分割の値と説明 (/api/info の splits. 読むまでは値のまま出す) */
  splits?: Choice[]
  /** 問いへ移る (環境の登録名の問いへのリンク) */
  onJump?: (questionId: string) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <OpenContext.Provider value={{ open, setOpen }}>
      <HandoffBody {...props} />
    </OpenContext.Provider>
  )
}
