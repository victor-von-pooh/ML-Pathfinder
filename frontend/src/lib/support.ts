import type { FormSupport, Problem, Question } from '../api/types'
import { localOf } from './parts'

/** 役割の答えのうち, 書いた式から学習のコードを組み立てることを表す値 (ML-Quest の COMPOSE) */
const COMPOSE_ROLE = 'compose'

/** 役割の答えのうち, 合うテンプレートが無いことを表す値 (ML-Quest の OWN) */
export const OWN_ROLE = 'own'

/** 段に分ければ, 出すものの全てか一部を学べる課題か */
export const splittable = (support: FormSupport) =>
  support.status === 'stages' || support.status === 'some_stages'

/** テンプレートに足りないものがあるか (要約に「テンプレートの状況」の行が出る課題と同じ) */
export const lacking = (support: FormSupport) =>
  support.status !== 'ready' && support.status !== 'untrained'

/**
 * 学習のコードを書き出さない理由の, 文の前半 (後ろに「、書き出しません。」などをつなぐ). 何が足りないかは
 * 課題の形の問いの下の案内と要約に ML-Quest の文で出るので, ここでは繰り返さない
 *
 * @param support - 合うテンプレートの無い問題か段の, 書き出せるかの答え (課題の形を書いていなければ無い)
 */
export function noCodeCause(support: FormSupport | null | undefined): string {
  if (!support || support.status === 'missing') return '合うテンプレートが無いので'
  if (support.status === 'ready') return '「合うテンプレートは無い」を選んだので'
  if (support.status === 'untrained') return '学ばない課題なので'
  return '答えの全てに合うテンプレートが無いので'
}

/** 「合うテンプレートは無い」から選び直すと進める道 */
export interface Restart {
  /** 選び直す役割の問い */
  question: Question
  /** 「式で組み立てる」を選べるときに, 選び直すと何を書き出せるかの文の前半と後半 (選べなければ null) */
  compose: { when: string; result: string } | null
  /** 始点にできるテンプレートの呼び方 (無ければ null) */
  template: '合うテンプレート' | '近いテンプレート' | null
}

/**
 * 「合うテンプレートは無い」を選んだ課題で, 役割を選び直すと進める道を返す. 段に分けた問題では, 始点にできるテンプレートの
 * ある最初の段 (どの段にも無ければ, 選び直せる最初の段) の道を返す
 *
 * @param problem - 全ての段で「合うテンプレートは無い」を選んだ問題
 * @returns 道 (「合うテンプレートは無い」しか選べなければ null)
 */
export function restartOf(problem: Problem): Restart | null {
  const roles = problem.questions.filter((q) => /^ml\.parts\.\d+\.role$/.test(q.id))
  const has = (question: Question, want: (value: string) => boolean) =>
    question.choices.some((choice) => want(choice.value))
  const isTemplate = (value: string) => value !== OWN_ROLE && value !== COMPOSE_ROLE
  const question =
    roles.find((role) => has(role, isTemplate)) ??
    roles.find((role) => has(role, (value) => value === COMPOSE_ROLE))
  if (!question) return null
  // 書き出せるかの答えは, 段に分けた問題では段ごとにある
  const support =
    problem.parts.length > 0
      ? problem.parts[localOf(question.id).part ?? 0]?.support
      : problem.support
  // 学ばない課題で書き出すのは, 学習でなく, 式を解くためのコード (言い方は ML-Quest の案内と同じ)
  const compose =
    support?.status === 'untrained'
      ? { when: '良さや条件を式で書けるなら', result: '解くためのコードを書き出せます' }
      : { when: '良し悪しを数の式で書けるなら', result: '学習のコードを書き出せます' }
  return {
    question,
    compose: has(question, (value) => value === COMPOSE_ROLE) ? compose : null,
    template: !has(question, isTemplate)
      ? null
      : support?.status === 'ready'
        ? '合うテンプレート'
        : '近いテンプレート',
  }
}

/**
 * 答えの全てを使うテンプレートがあるときに, テンプレートの問いの下に出す注意の文. 別のテンプレートか「合うテンプレートは無い」を選んだ
 * 後は, 注意が当てはまらないので出さない
 *
 * @param support - 書き出せるかの答え (課題の形を答え終えていなければ無い)
 * @param role - テンプレートの問いの答え (まだ無ければ null)
 */
export function readyNotes(support: FormSupport | null | undefined, role: unknown): string[] {
  if (support?.status !== 'ready') return []
  const fits = role === null || support.templates.some((template) => template.role === role)
  return fits ? support.notes : []
}

/**
 * 課題の形の答えで学習のコードを書き出せるかの案内を出すか. 答えの全てを使うテンプレートがある課題では出さない
 * (よくある予測の課題を解く人の, 読む量を増やさないため). 近いテンプレートを自分で選んだ後も出さない (使わない
 * 答えは, 選んだテンプレートの選択肢と確認の欄に出るため). どちらも, テンプレートに要るものが答えに無ければ出す
 *
 * @param support - 書き出せるかの答え (課題の形を答え終えていなければ無い)
 * @param chosen - 学習のコードを始めるテンプレートを, 自分で選んだか (自動で入ったときは選んでいない)
 */
export function supportShown(
  support: FormSupport | null | undefined,
  chosen: boolean,
): support is FormSupport {
  if (!support) return false
  if (support.needs.length > 0) return true
  return support.status !== 'ready' && !(support.status === 'partial' && chosen)
}
