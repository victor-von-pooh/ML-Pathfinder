import type { Shape } from '../api/types'

/** 「読み方を決める」で読み方を変えられるファイル (ML-EDA の csv の読み込みの拡張子) */
export const CSV_PATTERN = /\.(csv|tsv|txt|dat|data)$/i

/** 作る列の比べ方 (ML-EDA の condition の compare のうち, 値と比べるもの) と画面の名前 */
export const COMPARES = [
  { value: '>=', label: '以上' },
  { value: '>', label: 'より大きい' },
  { value: '<=', label: '以下' },
  { value: '<', label: 'より小さい' },
  { value: '==', label: 'と同じ' },
  { value: '!=', label: 'と違う' },
] as const

/** 作る列の 1 つ (元の列は位置で持ち, 送るときに付けた名前にする) */
export interface DeriveDraft {
  name: string
  /** 元の列の位置 (選んでいなければ null) */
  position: number | null
  compare: string
  value: string
}

/** 「読み方を決める」で選んでいる読み方 */
export interface ShapeDraft {
  /** 列の名前の行 (rows の位置. 無ければ null) */
  headerRow: number | null
  /** データの始まる行 (rows の位置) */
  dataStart: number
  /** 列ごとの, 使うか */
  used: boolean[]
  /** 列ごとの名前 */
  names: string[]
  derive: DeriveDraft[]
}

/** 表に整える読み方の設定の名前 (ML-EDA の csv) */
const SHAPE_KEYS = ['header_row', 'data_start', 'columns', 'names', 'headers', 'derive']

/** 「読み方を決める」で決めた読み方か (表に整える設定のどれかがある) */
export function isShaped(options: Record<string, unknown> | null | undefined): boolean {
  return !!options && SHAPE_KEYS.some((key) => options[key] !== undefined)
}

/** 整数の並びか */
function numbers(value: unknown): number[] | null {
  return Array.isArray(value) && value.every((v) => Number.isInteger(v))
    ? (value as number[])
    : null
}

/** 文字の並びか */
function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === 'string')
    ? (value as string[])
    : null
}

/** 0 以上の整数か (数字の文字も読む) */
function index(value: unknown): number | null {
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value
  return typeof number === 'number' && Number.isInteger(number) && number >= 0 ? number : null
}

/** 列の数 (案の列と, 見えている行の最も長い行の大きい方) */
export function widthOf(shape: Shape): number {
  return Math.max(shape.columns.length, ...shape.rows.map((row) => row.length))
}

/** 列の名前の行のその列の文字 (前後の空白を除く) */
export function headerText(shape: Shape, headerRow: number | null, position: number): string {
  if (headerRow === null) return ''
  return (shape.rows[headerRow]?.[position] ?? '').trim()
}

/** 名前の行が空の列の名前 (左から数えた列の番号) */
export function fallbackName(position: number): string {
  return `列${position + 1}`
}

/** 列の名前の行から作る列ごとの名前 (空なら列の番号. 重なる名前には番号を付ける) */
export function namesFrom(shape: Shape, headerRow: number | null): string[] {
  const seen = new Map<string, number>()
  return Array.from({ length: widthOf(shape) }, (_, position) => {
    const base = headerText(shape, headerRow, position) || fallbackName(position)
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    return count === 0 ? base : `${base}.${count}`
  })
}

/** 補足の行 (列の名前の行とデータの始まる行の間) のその列の文字 */
export function noteText(
  shape: Shape,
  headerRow: number | null,
  dataStart: number,
  position: number,
): string {
  return shape.rows
    .slice(headerRow === null ? 0 : headerRow + 1, dataStart)
    .map((row) => (row[position] ?? '').trim())
    .filter((cell) => cell !== '')
    .join('、')
}

/** データの行のその列の見本の値 (空でない値を先頭から) */
export function sampleValues(
  shape: Shape,
  dataStart: number,
  position: number,
  count = 3,
): string[] {
  return shape.rows
    .slice(dataStart)
    .map((row) => (row[position] ?? '').trim())
    .filter((cell) => cell !== '')
    .slice(0, count)
}

/**
 * 最初の読み方を作る. 入れたデータの今の読み方 (current) があればそれを, 無ければ案を使う.
 * 名前を付けていない列は, 列の名前の行の文字にする
 */
export function initialDraft(shape: Shape, current: Record<string, unknown> | null): ShapeDraft {
  const width = widthOf(shape)
  const hasCurrent = current !== null && isShaped(current)
  const source = hasCurrent ? current : shape.options
  const headerRow = index(source.header_row)
  const dataStart = index(source.data_start) ?? (headerRow === null ? 0 : headerRow + 1)
  // 名前は位置を絞る前の順で対応させる (見える幅より右の位置があっても名前がずれないように)
  const saved = numbers(source.columns) ?? Array.from({ length: width }, (_, p) => p)
  const positions = saved.filter((p) => p < width)
  const given = strings(source.names)
  const names = namesFrom(shape, headerRow)
  saved.forEach((position, i) => {
    const name = given?.[i]
    if (name && position < width) names[position] = name
  })
  const used = Array.from({ length: width }, (_, p) => positions.includes(p))
  // 作る列の元の列は, 付けた名前から位置に戻す
  const rules = hasCurrent ? current?.derive : undefined
  const list = Array.isArray(rules) ? rules : rules && typeof rules === 'object' ? [rules] : []
  const derive = list.flatMap((rule): DeriveDraft[] => {
    if (!rule || typeof rule !== 'object') return []
    const entry = rule as Record<string, unknown>
    const column = typeof entry.column === 'string' ? entry.column : ''
    const found = names.findIndex((name, p) => used[p] && name === column)
    return [
      {
        name: typeof entry.name === 'string' ? entry.name : '',
        position: found >= 0 ? found : null,
        compare: typeof entry.compare === 'string' ? entry.compare : '>=',
        value:
          typeof entry.value === 'string' || typeof entry.value === 'number'
            ? String(entry.value)
            : '',
      },
    ]
  })
  return { headerRow, dataStart, used, names, derive }
}

/**
 * 列の名前の行を選び直した読み方 (変えていない名前は新しい行の文字にし, 変えた名前は残す.
 * データの始まる行は, 列の名前の行の次より前なら次の行にする)
 */
export function withHeaderRow(
  shape: Shape,
  draft: ShapeDraft,
  headerRow: number | null,
): ShapeDraft {
  const dataStart =
    headerRow !== null && draft.dataStart <= headerRow ? headerRow + 1 : draft.dataStart
  const before = namesFrom(shape, draft.headerRow)
  const after = namesFrom(shape, headerRow)
  const names = after.map((name, p) =>
    draft.names[p] === before[p] ? name : (draft.names[p] ?? name),
  )
  return { ...draft, headerRow, dataStart, names }
}

/**
 * 読み方の問題 (画面の文. 無ければ空). 作る列の欄の名前は paramName で引く (ML-EDA の
 * PARAM_NAMES. 画面は /api/names の params から引く関数を渡す)
 */
export function draftProblems(draft: ShapeDraft, paramName: (key: string) => string): string[] {
  const problems: string[] = []
  const used = draft.used.flatMap((on, p) => (on ? [p] : []))
  if (used.length === 0) problems.push('使う列を 1 つ以上選んでください。')
  const names = used.map((p) => draft.names[p]?.trim() ?? '')
  if (names.some((name) => name === '')) problems.push('使う列には、全て名前を付けてください。')
  const twice = [...new Set(names.filter((name, i) => name !== '' && names.indexOf(name) !== i))]
  if (twice.length > 0) problems.push(`同じ名前の列があります: ${twice.join('、')}。`)
  const made = new Set<string>()
  draft.derive.forEach((rule, i) => {
    const label = `${i + 1} 番目の作る列`
    const name = rule.name.trim()
    if (name === '') problems.push(`${label}に名前を付けてください。`)
    else if (names.includes(name) || made.has(name))
      problems.push(`${paramName('name')}「${name}」は、他の列と同じです。`)
    made.add(name)
    if (rule.position === null || !draft.used[rule.position])
      problems.push(`${label}の元の列を、使う列から選んでください。`)
    if (rule.value.trim() === '') problems.push(`${label}の${paramName('value')}を書いてください。`)
  })
  return problems
}

/** ML-EDA の csv の読み込みに渡す読み方の設定を作る */
export function draftOptions(shape: Shape, draft: ShapeDraft): Record<string, unknown> {
  const columns = draft.used.flatMap((on, p) => (on ? [p] : []))
  const options: Record<string, unknown> = {
    data_start: draft.dataStart,
    columns,
    names: columns.map((p) => draft.names[p]?.trim() ?? ''),
  }
  if (draft.headerRow !== null) {
    options.header_row = draft.headerRow
    // 列の名前の行の文字 (後で項目が増えて列がずれた CSV を止めるため)
    options.headers = columns.map((p) => headerText(shape, draft.headerRow, p))
  }
  if (draft.derive.length > 0) {
    options.derive = draft.derive.map((rule) => ({
      name: rule.name.trim(),
      column: rule.position === null ? '' : (draft.names[rule.position]?.trim() ?? ''),
      compare: rule.compare,
      value: rule.value.trim(),
    }))
  }
  return options
}
