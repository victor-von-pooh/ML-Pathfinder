import type { Finding, Problem, ProblemPart, Question } from '../api/types'

/** 段の中に置く項目 (ML-Quest の PART_SECTIONS) */
const PART_SECTIONS = ['data', 'information', 'project']

/** 段の場所の問いの識別子の形 (`ml.parts.<番号>.<残り>`) */
const PART_ID = /^ml\.parts\.(\d+)\.(.+)$/

/**
 * 段に分けた問題での問いの識別子を, 段の番号と段が 1 つの問題での識別子に分ける
 * (ML-Quest の local_key と同じ決まり)
 *
 * @param id - 問いの識別子
 * @returns 段の番号 (段の項目でなければ null) と段が 1 つの問題での識別子
 */
export function localOf(id: string): { part: number | null; local: string } {
  const match = PART_ID.exec(id)
  if (!match) return { part: null, local: id }
  const rest = match[2] ?? ''
  const head = rest.split('.')[0] ?? ''
  return {
    part: Number(match[1]),
    local: PART_SECTIONS.includes(head) ? rest : `ml.parts.0.${rest}`,
  }
}

/**
 * 段が 1 つの問題での識別子を, 段に分けた問題での段の場所にする (ML-Quest の part_key と同じ決まり)
 *
 * @param index - 段の番号
 * @param id - 段が 1 つの問題での識別子
 */
export function partKey(index: number, id: string): string {
  if (id === 'ml.parts.0' || id.startsWith('ml.parts.0.'))
    return `ml.parts.${index}${id.slice('ml.parts.0'.length)}`
  if (PART_SECTIONS.includes(id.split('.')[0] ?? '')) return `ml.parts.${index}.${id}`
  return id
}

/** 段に分けた問題か (段の並びが 2 つ以上) */
export const isChained = (problem: Problem) => problem.parts.length > 1

/** 段の名前 (名前が無ければ番号から) */
export const partLabel = (part: ProblemPart) => part.name ?? `${part.index + 1} 段目`

/**
 * 段の並びに出す段の題 (「<段の順> 段目「<段の名前>」」. 名前が既定の「<段の順> 段目」なら名前を
 * 付けない. 「1. 1 段目」だと番号が 2 つ並び, 小数のようにも読めるため. ML-Studio の段の欄と同じ形)
 */
export function partTitle(part: ProblemPart): string {
  const order = `${part.index + 1} 段目`
  const label = partLabel(part)
  return label === order ? order : `${order}「${label}」`
}

/** 識別子を段が 1 つの問題での場所にした確認 */
const localFinding = (finding: Finding): Finding => ({ ...finding, id: localOf(finding.id).local })

/**
 * 段に分けた問題から, 1 つの段だけを見る問題の形を作る (受け渡しの欄と書き出すダイアログに渡すため)
 *
 * 課題に 1 つの問いとその段の問いを残し, 段の問いの識別子を段が 1 つの問題での場所にする.
 * 受け渡し, 書き出しの様子, 記録はその段のもの
 *
 * @param problem - 段に分けた問題
 * @param part - 段
 */
export function partProblem(problem: Problem, part: ProblemPart): Problem {
  const questions: Question[] = problem.questions
    .filter((q) => {
      const owner = q.part ?? localOf(q.id).part
      return owner === null || owner === undefined || owner === part.index
    })
    .map((q) => ({ ...q, id: localOf(q.id).local }))
  return {
    ...problem,
    // 書き出し先の既定のフォルダ名に段の名前を入れる (段ごとに別の場所にするため)
    name: `${problem.name} ${partLabel(part)}`,
    questions,
    findings: problem.findings
      .filter((f) => {
        const owner = localOf(f.id).part
        return owner === null || owner === part.index
      })
      .map(localFinding),
    next_steps: part.next_steps,
    default_name: part.default_name,
    handoff: part.handoff,
    handoff_error: part.handoff_error,
    exportable: part.exportable,
    export_error: part.export_error,
    skeleton_type: part.skeleton_type,
    data_table: part.data_table,
    column_examples: part.column_examples,
    base: part.base,
    open_errors: part.open_errors.map(localFinding),
    project: part.project,
    requires: part.requires,
    // 合うテンプレートの無い段は, 書き終えても後続の段階に渡す物が無い
    ready: part.handoff !== null && part.own !== true,
    own: part.own,
    support: part.support,
    summary: part.summary ?? problem.summary,
    parts: [],
  }
}
