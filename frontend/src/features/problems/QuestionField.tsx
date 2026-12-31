import clsx from 'clsx'
import {
  Check,
  Database,
  FileSpreadsheet,
  MessageCircle,
  Pencil,
  Plus,
  Save,
  Trash2,
} from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { useApi } from '../../api/client'
import type {
  ArrayShape,
  Choice,
  DataCheck,
  Decision,
  Finding,
  FolderPairs,
  Insight,
  Lever,
  PairKind,
  Question,
  Suggestion,
} from '../../api/types'
import { PathPicker } from '../../components/PathPicker'
import {
  Badge,
  Button,
  DoneMark,
  ErrorBox,
  FieldError,
  type BadgeTone,
} from '../../components/common'
import { PlaceDetails } from '../../components/PlaceDetails'
import { describedBy } from '../../components/common-utils'
import {
  decisionDraft,
  decisionFields,
  decisionText,
  listText,
  oneLine,
  sameDecision,
  splitLines,
  toLevers,
} from '../../lib/draft'
import { orderedValues, typedValue } from '../../lib/choices'
import { checkDuration, pickedCheck } from '../../lib/dataCheck'
import { fileName } from '../../lib/format'
import { draftKey, dropDraft, loadDraft, sameDraft, saveDraft, typedKey } from '../../lib/textDraft'
import { LEVEL_NAMES } from '../../lib/labels'
import { STAGE_NAMES } from '../../lib/stage'
import { useKindName, useFormulaFunctions } from '../../lib/useNames'
import {
  BLANK_USE,
  blankUse,
  currentRows,
  missingIn,
  receivedOf,
  renamedRows,
  rowsText,
  textRows,
  usesText,
  type Missing,
  type UseRow,
} from '../../lib/uses'
import { AdviceBox } from './AdviceBox'
import { ChoicesInput } from './ChoicesInput'
import { UsesInput } from './UsesInput'

/** 入力の共通の見た目 */
const INPUT = 'w-full rounded-lg border border-line bg-surface px-2 text-sm'

/**
 * 問いの最後の保存の結果. n は結果ごとに増える通し番号. failed は失敗したか. message は問いの下に
 * 出すエラーメッセージ (列を読むときのエラーは節の上に出すので持たない)
 */
export interface SaveResult {
  n: number
  failed: boolean
  message: string | null
}

/** 答えを保存する関数 */
type Answer = (value: unknown) => void

/** 入力に共通の, 保存中とエラーの状態 */
interface InputState {
  question: Question
  onAnswer: Answer
  /** この問いの答えを保存しているか */
  saving: boolean
  /** この問いの保存のエラー (エラーメッセージの id) */
  errorId?: string
  /** 「次に答える問い」の印の id (次に答える問いのときだけ. 入力の説明につなぐ) */
  nextId?: string
}

/** 保存した答えを文にする (空は空の文字列. 数の並びはカンマで区切る) */
function savedText(value: unknown, numbers = false): string {
  if (value === null || value === undefined) return ''
  return Array.isArray(value) ? value.join(numbers ? ', ' : '\n') : String(value)
}

/** 打ち手の選択肢で「自分で書く」を選んだ印 (打ち手の文と重ならない値) */
const OWN = '\u0000own'

/** 複数選ぶ欄で, 選びかけたものと書きかけた文を捨てる前に確認する文 */
const DISCARD_PICKED = '選んだものを捨てて、確定した答えに戻しますか。'

/** 確定した答えを読むだけの形にしたときの見た目 */
const READ_ONLY = 'read-only:bg-surface-2 read-only:text-ink-2'

/** 文の欄に共通の値 (InputState に足す) */
interface TextState {
  /** 書きかけを localStorage に残すキー (lib/textDraft の draftKey. 無ければ残さない) */
  storeKey?: string
  /**
   * ユーザー自身の操作 (データからの候補を選ぶ, データから列を読む) で答えを書き換えた回数.
   * 増えた後に保存した答えが変わったら, 書きかけを残さずに上書きする
   */
  own: number
  /** この問いの最後の保存の結果 (ProblemPage の SaveResult. 結果が来るたびに n が変わる) */
  result?: SaveResult
}

/** 書きかけがある間 (unsaved), 画面を離れる前にブラウザの確認を出す */
function useLeaveWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])
}

/**
 * 複数選ぶ欄で, 自分の言葉を書く欄にある, まだ足していない文 (「足す」を押し忘れても, 確定で一緒に送る).
 * 選んだものの書きかけと同じく localStorage に残し, 開き直したときに戻す
 */
function useTyped(storeKey?: string): [string, (text: string) => void] {
  const key = storeKey ? typedKey(storeKey) : undefined
  const [typed, setText] = useState(() => (key ? (loadDraft(key)?.text ?? '') : ''))
  useLeaveWarning(typed.trim() !== '')
  const setTyped = (text: string) => {
    setText(text)
    if (!key) return
    if (text.trim() === '') dropDraft(key)
    else saveDraft(key, { text, base: '' })
  }
  return [typed, setTyped]
}

/**
 * 文の欄の確定と修正. 答えの無い欄と「修正」で開いた欄は書ける形で,
 * 「確定」で保存して読み取り専用の表示にする. 書きかけは localStorage にも残し, 開き直したときに戻す.
 * localStorage の書きかけを消すのは, 保存できたと分かってから (送っている間に離れても戻せるように).
 * 確定した答えが変わったときは, 確定した直後か, 書きかけが無いか, ユーザー自身の操作によるものなら
 * 書きかけを作り直す. 書いている間に別のタブや他の段階で答えが書き換えられたときは, 書きかけを残して
 * 変わったことを出す. 保存のエラーが出たら書ける形に戻す (書いた文は残す). same は確定した答えと
 * 同じ文かを見る関数. discard は書きかけを捨てる前に確認する文. open は, 初めから書ける形で開くか
 */
function useConfirm(
  saved: string,
  {
    errorId,
    storeKey,
    own,
    result,
  }: { errorId?: string; storeKey?: string; own: number; result?: SaveResult },
  same: (a: string, b: string) => boolean,
  discard = '書いた文を捨てて、確定した答えに戻しますか。',
  open = false,
) {
  // 残した書きかけがあり, 確定した答えと違えば戻す (書き始めた後に答えが変わっていれば, それも出す)
  const [initial] = useState(() => {
    const kept = storeKey ? loadDraft(storeKey) : null
    if (kept && !same(kept.text, saved)) return { draft: kept.text, changed: kept.base !== saved }
    if (kept && storeKey) dropDraft(storeKey)
    return null
  })
  const [draft, setText] = useState(initial?.draft ?? saved)
  const [editing, setEditing] = useState(open || initial !== null || saved.trim() === '')
  // 書いている間に, 別のタブや他の段階で答えが書き換えられたか
  const [changed, setChanged] = useState(initial?.changed ?? false)
  // 前の描画の確定した答え, エラー, 保存中か, ユーザー自身の操作の回数 (変わったときだけ状態を直す)
  const [base, setBase] = useState(saved)
  const [failed, setFailed] = useState(errorId)
  const [seen, setSeen] = useState(result?.n)
  const [ownBase, setOwnBase] = useState(own)
  // 「確定」で送り, まだ保存できたと分かっていないか
  const [sent, setSent] = useState(false)
  const dirty = !same(draft, saved)
  if (base !== saved) {
    setBase(saved)
    setOwnBase(own)
    // 書きかけ (書ける形で, 前の確定した答えと違う文) は, 外で書き換えられたときだけ残す
    const writing = editing && !same(draft, base)
    if (sent || !writing || own !== ownBase) {
      setText(saved)
      setEditing(saved.trim() === '')
      setChanged(false)
      if (storeKey) dropDraft(storeKey)
    } else {
      setChanged(true)
    }
    setSent(false)
  }
  if (failed !== errorId) {
    setFailed(errorId)
    if (errorId) {
      // 送った文を書ける形に戻す (localStorage の書きかけは, 保存できるまで残している)
      setEditing(true)
      setSent(false)
    }
  }
  if (result && result.n !== seen) {
    setSeen(result.n)
    if (result.failed) {
      // 失敗したユーザー自身の操作は数えない (後の書き換えで書きかけを上書きしないため). 確定した文は
      // 書ける形に戻す (localStorage の書きかけは, 保存できるまで残している)
      setOwnBase(own)
      if (sent) setEditing(true)
      setSent(false)
    } else if (sent) {
      // 確定した文を保存できた. 答えが同じ値に直されて変わらないときも, 書きかけを消す. 成功した
      // ユーザー自身の操作は, 確定した答えが変わったときの分岐で上書きする
      setSent(false)
      if (storeKey) dropDraft(storeKey)
    }
  }
  // 書きかけがある間と, 確定した文を送っている間は, 画面を離れる前にブラウザの確認を出す
  useLeaveWarning((editing && dirty) || sent)
  const setDraft = (text: string) => {
    setText(text)
    if (!storeKey) return
    if (same(text, saved)) dropDraft(storeKey)
    else saveDraft(storeKey, { text, base: saved })
  }
  /**
   * 確定する (send は書きかけを保存する関数. 確定した答えと同じなら送らない. text は, 押したときに書きかけへ
   * 足して確定する文があるときだけ渡す)
   */
  const confirm = (send: (text: string) => void, text = draft) => {
    setEditing(false)
    setChanged(false)
    if (text !== draft) setDraft(text)
    if (same(text, saved)) {
      if (storeKey) dropDraft(storeKey)
      return
    }
    setSent(true)
    send(text)
  }
  /** 書きかけを捨てて, 確定した答えに戻す (書きかけが違うときは確認する. 戻したかを返す) */
  const cancel = () => {
    if (dirty && !window.confirm(discard)) return false
    setDraft(saved)
    setEditing(saved.trim() === '')
    setChanged(false)
    return true
  }
  return { draft, setDraft, editing, setEditing, dirty, changed, confirm, cancel }
}

/** 文の欄の下のボタン: 書ける間は「確定」(と「やめる」, 「未保存」), 確定した後は「修正」 */
function ConfirmBar({
  question,
  saving,
  editing,
  dirty,
  changed,
  empty,
  picking = false,
  onConfirm,
  onEdit,
  onCancel,
}: {
  question: Question
  saving: boolean
  editing: boolean
  /** 選んで答える欄か (書いて答える欄と, 文とボタンの識別子を分ける) */
  picking?: boolean
  dirty: boolean
  /** 書いている間に, 別のタブや他の段階で答えが書き換えられたか */
  changed: boolean
  /** 確定した答えも書きかけも空か (確定するものが無い) */
  empty: boolean
  onConfirm: () => void
  onEdit: () => void
  onCancel: () => void
}) {
  // 「確定」と「修正」は同じボタンで出し分ける (押した後も focus をボタンに残すため)
  return (
    <div className="mt-1.5 flex flex-wrap items-center gap-2">
      <Button
        // 選んで答える欄は, 確定した後に入力が無いので, 問いへ移ったときの focus をこのボタンが受ける
        id={picking && !editing ? `q-${question.id}` : undefined}
        icon={editing ? Check : Pencil}
        disabled={saving || (editing && empty)}
        aria-describedby={`t-${question.id}`}
        onClick={editing ? onConfirm : onEdit}
      >
        {editing ? '確定' : '修正'}
      </Button>
      {editing && (question.answered || changed) && (
        <Button variant="ghost" disabled={saving} onClick={onCancel}>
          やめる
        </Button>
      )}
      <span role="status" className="flex flex-wrap items-center gap-2">
        {editing && dirty && <Badge tone="warn">未保存</Badge>}
        {editing && changed && (
          <span className="text-xs text-warning-text">
            {picking
              ? '選んでいる間に、確定した答えが変わりました。「やめる」を押すと、選んだものを捨てて、変わった答えに替わります。'
              : '書いている間に、確定した答えが変わりました。「やめる」を押すと、書いた文を捨てて、変わった答えに替わります。'}
          </span>
        )}
      </span>
    </div>
  )
}

/**
 * 文, 数と数の並び: 「確定」か, 1 行の欄では Enter (変換の確定は除く) で保存する (同じ値は送らない).
 * 欄の外へ出ただけでは保存しない. 数の並びはカンマの前後の空白をそろえた文で送り, 数の並びにするのは
 * ML-Quest (空の要素も消さずに送る)
 */
function TextInput({
  question,
  onAnswer,
  saving,
  errorId,
  nextId,
  multiline,
  storeKey,
  own,
  result,
  levers = [],
}: InputState &
  TextState & {
    multiline: boolean
    /** 欄の上に出して選べる文 (4 の節の「何を決めますか」で, 3 の節の打ち手) */
    levers?: string[]
  }) {
  // 1 行の欄は改行を出せない (input は改行を消して詰める) ので, 前の答えの改行は空白にして出す.
  // 直さなければ保存しない (同じ値とみなす)
  const numbers = question.kind === 'numbers'
  const text = savedText(question.value, numbers)
  const saved = multiline ? text : text.replace(/[^\S\r\n]*\r?\n\s*/g, ' ')
  // 空白の違いだけなら同じ値と見る (数の並びは区切りの前後の空白も)
  const { draft, setDraft, editing, setEditing, dirty, changed, confirm, cancel } = useConfirm(
    saved,
    { errorId, storeKey, own, result },
    (a, b) => sameDraft(question.kind, a, b),
  )
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null)
  // 式を書く欄 (書き方の見本を持つ問い) は, 行と字の位置が分かるように等幅の字で, 初めから 6 行ほどにする
  const formula = question.examples !== undefined
  // 見本の行を欄の終わりに書き足す (保存は「確定」で)
  const append = (line: string) => {
    setDraft(draft.trim() === '' ? line : `${draft.replace(/\n+$/, '')}\n${line}`)
    setEditing(true)
    field.current?.focus()
  }
  // 「自分で書く」を押したときの確定した答え. 押した後に確定した答えが変わったら (確定した, 外で
  // 書き換えられた) 外れる. 確定とやめるでも外す
  const [ownAt, setOwnAt] = useState<string | null>(null)
  // 選んだ形にする打ち手は, 欄の文から決める (欄の文が打ち手と同じ文なら, その打ち手を選んだ形).
  // 確定した後, やめた後, 書きかけを戻したときも, 欄の文と選んだ形が合うようにするため
  const typed = oneLine(draft)
  const picked =
    editing && ownAt !== null && ownAt === saved
      ? OWN
      : (levers.find((lever) => lever === typed) ?? null)
  const empty = draft.trim() === '' && saved.trim() === ''
  const commit = () => {
    if (saving || empty) return
    setOwnAt(null)
    confirm((value) =>
      onAnswer(value.trim() === '' ? null : numbers ? listText(value.trim()) : value),
    )
  }
  const props = {
    ref: field,
    id: `q-${question.id}`,
    value: draft,
    readOnly: !editing,
    'aria-busy': saving,
    'aria-invalid': !!errorId,
    'aria-describedby': describedBy(errorId, nextId),
    onChange: (event: { target: { value: string } }) => setDraft(event.target.value),
  }
  return (
    <div>
      {levers.length > 0 && (
        <LeverChoices
          question={question}
          levers={levers}
          picked={picked}
          saving={saving}
          onPick={(lever) => {
            // 自分で書いた文 (打ち手のどれとも違う書きかけ) は, 確認してから替える
            const writing = editing && dirty && typed !== '' && !levers.includes(typed)
            if (writing && !window.confirm('書いた文を捨てて、打ち手の文に替えますか。')) return
            setOwnAt(null)
            // 選んだ打ち手の文を書きかけとして欄に入れる (保存は「確定」で)
            setDraft(lever)
            setEditing(true)
          }}
          onOwn={() => {
            setOwnAt(saved)
            // 打ち手の文が入っていたら空にする. 自分で書いた文は残す
            if (levers.includes(typed)) setDraft('')
            setEditing(true)
            field.current?.focus()
          }}
        />
      )}
      {multiline ? (
        <textarea
          {...props}
          rows={formula ? 6 : 2}
          spellCheck={formula ? false : undefined}
          className={clsx(
            INPUT,
            READ_ONLY,
            'resize-y py-1.5 [field-sizing:content]',
            formula ? 'min-h-32 font-mono' : 'min-h-14',
          )}
        />
      ) : (
        <input
          {...props}
          inputMode={question.kind === 'number' ? 'decimal' : undefined}
          // 数の並びの欄の, カンマで区切る書き方の案内 (意思決定の欄と同じ)
          placeholder={numbers ? '数をカンマで区切って並べる' : undefined}
          // 日本語の変換を確定する Enter では保存しない (Safari で変換中の Enter は keyCode 229)
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229)
              return
            if (editing) commit()
          }}
          className={clsx(INPUT, READ_ONLY, 'h-8', question.kind === 'number' && 'max-w-48')}
        />
      )}
      <ConfirmBar
        question={question}
        saving={saving}
        editing={editing}
        dirty={dirty}
        changed={changed}
        empty={empty}
        onConfirm={commit}
        onEdit={() => {
          setEditing(true)
          field.current?.focus()
        }}
        onCancel={() => {
          if (cancel()) setOwnAt(null)
        }}
      />
      {formula && <FormulaGuide question={question} onCopy={append} saving={saving} />}
    </div>
  )
}

/**
 * 使える名前の一覧の行. 名前を書いた行 (「D: 0.1」「f = …」「x, t: 0..1」) は左側に名前があるので,
 * 名前を重ねて出さない. 1 行に並べて書いた名前は, その行を 1 回だけ出す
 */
function knownRows(known: { name: string; text: string }[]) {
  const rows = known.map(({ name, text }) => {
    const left = (text.split(/[:=\uFF1A\uFF1D]/)[0] ?? '').split(/[,\u3001\uFF0C]/)
    return left.some((part) => part.trim() === name) ? { name: null, text } : { name, text }
  })
  return rows.filter(
    (row, index) => row.name !== null || rows.findIndex((r) => r.text === row.text) === index,
  )
}

/** 式を書く欄の下に出す, 使える名前, 書き方の見本, 使える関数の一覧 */
function FormulaGuide({
  question,
  onCopy,
  saving,
}: {
  question: Question
  onCopy: (line: string) => void
  saving: boolean
}) {
  const functions = useFormulaFunctions()
  const { known = [], examples = [] } = question
  return (
    <div className="mt-3 flex flex-col gap-2 text-xs">
      {known.length > 0 && (
        <div>
          <p className="mb-1 font-medium">使える名前</p>
          <ul aria-label="使える名前" className="flex flex-col gap-0.5">
            {knownRows(known).map(({ name, text }) => (
              <li key={name ?? text} className="flex flex-wrap gap-x-2">
                {name && <code className="font-mono font-medium">{name}</code>}
                <span className="font-mono [overflow-wrap:anywhere]">{text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {/* 答える前は見本を開いておき, 答えた後は閉じて欄を低くする */}
      <details open={!question.answered}>
        <summary className="cursor-pointer font-medium">書き方の見本</summary>
        <table className="mt-1 w-full border-collapse">
          <thead className="sr-only">
            <tr>
              <th>書き方</th>
              <th>意味</th>
            </tr>
          </thead>
          <tbody>
            {examples.map(({ write, means }) => (
              <tr key={write} className="border-t border-line align-top">
                <td className="py-1 pr-2">
                  <code className="font-mono whitespace-pre-wrap">{write}</code>
                  <button
                    type="button"
                    disabled={saving}
                    aria-label={`「${write}」を欄に写す`}
                    onClick={() => onCopy(write)}
                    className="ml-2 text-accent-text underline"
                  >
                    写す
                  </button>
                </td>
                <td className="py-1 text-ink-2">{means}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {functions.length > 0 && (
        <details>
          <summary className="cursor-pointer font-medium">使える関数</summary>
          <table className="mt-1 w-full border-collapse">
            <thead className="sr-only">
              <tr>
                <th>書き方</th>
                <th>意味</th>
              </tr>
            </thead>
            <tbody>
              {functions.map(({ name, write, means }) => (
                <tr key={name} className="border-t border-line align-top">
                  <td className="py-1 pr-2">
                    <code className="font-mono">{write}</code>
                  </td>
                  <td className="py-1 text-ink-2">{means}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
    </div>
  )
}

/**
 * 文の欄の上に出す, 3 の節の打ち手の選択肢と「自分で書く」.
 * 選んでも保存せず, 打ち手の文を下の欄に書きかけとして入れる
 */
function LeverChoices({
  question,
  levers,
  picked,
  saving,
  onPick,
  onOwn,
}: {
  question: Question
  levers: string[]
  picked: string | null
  saving: boolean
  onPick: (lever: string) => void
  onOwn: () => void
}) {
  const hintId = `levers-${question.id}`
  return (
    <div className="mb-2">
      <p id={hintId} className="mb-1 text-xs text-ink-2">
        3 の節の打ち手から選ぶと、下の欄に入ります。決めることの形に短く直してから確定します。
      </p>
      <div
        role="radiogroup"
        aria-labelledby={`t-${question.id}`}
        aria-describedby={hintId}
        className="flex flex-col gap-1"
      >
        {levers.map((lever) => (
          <label key={lever} className="flex items-start gap-2 text-sm">
            <input
              type="radio"
              className="mt-1"
              name={`levers-${question.id}`}
              checked={picked === lever}
              disabled={saving}
              onChange={() => onPick(lever)}
            />
            {lever}
          </label>
        ))}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name={`levers-${question.id}`}
            checked={picked === OWN}
            disabled={saving}
            onChange={onOwn}
          />
          自分で書く
        </label>
      </div>
    </div>
  )
}

/**
 * 選択肢とはいかいいえ: 選んだら保存. 選んだ値をすぐ出し, 保存に失敗したら保存した値に戻す.
 * 保存した答えが今の選択肢 (役割などで絞られる) に無ければ, 目印を付けて出す.
 * 任意の問いは答えを外して空に戻せる
 */
function ChoiceInput({ question, onAnswer, errorId, nextId, saving }: InputState) {
  const saved =
    question.value === null || question.value === undefined ? '' : String(question.value)
  const offered =
    question.kind === 'boolean'
      ? [
          { value: 'true', label: 'はい' },
          { value: 'false', label: 'いいえ' },
        ]
      : question.choices
  const stale = saved !== '' && !offered.some((choice) => choice.value === saved)
  // 古い答えは名前で出す (ML-Quest の value_label. 無ければ値のまま)
  const staleName = question.value_label ?? saved
  const choices: Choice[] = stale
    ? [
        ...offered,
        { value: saved, label: `${staleName}（今の答えに合いません。選び直してください）` },
      ]
    : offered
  // 保存した値が変わったら, 選んだだけの値を捨てる (前の値と比べて描画の中で)
  const [picked, setPicked] = useState<string | null>(null)
  const [base, setBase] = useState(saved)
  if (base !== saved || (errorId && picked !== null)) {
    setBase(saved)
    setPicked(null)
  }
  const current = picked ?? saved
  return (
    <div
      role="radiogroup"
      aria-labelledby={`t-${question.id}`}
      aria-busy={saving}
      className="flex flex-col gap-1"
    >
      {choices.map((choice, index) => {
        // 説明のある選択肢 (今は指標) は, 名前の下に説明の文 (範囲と, 1 に届かないことがある
        // 指標ではそのこと) を出す. ラジオボタンの名前を選択肢の名前のままにするため, 説明は
        // label の外に置き, aria-describedby で結ぶ
        const note = choice.note ? `n-${question.id}-${index}` : undefined
        return (
          <div key={choice.value} className="flex flex-col">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                id={index === 0 ? `q-${question.id}` : undefined}
                aria-describedby={[note, nextId].filter(Boolean).join(' ') || undefined}
                name={question.id}
                value={choice.value}
                checked={current === choice.value}
                onChange={() => {
                  setPicked(choice.value)
                  onAnswer(question.kind === 'boolean' ? choice.value === 'true' : choice.value)
                }}
              />
              {choice.label}
            </label>
            {note && (
              <p id={note} className="ml-5 text-xs text-ink-3">
                {choice.note}
              </p>
            )}
          </div>
        )
      })}
      {/* 合わない答えと, 任意の問いの答え (分からなければ空に戻せるように) は外せる */}
      {(stale || (!question.required && saved !== '')) && (
        <button
          type="button"
          disabled={saving}
          aria-describedby={`t-${question.id}`}
          onClick={() => onAnswer(null)}
          className="self-start text-xs text-accent-text underline"
        >
          答えを外す
        </button>
      )}
    </div>
  )
}

/**
 * 複数選ぶ問い: 選び終えたら「確定」で保存する. 1 つ押すたびには保存しない (途中の組み合わせで次の問いへ
 * 移ったり, 役割が自動で入ったりしないように). 選んでいる途中のものは, 文の欄の書きかけと同じく残す
 */
function PickInput({
  question,
  onAnswer,
  saving,
  errorId,
  nextId,
  storeKey,
  own,
  result,
}: InputState & TextState) {
  const [typed, setTyped] = useTyped(storeKey)
  const { draft, setDraft, editing, setEditing, dirty, changed, confirm, cancel } = useConfirm(
    savedText(question.value),
    { errorId, storeKey, own, result },
    (a, b) => sameDraft(question.kind, a, b),
    DISCARD_PICKED,
    typed !== '',
  )
  const values = splitLines(draft)
  const waiting = typedValue(question.choices, typed)
  return (
    <div>
      <ChoicesInput
        question={question}
        values={values}
        typed={typed}
        editing={editing}
        saving={saving}
        errorId={errorId}
        nextId={nextId}
        onChange={(next) => setDraft(next.join('\n'))}
        onType={setTyped}
      />
      <ConfirmBar
        picking
        question={question}
        saving={saving}
        editing={editing}
        dirty={dirty || waiting !== ''}
        changed={changed}
        empty={values.length === 0 && waiting === '' && !question.answered}
        onConfirm={() => {
          const all =
            waiting === '' || values.includes(waiting)
              ? values
              : orderedValues(question.choices, [...values, waiting])
          setTyped('')
          confirm((text) => {
            const picked = splitLines(text)
            onAnswer(picked.length > 0 ? picked : null)
          }, all.join('\n'))
        }}
        onEdit={() => setEditing(true)}
        onCancel={() => {
          // 選んだものが違うときは cancel が確認する. 足していない文だけのときも, 消す前に確認する
          if (!dirty && waiting !== '' && !window.confirm(DISCARD_PICKED)) return
          if (cancel()) setTyped('')
        }}
      />
    </div>
  )
}

/**
 * ほかの段から受け取るもの: 書き終えたら「確定」で保存する. 段か受け取るものが足りない行があれば保存せず,
 * 足りない項目へ移る. 何も書いていない行は送らない
 */
function PartUsesInput({
  question,
  onAnswer,
  saving,
  errorId,
  nextId,
  storeKey,
  own,
  result,
}: InputState & TextState) {
  const { draft, setDraft, editing, setEditing, dirty, changed, confirm, cancel } = useConfirm(
    usesText(question.value),
    { errorId, storeKey, own, result },
    (a, b) => sameDraft(question.kind, a, b),
    '書いたものを捨てて、確定した答えに戻しますか。',
  )
  const [missing, setMissing] = useState<Missing | null>(null)
  const parts = question.parts ?? []
  // 書いている間に段の名前が変わったら, 書きかけも同じ段を指すように直す
  const [names, setNames] = useState(parts)
  if (JSON.stringify(names) !== JSON.stringify(parts)) {
    setNames(parts)
    if (editing && dirty) setDraft(rowsText(renamedRows(textRows(draft), names, parts)))
  }
  const rows = editing ? currentRows(textRows(draft), parts) : textRows(draft)
  const blank = rows.every((row) => blankUse(row, parts))
  const empty = blank && !question.answered
  // 選んだ段が消えて何も残らなければ, 書きかけの無い形にする (空の欄が未保存のままになるため)
  if (editing && dirty && empty) setDraft('')
  const commit = () => {
    const lacking = missingIn(question, rows)
    setMissing(lacking)
    // 空の欄の Enter では確定しない (「確定」のボタンも押せない)
    if (lacking || empty) return
    const uses = rows
      .filter((row) => !blankUse(row, parts))
      .map((row) => receivedOf(question.choices, row))
    confirm(() => onAnswer(uses.length > 0 ? uses : null), usesText(uses))
  }
  return (
    <div>
      <UsesInput
        question={question}
        rows={rows}
        editing={editing}
        saving={saving}
        missing={missing}
        errorId={errorId}
        nextId={nextId}
        onChange={(next: UseRow[]) => {
          setMissing(null)
          // 空に戻した行は, 初めから選んである段も除く (段だけが残ると, 未保存のままになるため)
          setDraft(rowsText(next.map((row) => (blankUse(row, parts) ? BLANK_USE : row))))
        }}
        onSubmit={commit}
      />
      <ConfirmBar
        picking
        question={question}
        saving={saving}
        editing={editing}
        dirty={dirty}
        changed={changed}
        empty={empty}
        onConfirm={commit}
        onEdit={() => setEditing(true)}
        onCancel={() => {
          if (cancel()) setMissing(null)
        }}
      />
    </div>
  )
}

/**
 * この画面が知らない形の問い (新しい ML-Quest が足した形). 今の答えを読むだけにする (別の形の欄を出すと,
 * 押したときに答えの形が壊れるため)
 */
function UnknownInput({ question, nextId }: InputState) {
  const { value } = question
  const text =
    value === null || value === undefined
      ? ''
      : Array.isArray(value) && value.every((item) => typeof item !== 'object')
        ? value.join('\n')
        : typeof value === 'object'
          ? JSON.stringify(value, null, 2)
          : String(value)
  return (
    <div>
      <p className="text-xs text-warning-text">
        この画面は、この問いの答え方にまだ対応していません。今の答えはそのまま残ります。アプリを更新すると、答えられます。
      </p>
      <textarea
        id={`q-${question.id}`}
        readOnly
        value={text}
        placeholder="まだ答えていません"
        aria-describedby={nextId}
        rows={2}
        className={clsx(INPUT, READ_ONLY, 'mt-1 min-h-14 py-1.5 [field-sizing:content]')}
      />
    </div>
  )
}

/** 列の名前: 使えるデータの列から選ぶ. 列に無い古い答えも目印を付けて出し, 外せるようにする */
function ColumnInput({
  question,
  columns,
  known = columns,
  onAnswer,
  saving,
  nextId,
}: InputState & { columns: string[]; known?: string[] }) {
  if (question.kind === 'column') {
    const value = typeof question.value === 'string' ? question.value : ''
    const stale = value && !columns.includes(value)
    return (
      <select
        id={`q-${question.id}`}
        value={value}
        aria-busy={saving}
        aria-describedby={nextId}
        onChange={(event) => onAnswer(event.target.value || null)}
        className={clsx(INPUT, 'h-8 max-w-72')}
      >
        <option value="">選ぶ</option>
        {stale && <option value={value}>{value}（使えるデータの列にありません）</option>}
        {columns.map((column) => (
          <option key={column} value={column}>
            {column}
          </option>
        ))}
      </select>
    )
  }
  const chosen = Array.isArray(question.value)
    ? question.value.filter((v): v is string => typeof v === 'string')
    : []
  const stale = chosen.filter((name) => !columns.includes(name))
  return (
    <fieldset aria-busy={saving} className="flex flex-wrap gap-x-4 gap-y-1">
      <legend className="sr-only">{question.title}</legend>
      {[...columns, ...stale].map((column, index) => (
        <label key={column} className="flex items-center gap-1.5 font-mono text-sm">
          <input
            type="checkbox"
            id={index === 0 ? `q-${question.id}` : undefined}
            aria-describedby={nextId}
            checked={chosen.includes(column)}
            onChange={(event) => {
              // 使えるデータの列の順で並べ, 外したものは除く
              const next = event.target.checked
                ? columns.filter((c) => c === column || chosen.includes(c))
                : chosen.filter((c) => c !== column)
              onAnswer(next.length ? next : null)
            }}
          />
          {column}
          {stale.includes(column) && (
            <span className="font-sans text-xs text-critical-text">
              {known.includes(column) ? '（候補にありません）' : '（列にありません）'}
            </span>
          )}
        </label>
      ))}
    </fieldset>
  )
}

/** 列の並び: 1 行に 1 つ書く. 使えるデータの列はファイルから読める */
function ListInput({
  question,
  onAnswer,
  saving,
  errorId,
  nextId,
  onReadColumns,
  dataAttached,
  storeKey,
  own,
  result,
}: InputState & TextState & { onReadColumns?: (path?: string) => void; dataAttached?: boolean }) {
  const saved = savedText(question.value)
  const { draft, setDraft, editing, setEditing, dirty, changed, confirm, cancel } = useConfirm(
    saved,
    { errorId, storeKey, own, result },
    (a, b) => sameDraft(question.kind, a, b),
  )
  const field = useRef<HTMLTextAreaElement>(null)
  const [picking, setPicking] = useState(false)
  const empty = draft.trim() === '' && saved.trim() === ''
  const commit = () => {
    if (saving || empty) return
    confirm((value) => {
      const names = splitLines(value)
      onAnswer(names.length ? names : null)
    })
  }
  return (
    <div className="flex flex-col gap-2">
      <div>
        <textarea
          ref={field}
          id={`q-${question.id}`}
          value={draft}
          readOnly={!editing}
          rows={Math.min(8, Math.max(3, draft.split('\n').length))}
          aria-busy={saving}
          aria-invalid={!!errorId}
          aria-describedby={describedBy(errorId, nextId)}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="1 行に 1 つ"
          className={clsx(INPUT, READ_ONLY, 'py-1.5 font-mono')}
        />
        <ConfirmBar
          question={question}
          saving={saving}
          editing={editing}
          dirty={dirty}
          changed={changed}
          empty={empty}
          onConfirm={commit}
          onEdit={() => {
            setEditing(true)
            field.current?.focus()
          }}
          onCancel={cancel}
        />
      </div>
      {onReadColumns && (
        <div>
          {/* 手元のデータが入っていれば, 入れたデータから直に読む. 別のファイルも選べる */}
          <div className="flex flex-wrap gap-2">
            <Button
              icon={FileSpreadsheet}
              disabled={saving}
              onClick={() => (dataAttached ? onReadColumns() : setPicking(true))}
            >
              {dataAttached ? '入れたデータから読む' : 'データのファイルから読む'}
            </Button>
            {dataAttached && (
              <>
                <Button
                  disabled={saving}
                  aria-describedby={`other-${question.id}`}
                  onClick={() => setPicking(true)}
                >
                  別のファイルから読む
                </Button>
                <span id={`other-${question.id}`} className="sr-only">
                  入れたデータとは別の表のファイルを選び、1 行目から列を読みます。
                </span>
              </>
            )}
          </div>
        </div>
      )}
      {picking && onReadColumns && (
        <PathPicker
          title="データのファイルを選ぶ"
          description="csv、tsv、Excel、parquet の先頭の行から列の名前を読みます。中身は読みません。"
          pickDirs={false}
          onClose={() => setPicking(false)}
          onPick={(path) => {
            setPicking(false)
            onReadColumns(path)
          }}
        />
      )}
    </div>
  )
}

/**
 * 要因と打ち手の欄. 書いた文を全て読めるように, 折り返して書いた分だけ高くする
 * (field-sizing の無いブラウザは縦に広げられる)
 */
const LEVER_TEXT = clsx(INPUT, 'min-h-8 resize-y py-1.5 [field-sizing:content]')

/** 要因と打ち手: 行を足して書き, 保存を押す */
function LeversInput({ question, onAnswer, saving, nextId }: InputState) {
  const saved = toLevers(question.value)
  const [rows, setRows] = useState<Lever[]>(
    saved.length ? saved : [{ cause: '', lever: '', ml: false }],
  )
  const kept = rows
    .map((r) => ({ cause: r.cause.trim(), lever: r.lever.trim(), ml: r.ml }))
    .filter((r) => r.cause || r.lever)
  const dirty = JSON.stringify(kept) !== JSON.stringify(saved)
  const update = (index: number, patch: Partial<Lever>) =>
    setRows(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  return (
    <div className="flex flex-col gap-2">
      {/* 1 行ずつ, 要因と打ち手を縦に並べる (狭い列に横に並べると文が細く切れるため) */}
      <ol className="flex flex-col gap-2" aria-labelledby={`t-${question.id}`}>
        {rows.map((row, index) => (
          <li key={index} className="flex flex-col gap-1 rounded-lg border border-line p-2">
            <span aria-hidden className="text-xs text-ink-3">
              要因
            </span>
            <textarea
              id={index === 0 ? `q-${question.id}` : undefined}
              aria-label={`要因 ${index + 1}`}
              aria-describedby={index === 0 ? nextId : undefined}
              value={row.cause}
              onChange={(event) => update(index, { cause: event.target.value })}
              rows={1}
              className={LEVER_TEXT}
            />
            <span aria-hidden className="text-xs text-ink-3">
              打ち手
            </span>
            <textarea
              aria-label={`打ち手 ${index + 1}`}
              value={row.lever}
              onChange={(event) => update(index, { lever: event.target.value })}
              rows={1}
              className={LEVER_TEXT}
            />
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  aria-label={`${index + 1} 行目を機械学習で手伝う`}
                  checked={row.ml}
                  onChange={(event) => update(index, { ml: event.target.checked })}
                />
                機械学習で手伝う
              </label>
              <Button
                variant="ghost"
                icon={Trash2}
                aria-label={`${index + 1} 行目を消す`}
                disabled={rows.length === 1}
                onClick={() => setRows(rows.filter((_, i) => i !== index))}
              />
            </div>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button icon={Plus} onClick={() => setRows([...rows, { cause: '', lever: '', ml: false }])}>
          行を足す
        </Button>
        <Button
          icon={Save}
          disabled={saving || !dirty}
          onClick={() => onAnswer(kept.length ? kept : null)}
        >
          保存
        </Button>
        <span role="status" className="self-center">
          {dirty && <Badge tone="warn">未保存</Badge>}
        </span>
      </div>
    </div>
  )
}

/** 段のつなぎの 1 つ (前の段の名前, 前の段の出力の列, この段の入力の列) */
interface Link {
  part: string
  output: string
  column: string
}

/** 保存したつなぎを読む (形の合わないものは除く) */
function toLinks(value: unknown): Link[] {
  if (!Array.isArray(value)) return []
  return value.filter(
    (item): item is Link =>
      typeof item === 'object' &&
      item !== null &&
      typeof (item as Link).part === 'string' &&
      typeof (item as Link).output === 'string' &&
      typeof (item as Link).column === 'string',
  )
}

/**
 * 段のつなぎ: 前の段の出力の列ごとに, この段のどの入力の列に入れるかを選んで保存を押す.
 * 入力の列はこの段の使える列から選ぶ (列が無ければ書く). 空はつながない
 */
function LinksInput({
  question,
  onAnswer,
  saving,
  nextId,
  columns,
}: InputState & { columns: string[] }) {
  const outputs = question.choices.filter(
    (choice): choice is typeof choice & { part: string; output: string } =>
      typeof choice.part === 'string' && typeof choice.output === 'string',
  )
  const saved = toLinks(question.value)
  const keyOf = (part: string, output: string) => `${part}\u0000${output}`
  const [draft, setDraft] = useState<Record<string, string>>(() =>
    Object.fromEntries(saved.map((link) => [keyOf(link.part, link.output), link.column])),
  )
  const links = outputs
    .map((choice) => ({
      part: choice.part,
      output: choice.output,
      column: (draft[keyOf(choice.part, choice.output)] ?? '').trim(),
    }))
    .filter((link) => link.column !== '')
  // 選べる出力に無い保存済みのつなぎ (前の段の答えが変わったもの) は保存し直すと消える
  const dirty = JSON.stringify(links) !== JSON.stringify(saved)
  if (outputs.length === 0)
    return (
      <p className="text-xs text-ink-3">
        前の段の目的変数に答えると、その出力の列をこの段の入力につなげます。
      </p>
    )
  // 2 列にするかは画面でなく欄の幅で決める (問いの列が狭い画面でラベルが潰れないように)
  return (
    <div className="@container flex flex-col gap-2">
      <ul className="flex flex-col gap-2">
        {outputs.map((choice) => {
          const key = keyOf(choice.part, choice.output)
          const id = `q-${question.id}-${choice.part}-${choice.output}`
          const value = draft[key] ?? ''
          return (
            <li
              key={key}
              className="grid items-center gap-2 @min-[26rem]:grid-cols-[minmax(0,1fr)_14rem]"
            >
              <label htmlFor={id} className="text-sm break-words">
                「{choice.part}」の段の <span className="font-mono">{choice.output}</span>{' '}
                を入れる列
              </label>
              {columns.length > 0 ? (
                <select
                  id={id}
                  aria-describedby={nextId}
                  value={value}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  className={clsx(INPUT, 'h-8')}
                >
                  <option value="">つながない</option>
                  {/* 保存した列が使える列に無くても選んだまま出す */}
                  {value !== '' && !columns.includes(value) && (
                    <option value={value}>{value}</option>
                  )}
                  {columns.map((column) => (
                    <option key={column} value={column}>
                      {column}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  aria-describedby={nextId}
                  value={value}
                  placeholder="列の名前（空はつながない）"
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                  className={clsx(INPUT, 'h-8')}
                />
              )}
            </li>
          )
        })}
      </ul>
      <div className="flex gap-2">
        <Button
          icon={Save}
          disabled={saving || !dirty}
          onClick={() => onAnswer(links.length ? links : null)}
        >
          保存
        </Button>
        <span role="status" className="self-center">
          {dirty && <Badge tone="warn">未保存</Badge>}
        </span>
      </div>
    </div>
  )
}

/** 意思決定: 型を選び, 損得と制約を書いて保存を押す (型を選び直すと消せる) */
function DecisionInput({ question, onAnswer, saving, nextId }: InputState) {
  const value = question.value
  const saved =
    value && typeof value === 'object' && !Array.isArray(value) && 'type' in value
      ? (value as Decision)
      : null
  const [kind, setKind] = useState<Decision['type'] | ''>(saved?.type ?? '')
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      Object.entries(saved ?? {})
        .filter(([key]) => key !== 'type')
        .map(([key, item]) => [key, decisionText(item)]),
    ),
  )
  const types = question.choices
  const all = types.find((type) => type.value === kind)?.fields ?? []
  const fields = decisionFields(all, values)
  const known = types.some((type) => type.value === kind)
  const draft = kind && known ? decisionDraft(kind, all, values) : null
  // 知らない型は保存できない (選び直すまで, 保存した答えをそのまま残す)
  const dirty = kind && !known ? false : draft ? !sameDecision(draft, saved) : saved !== null
  // 欄を 2 列にするかは画面でなく欄の幅で決める (問いの列が狭い画面で欄が細くならないように)
  return (
    <div className="@container flex flex-col gap-3">
      <select
        id={`q-${question.id}`}
        value={kind}
        aria-describedby={nextId}
        onChange={(event) => setKind(event.target.value as Decision['type'] | '')}
        className={clsx(INPUT, 'h-8 max-w-96')}
      >
        <option value="">型を選ぶ（選ばずに保存すると答えが消えます）</option>
        {/* 手で書いた知らない型も出す (保存で黙って欄を消さないように) */}
        {kind && !types.some((type) => type.value === kind) && (
          <option value={kind}>{kind}（知らない型）</option>
        )}
        {types.map((type) => (
          <option key={type.value} value={type.value}>
            {type.label}
          </option>
        ))}
      </select>
      {fields.length > 0 && (
        <div className="grid gap-2 @min-[26rem]:grid-cols-2">
          {fields.map((field) => (
            <div key={field.key}>
              <label
                htmlFor={`d-${question.id}-${field.key}`}
                className="mb-1 block text-xs text-ink-2"
              >
                {field.label}
              </label>
              {field.choices ? (
                <select
                  id={`d-${question.id}-${field.key}`}
                  value={values[field.key] ?? ''}
                  onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                  className={clsx(INPUT, 'h-8')}
                >
                  <option value="">{field.unset ?? '選ぶ'}</option>
                  {/* 手で書いた知らない値も出す (選び直せるように) */}
                  {values[field.key] &&
                    !field.choices.some((choice) => choice.value === values[field.key]) && (
                      <option value={values[field.key]}>{values[field.key]}（知らない値）</option>
                    )}
                  {field.choices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={`d-${question.id}-${field.key}`}
                  value={values[field.key] ?? ''}
                  // 数の並びの欄の, カンマで区切る書き方の案内
                  placeholder={field.list ? '数をカンマで区切って並べる' : undefined}
                  aria-describedby={kind === 'price' ? `d-${question.id}-ratio` : undefined}
                  onChange={(event) => setValues({ ...values, [field.key]: event.target.value })}
                  className={clsx(INPUT, 'h-8')}
                />
              )}
            </div>
          ))}
        </div>
      )}
      {/* 値段の判断の欄の, 割合の小数で答える案内 (ML-Quest の答えの形. 画面の表示は %) */}
      {kind === 'price' && (
        <p id={`d-${question.id}-ratio`} className="text-xs text-ink-2">
          割合は小数で書く（0.1 は 10 %）。
        </p>
      )}
      <div className="flex gap-2">
        <Button icon={Save} disabled={saving || !dirty} onClick={() => onAnswer(draft)}>
          保存
        </Button>
        {dirty && (
          <span className="self-center">
            <Badge tone="warn">未保存</Badge>
          </span>
        )}
      </div>
    </div>
  )
}

// 入れている間に時間の目安を出す下限の秒 (選んだときの確認と同じ)
const ESTIMATE_SECONDS = 15

/** グラフとして読んだデータの枚数と, 列の選び直し */
export interface GraphReading {
  count: number
  busy: boolean
  error: unknown
  onChoose: () => void
}

/** 手元のデータをグラフとして読んだことと, グラフの枚数. 列を選び直すボタンを添える */
function GraphNote({ graph }: { graph: GraphReading }) {
  return (
    <div className="flex flex-col gap-1 text-xs text-ink-2">
      <p>
        {`グラフとして読みました（${graph.count.toLocaleString()} 枚）。`}
        {graph.count === 1 &&
          'グラフが何枚も入ったデータなら、下のボタンから「グラフの番号の列」を選んでください。'}
      </p>
      <div>
        <Button disabled={graph.busy} onClick={graph.onChoose}>
          グラフの列を選び直す
        </Button>
      </div>
      {graph.error !== null && graph.error !== undefined && <ErrorBox error={graph.error} />}
    </div>
  )
}

/** データの種類の名前 (ML-EDA の KIND_NAMES を /api/names から引く. 読むまではキーのまま) */
function KindName({ kind }: { kind: string }) {
  const kindName = useKindName()
  return <>{kindName(kind)}</>
}

const PAIR_KINDS: Record<PairKind, string> = { image: '画像', audio: '音声', pointcloud: '点群' }

/**
 * フォルダに分けた画像, 音声, 点群を組として読んだことと, 式で使う名前がどのフォルダのものか.
 * 式の名前は image や audio になり, フォルダの名前が残らないので, 式を書く前に分かるようにする.
 * 種類が混ざる組では, 名前ごとに種類を添える
 */
function PairsNote({ pairs }: { pairs: FolderPairs }) {
  const items = pairs.items.map((item) => ({
    place: `${item.name} が「${item.folder}」`,
    kind: PAIR_KINDS[item.kind ?? pairs.kind],
  }))
  const kinds = [...new Set(items.map((item) => item.kind))]
  const places =
    kinds.length === 1
      ? `${items.map((item) => item.place).join('、')}の${kinds[0]}`
      : items.map((item) => `${item.place}の${item.kind}`).join('、')
  return (
    <p className="text-xs text-ink-2">
      {`${kinds.join(kinds.length === 2 ? 'と' : '、')}の組として読みました（${pairs.count.toLocaleString()} 組）。式では、${places}です。`}
    </p>
  )
}

/** 形を並べる配列の数の上限. 長い一覧で, 次の問いが画面の外に押し出されないようにする */
const SHOWN_ARRAYS = 6

/** 数値の配列の名前と 1 件の形. 名前は元のファイルのもの */
function ArraysNote({ arrays }: { arrays: ArrayShape[] }) {
  const shapes = arrays
    .slice(0, SHOWN_ARRAYS)
    .map((item) => `${item.name} が ${item.shape.join(' × ') || '1'}`)
    .join('、')
  const rest = arrays.length - SHOWN_ARRAYS
  return (
    <p className="text-xs text-ink-2">
      {`1 件の形は、${shapes} です${rest > 0 ? `（ほかに ${rest} つ）` : ''}。`}
    </p>
  )
}

/** 1 行が 1 つのファイルか配列の種類. 表ではないので, 行と列でなく件で数える */
const ITEM_KINDS = ['image', 'audio', 'pointcloud', 'array']

/**
 * 手元のデータ: 場所を選んで入れる (問題の設定の保存場所にコピーし, 場所と読み方を持つ). 表のファイルか,
 * ML-EDA のバージョン 2 のデータセットのディレクトリ (概要は無く, 件数などは確認に出る)
 */
function SourceInput({
  question,
  saving,
  nextId,
  overview,
  broken,
  onAttach,
  onDetach,
  graph,
  pairs,
  arrays,
}: InputState & {
  overview: Insight['overview'] | undefined
  /** 場所か手元のデータの項目にエラーがあるか (手で書いた数や並びなど. エラーメッセージは欄の下に出る) */
  broken: boolean
  onAttach?: (path: string) => void
  onDetach?: () => void
  graph?: GraphReading
  pairs?: FolderPairs
  arrays?: ArrayShape[]
  /** 列から選ぶ問いで, 入れたデータを ML-Quest が見て絞った候補 (undefined は絞らず全ての列) */
  candidates?: string[]
}) {
  const [picking, setPicking] = useState(false)
  const api = useApi()
  // 選んだ場所ごとの確認の結果 (入れている間に, 時間の目安を出すため)
  const checks = useRef(new Map<string, DataCheck>())
  const [estimate, setEstimate] = useState<DataCheck | null>(null)
  // 入れ終えたら (失敗も) 目安を消す (保存の状態が変わった描画で直す)
  const [wasSaving, setWasSaving] = useState(saving)
  if (saving !== wasSaving) {
    setWasSaving(saving)
    if (!saving) setEstimate(null)
  }
  const value = typeof question.value === 'string' ? question.value : ''
  // 場所が文字でない間も外せるように (入れ直す以外の道)
  const detachable = !!value || broken
  const counted = overview !== undefined && overview !== null && ITEM_KINDS.includes(overview.kind)
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <span
          id={`q-${question.id}`}
          role="group"
          aria-labelledby={`t-${question.id}`}
          aria-describedby={nextId}
          tabIndex={-1}
          className="text-sm break-all"
          // 全体のパスは慣れた人向けなので, 下の「場所」の中と title に置く
          title={value || undefined}
        >
          {value ? fileName(value) : broken ? '場所が誤っています（下の確認）' : '-'}
        </span>
        {onAttach && (
          <Button icon={Database} disabled={saving} onClick={() => setPicking(true)}>
            {detachable ? 'データを入れ直す' : 'データを入れる'}
          </Button>
        )}
        {/* 入れた CSV の読み方を後から変えるボタンは, ② 調整する欄の「データの読み方」に置く */}
        {detachable && onDetach && (
          <Button
            variant="ghost"
            disabled={saving}
            onClick={() =>
              window.confirm(
                'データを外しますか。保存先のコピーを消し、元のファイルは変わりません。',
              ) && onDetach()
            }
          >
            データを外す
          </Button>
        )}
      </div>
      {value && <PlaceDetails path={value} />}
      {saving && estimate?.seconds && estimate.seconds[1] >= ESTIMATE_SECONDS && (
        <p role="status" className="text-xs text-ink-2">
          データを保存先にコピーして読んでいます。目安は {checkDuration(estimate)}です。
        </p>
      )}
      {overview && (
        <p className="text-xs text-ink-2">
          {counted ? (
            <>
              {overview.rows.toLocaleString()} 件（
              <KindName kind={overview.kind} />
            </>
          ) : (
            <>
              {overview.rows.toLocaleString()} 行、{overview.columns} 列（
              <KindName kind={overview.kind === 'timeseries' ? 'timeseries' : 'table'} />
            </>
          )}
          {overview.start && overview.end
            ? `、${overview.start.slice(0, 10)} から ${overview.end.slice(0, 10)}`
            : ''}
          {overview.sampled && overview.sample_rows
            ? `、分析は ${overview.sample_rows.toLocaleString()} ${counted ? '件' : '行'}の見本で`
            : ''}
          ）
        </p>
      )}
      {graph && <GraphNote graph={graph} />}
      {pairs && <PairsNote pairs={pairs} />}
      {arrays && <ArraysNote arrays={arrays} />}
      {picking && onAttach && (
        <PathPicker
          title="手元のデータを選ぶ"
          description={
            <>
              <p>
                表のファイル (csv、xlsx
                など)、画像のフォルダ、テキストのファイル、データセットのフォルダ、頂点の表と辺の表のフォルダを選べます。
              </p>
              <p>選ぶと、読めるかどうかと、入れるのにかかる時間の目安が下に出ます。</p>
              <p>選んだデータは、問題の設定の保存先にコピーします。</p>
              <details className="mt-1">
                <summary className="cursor-pointer">詳しく</summary>
                <ul className="mt-1 list-disc pl-5">
                  <li>画像のフォルダは、フォルダの行を選んで「選ぶ」を押す。</li>
                  <li>
                    画像のラベルは、クラスごとのフォルダ (cat、dog など)
                    に分けて付ける。ラベルを書いた表のファイルは使わない。
                  </li>
                  <li>
                    データセットとは、{STAGE_NAMES.data}
                    の段階で「ファイルの組を書き出す」を使って書き出したフォルダ (dataset.yaml
                    がある)。画像と領域の組か、撮影と点群の組。
                  </li>
                  <li>画像の領域の予測と、撮影から点群を作る予測には、このデータセットを使う。</li>
                  <li>
                    「学習用に書き出す」で書き出したデータセットは入れられない。書き出す前の、元の表のファイルか画像のフォルダを入れる。
                    入れると、{STAGE_NAMES.data}
                    の段階がこのデータを読み、学習用のデータセットを書き出す。
                  </li>
                  <li>{STAGE_NAMES.data}の段階と同じ読み方で読む。</li>
                </ul>
              </details>
            </>
          }
          onClose={() => setPicking(false)}
          checkPicked={async (path) => {
            const check = await api.checkData(path)
            checks.current.set(path, check)
            return pickedCheck(check)
          }}
          onPick={(path) => {
            setPicking(false)
            setEstimate(checks.current.get(path) ?? null)
            onAttach(path)
          }}
        />
      )}
    </div>
  )
}

/** 期の数の文字の正規化 ("07" や "7.0" を, 保存した値と同じ "7" に) */
function normalPeriods(text: string): string {
  const trimmed = text.trim()
  const number = Number(trimmed)
  return trimmed !== '' && Number.isFinite(number) ? String(number) : trimmed
}

/** 今のやり方の欄の値の文字 (列の名前はそのまま, 期の数は正規化) */
function baselineText(key: string, text: string): string {
  return key === 'column' ? text.trim() : normalPeriods(text)
}

/**
 * 今のやり方をデータで書く: 種類を選び, 欄 (期の数か列) を書いて保存を押す. 種類と欄の名前は
 * ML-Quest の問いの選択肢 (答えた意思決定の型に使えるものだけ) と欄から
 */
function BaselineInput({
  question,
  columns,
  onAnswer,
  saving,
  errorId,
  nextId,
}: InputState & { columns: string[] }) {
  const value = question.value
  const saved =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  const savedType = typeof saved?.type === 'string' ? saved.type : ''
  const [kind, setKind] = useState<string>(savedType)
  // 欄の書きかけ (種類を変えても残す. 期の数の既定は 7)
  const [texts, setTexts] = useState<Record<string, string>>(() => {
    const initial: Record<string, string> = { periods: '7' }
    for (const [key, item] of Object.entries(saved ?? {}))
      if (key !== 'type' && item !== null && item !== undefined) initial[key] = String(item)
    return initial
  })
  const choice = question.choices.find((item) => item.value === kind)
  // 今の選択肢に無い保存した種類 (意思決定の型を変えたなど) は, 選べない目印を付けて残す
  const unavailable = savedType !== '' && !question.choices.some((c) => c.value === savedType)
  const fields = choice?.fields ?? []
  const fieldText = (key: string) => baselineText(key, texts[key] ?? '')
  const draft = kind
    ? {
        type: kind,
        ...Object.fromEntries(fields.map((field) => [field.key, fieldText(field.key)])),
      }
    : null
  const savedText = JSON.stringify(
    saved
      ? {
          type: savedType,
          ...Object.fromEntries(fields.map((field) => [field.key, String(saved[field.key] ?? '')])),
        }
      : null,
  )
  // 選べない種類のままなら保存しない (変えていない扱い)
  const dirty = !(unavailable && kind === savedType) && JSON.stringify(draft) !== savedText
  const valid = fields.every((field) =>
    field.key === 'column'
      ? fieldText(field.key) !== ''
      : /^[1-9][0-9]*$/.test(fieldText(field.key)),
  )
  const setText = (key: string, text: string) => setTexts((old) => ({ ...old, [key]: text }))
  // 保存した書き方が今の型で使えないまま (選び直すまで保存しない)
  const stuck = unavailable && kind === savedType
  const stuckId = `u-${question.id}`
  return (
    <div className="flex flex-col gap-2">
      <select
        id={`q-${question.id}`}
        value={kind}
        aria-invalid={!!errorId || stuck}
        aria-describedby={describedBy(errorId, stuck && stuckId, `h-${question.id}`, nextId)}
        onChange={(event) => setKind(event.target.value)}
        className={clsx(INPUT, 'h-8 max-w-96')}
      >
        <option value="">-</option>
        {unavailable && (
          <option value={savedType} disabled={kind !== savedType}>
            {savedType}（使えません）
          </option>
        )}
        {question.choices.map((item) => (
          <option key={item.value} value={item.value}>
            {item.label}
          </option>
        ))}
      </select>
      <p id={`h-${question.id}`} className="text-xs text-ink-3">
        「-」を選んで保存すると、答えが消えます。
      </p>
      {fields.map((field) =>
        field.key === 'column' ? (
          <label key={field.key} className="flex items-center gap-2 text-sm">
            {field.label}
            {columns.length === 0 ? (
              <input
                value={texts.column ?? ''}
                placeholder="列の名前（5 の使えるデータの列に答えると選べます）"
                aria-invalid={!!errorId}
                aria-describedby={errorId}
                onChange={(event) => setText('column', event.target.value)}
                className={clsx(INPUT, 'h-8 w-96')}
              />
            ) : (
              <select
                value={texts.column ?? ''}
                aria-invalid={!!errorId}
                aria-describedby={errorId}
                onChange={(event) => setText('column', event.target.value)}
                className={clsx(INPUT, 'h-8 max-w-72')}
              >
                <option value="">選ぶ</option>
                {texts.column && !columns.includes(texts.column) && (
                  <option value={texts.column}>{texts.column}（列にありません）</option>
                )}
                {columns.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            )}
          </label>
        ) : (
          <label key={field.key} className="flex items-center gap-2 text-sm">
            {field.label}
            <input
              value={texts[field.key] ?? ''}
              type="number"
              min={1}
              step={1}
              aria-invalid={!!errorId}
              aria-describedby={errorId}
              onChange={(event) => setText(field.key, event.target.value)}
              className={clsx(INPUT, 'h-8 w-24')}
            />
          </label>
        ),
      )}
      {stuck && (
        <FieldError id={stuckId}>
          保存した書き方（{savedType}
          ）は、今の意思決定の型では使えません。選び直すか、「-」を選んで保存して消してください。
        </FieldError>
      )}
      <div className="flex gap-2">
        <Button icon={Save} disabled={saving || !dirty || !valid} onClick={() => onAnswer(draft)}>
          保存
        </Button>
        {dirty && (
          <span className="self-center">
            <Badge tone="warn">未保存</Badge>
          </span>
        )}
      </div>
    </div>
  )
}

/** データからの答えの候補 (押すと答える. 列の並びの問いは今の答えに足す) */
function Suggestions({
  question,
  suggestion,
  onAnswer,
  saving,
}: {
  question: Question
  suggestion: Suggestion
  onAnswer: Answer
  saving: boolean
}) {
  const many = question.kind === 'columns'
  const current = Array.isArray(question.value)
    ? question.value.filter((v): v is string => typeof v === 'string')
    : []
  const pick = (value: string) => onAnswer(many ? Array.from(new Set([...current, value])) : value)
  // 選択肢の問い (タスクなど) は, 値でなく選択肢の名前で出す
  const labelOf = (value: string) =>
    question.choices.find((c) => c.value === value)?.label.split(' (')[0] ?? value
  const labelId = `s-${question.id}`
  return (
    <div className="mt-2 rounded-lg border border-dashed border-line px-3 py-2">
      <p id={labelId} className="mb-1 text-xs text-ink-2">
        データからの候補: <span className="text-ink-3">{suggestion.reason}</span>
      </p>
      <div role="group" aria-labelledby={labelId} className="flex flex-wrap gap-1.5">
        {suggestion.values.map((value) => {
          const chosen = many
            ? current.includes(value)
            : question.value != null &&
              typeof question.value !== 'object' &&
              String(question.value) === value
          return (
            <button
              key={value}
              type="button"
              disabled={saving}
              aria-disabled={chosen}
              onClick={() => !chosen && pick(value)}
              className={clsx(
                'rounded-full border px-2.5 py-0.5 font-mono text-xs',
                chosen
                  ? 'border-accent bg-accent-soft text-accent-text'
                  : 'border-line hover:bg-surface-2',
              )}
            >
              {labelOf(value)}
              {chosen ? ' (回答済み)' : ''}
            </button>
          )
        })}
        {many && suggestion.values.some((v) => !current.includes(v)) && (
          <button
            type="button"
            disabled={saving}
            onClick={() => onAnswer(Array.from(new Set([...current, ...suggestion.values])))}
            className="rounded-full px-2.5 py-0.5 text-xs text-accent-text underline"
          >
            全て入れる
          </button>
        )}
      </div>
    </div>
  )
}

/** 確認の重大度のラベルの色 */
const LEVEL_TONE: Record<Finding['level'], BadgeTone> = {
  error: 'fail',
  warning: 'warn',
  info: 'todo',
}

/** 確認の重大度の見た目 */
const LEVEL_STYLE: Record<Finding['level'], string> = {
  error: 'text-critical-text',
  warning: 'text-warning-text',
  info: 'text-ink-2',
}

/** 1 つの問い (題, 説明, 入力, 保存のエラー, この問いの確認) */
export function QuestionField({
  question,
  columns,
  findings,
  saving,
  error,
  onAnswer,
  onReadColumns,
  dataAttached,
  suggestion,
  overview,
  onAttach,
  onDetach,
  graph,
  pairs,
  arrays,
  candidates,
  nextId,
  problemId,
  result,
  levers,
  unchecked = false,
}: {
  question: Question
  columns: string[]
  findings: Finding[]
  saving: boolean
  error: string | null
  onAnswer: Answer
  onReadColumns?: (path?: string) => void
  dataAttached?: boolean
  suggestion?: Suggestion
  overview?: Insight['overview']
  onAttach?: (path: string) => void
  onDetach?: () => void
  /** 手元のデータをグラフとして読んだときの枚数と, 列の選び直し */
  graph?: GraphReading
  /** 手元のデータを画像, 音声, 点群の組として読んだときの読み方 */
  pairs?: FolderPairs
  /** 手元のデータを数値の配列として読んだときの, 配列の名前と 1 件の形 */
  arrays?: ArrayShape[]
  /** 列から選ぶ問いで, 入れたデータを ML-Quest が見て絞った候補 (undefined は絞らず全ての列) */
  candidates?: string[]
  /** 「次に答える問い」の印の id (次に答える問いのときだけ) */
  nextId?: string
  /** 問題の識別子 (文の欄の書きかけを問題ごとに残す. 無ければ残さない) */
  problemId?: string
  /** この問いの最後の保存の結果 (文の欄が, 自分の問いの保存の成功と失敗を知るため) */
  result?: SaveResult
  /** 文の欄の上に出して選べる, 3 の節の打ち手の文 (4 の節の「何を決めますか」だけ) */
  levers?: string[]
  /** 確認の一覧を作れなかったか (直すところがあるか分からないので, 緑の印を付けない) */
  unchecked?: boolean
}) {
  // ユーザー自身の操作 (データからの候補を選ぶ, データから列を読む) で答えを書き換えた回数.
  // 文の欄は, この操作で答えが変わったら書きかけを残さずに上書きする
  const [own, setOwn] = useState(0)
  // 相談の欄を開いているか (null は一度も開いていない. 閉じても, 前の質問と返事を残す)
  const [asking, setAsking] = useState<boolean | null>(null)
  const pickAnswer: Answer = (value) => {
    setOwn((n) => n + 1)
    onAnswer(value)
  }
  const readColumns = onReadColumns
    ? (...path: [string?]) => {
        setOwn((n) => n + 1)
        onReadColumns(...path)
      }
    : undefined
  // 保存した答えが変わったら書きかけの入力を作り直す. 列から選ぶ問いは, 使える列が
  // 変わったときも作り直す
  const usesColumns = question.kind === 'column' || question.kind === 'columns'
  // 候補で絞るときは, 使える列のうち候補にあるものだけを選べるようにする
  const choices =
    candidates === undefined ? columns : columns.filter((name) => candidates.includes(name))
  const key = JSON.stringify([
    question.id,
    question.value,
    usesColumns ? choices : question.kind === 'links' ? columns : null,
  ])
  // 文の欄は, 保存した答えが変わっても作り直さない (確定した後も focus を欄かボタンに残すため.
  // 書きかけは欄の中で作り直す)
  const textKey = JSON.stringify([problemId, question.id, usesColumns ? choices : null])
  const errorId = error ? `e-${question.id}` : undefined
  const state: InputState = { question, onAnswer, saving, errorId, nextId }
  const text: TextState = {
    storeKey: problemId ? draftKey(problemId, question.id) : undefined,
    own,
    result,
  }
  let input: ReactNode
  if (question.kind === 'text' || question.kind === 'number')
    // 欄の形 (1 行か複数行か) は ML-Quest の問いが持つ
    input = (
      <TextInput
        key={textKey}
        {...state}
        {...text}
        multiline={question.multiline}
        levers={question.kind === 'text' ? levers : undefined}
      />
    )
  // 数の並び (学ぶ分位点の水準) は 1 行の欄にカンマで区切って書く
  else if (question.kind === 'numbers')
    input = <TextInput key={textKey} {...state} {...text} multiline={false} />
  else if (question.kind === 'choice' || question.kind === 'boolean')
    input = <ChoiceInput {...state} />
  else if (question.kind === 'choices') input = <PickInput key={textKey} {...state} {...text} />
  else if (usesColumns && choices.length)
    input = <ColumnInput key={key} {...state} columns={choices} known={columns} />
  else if (usesColumns && candidates !== undefined && columns.length)
    input = <p className="text-xs text-ink-3">入れたデータには、この問いで選べる列がありません。</p>
  else if (question.kind === 'column')
    input = <TextInput key={textKey} {...state} {...text} multiline={false} />
  else if (question.kind === 'columns' || question.kind === 'list')
    input = (
      <ListInput
        key={textKey}
        {...state}
        {...text}
        onReadColumns={readColumns}
        dataAttached={dataAttached}
      />
    )
  else if (question.kind === 'source')
    input = (
      <SourceInput
        {...state}
        overview={overview}
        broken={findings.some((f) => f.level === 'error')}
        onAttach={onAttach}
        onDetach={onDetach}
        graph={graph}
        pairs={pairs}
        arrays={arrays}
      />
    )
  else if (question.kind === 'baseline')
    input = <BaselineInput key={key} {...state} columns={columns} />
  else if (question.kind === 'levers') input = <LeversInput key={key} {...state} />
  else if (question.kind === 'links') input = <LinksInput key={key} {...state} columns={columns} />
  else if (question.kind === 'uses') input = <PartUsesInput key={textKey} {...state} {...text} />
  else if (question.kind === 'decision') input = <DecisionInput key={key} {...state} />
  else input = <UnknownInput {...state} />
  return (
    <div id={`field-${question.id}`} className="border-b border-line py-4 last:border-b-0">
      <div className="mb-1 flex flex-wrap items-baseline gap-2">
        <label
          id={`t-${question.id}`}
          // 複数選ぶ欄の最初の入力は探す欄か 1 つ目の選択肢なので, 題を押しても動かさない (ほかの段から
          // 受け取るものの欄も, 最初の入力に自分のラベルがある)
          htmlFor={
            question.kind === 'choices' || question.kind === 'uses' ? undefined : `q-${question.id}`
          }
          className="font-medium"
        >
          {question.title}
        </label>
        <span className="text-xs text-ink-3">{question.required ? '必須' : '任意'}</span>
        {/* 直すところが残る答えは, 済んだと読める緑の印を付けない (下に確認の文が出る) */}
        {question.answered && !unchecked && !findings.some((f) => f.level === 'error') && (
          <DoneMark label="回答済み" />
        )}
        {saving && <Badge tone="running">保存しています…</Badge>}
        {problemId && (
          <button
            type="button"
            // どの問いの相談かは説明で読ませる (名前に問いの題を入れると, 題で探した欄と重なるため)
            aria-describedby={`t-${question.id}`}
            onClick={() => setAsking(!asking)}
            className="ml-auto inline-flex items-center gap-1 text-xs text-accent-text hover:underline"
          >
            <MessageCircle className="size-3.5" aria-hidden />
            {asking ? '相談を閉じる' : '相談する'}
          </button>
        )}
      </div>
      <p className="mb-2 text-xs text-ink-2">{question.help}</p>
      {problemId && asking !== null && (
        <AdviceBox key={problemId} problemId={problemId} question={question} open={asking} />
      )}
      {usesColumns && !columns.length && (
        <p className="mb-2 text-xs text-ink-3">
          {question.kind === 'columns' ? '1 行に 1 つ書けます。' : ''}5
          の「使えるデータの列はどれですか」に答えると、列から選べます。
        </p>
      )}
      {input}
      {suggestion && suggestion.values.length > 0 && (
        <Suggestions
          question={question}
          suggestion={suggestion}
          onAnswer={pickAnswer}
          saving={saving}
        />
      )}
      {/* 保存のエラー (API のエラー) は欄に結び, 欄の説明として読ませる (二度読まれないように live にしない) */}
      {error && (
        <div className="mt-2">
          <ErrorBox id={errorId} live={false} error={`保存できませんでした。${error}`} />
        </div>
      )}
      {findings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1 text-xs" aria-label={`${question.title} の確認`}>
          {findings.map((finding) => (
            <li
              key={finding.message}
              className={clsx('flex items-start gap-1.5', LEVEL_STYLE[finding.level])}
            >
              <Badge tone={LEVEL_TONE[finding.level]}>{LEVEL_NAMES[finding.level]}</Badge>
              <span className="pt-0.5">{finding.message}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
