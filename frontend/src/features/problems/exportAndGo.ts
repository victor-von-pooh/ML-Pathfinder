import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { ApiError, useApi } from '../../api/client'
import type { Problem } from '../../api/types'
import { defaultProjectPath } from '../../lib/projectFolder'
import { STAGE_NAMES, useStage, type StageKey } from '../../lib/stage'
import { useProjectsDir } from '../../lib/useProjectsDir'

/**
 * 書き出して次の段階へ移るボタンの文 (進捗の next.label は, 押すとダイアログが開くだけなので「書き出す」)
 */
export const EXPORT_AND_GO = '書き出して次の段階へ'

/** 書き出し直すボタンの文 (進捗の next.label と同じ) */
export const EXPORT_AGAIN = '書き出し直す'

/** 問題の画面の主なボタン */
export interface ExportAction {
  /** ボタンの文 */
  label: string
  /** 押したときの動き */
  run: () => void
  /** 押せないか (進捗と書き出し先の既定を読んでいる間と, 書き出している間) */
  busy: boolean
  /** 押したときに移る段階 (書き出さずに移るときと, 書き出してから移るとき) */
  stage: StageKey
  /** 書き出してから移るか (下の説明の出し分け) */
  writes: boolean
  /** 書き出すときの場所 (押す前に出すため) */
  path: string
  /** 「場所を選んで書き出す」を並べるか (書き出し直すときは主なボタンがダイアログを開くので出さない) */
  choose: boolean
  /** 書き出し直すときの理由と, 書き出し直すとどうなるか (進捗の summary). ほかのときは null */
  stale: string | null
}

/**
 * ML-Studio の下で, 答えがそろった問題を 1 回の操作で次の段階へ進めるボタンの動き
 *
 * 書き出していなければ既定の場所 (記録があればその場所) に書き出してから移り, 書き出し済みで
 * 新しければそのまま移る. 答えていない必須の問いを残したまま書き出した (partial) ときも, 書き出した
 * 学習のプロジェクトで次の段階へ進めるので, そのまま移る. 書き出した後に答えか入力データが変わった (stale) ときと, 直すところが残るときは,
 * 上書きと確認の扱いはユーザーが決めるので, ダイアログを開く. ML-Studio に載せていない, 次の段階が無い,
 * テンプレートを組めないときは null (今まで通り「学習のプロジェクトを書き出す」のダイアログだけ)
 */
export function useExportAndGo(problem: Problem | undefined, openDialog: () => void) {
  const api = useApi()
  const client = useQueryClient()
  const { onStageChange, nextStage, onProgressChange } = useStage()
  const next = onStageChange && nextStage ? nextStage : null
  const enabled = next !== null && problem !== undefined && problem.exportable
  const id = problem?.id ?? ''
  // 書き出し先の既定の親 (読んでいる間は押せない)
  const projectsDir = useProjectsDir()
  // 書き出しの有無と新しさは進捗の API が決める (決まりを 1 か所に置くため). 問題が変わると
  // 目印 (version) も変わるので読み直す
  const progress = useQuery({
    queryKey: ['progress', id, problem?.version],
    queryFn: () => api.progress(id),
    enabled,
    retry: false,
  })
  const write = useMutation({
    // 上書きはしない (既にあるファイルは 400 になり, ダイアログで上書きを選ぶ). 直すところは
    // 押す前にダイアログへ回すので, accept_errors は送らない
    mutationFn: (path: string) => api.writeProject(id, { path }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['problem', id] })
      // 同じ場所に書き出すと問題の目印は変わらないので, 進捗は目印によらず読み直す
      void client.invalidateQueries({ queryKey: ['progress', id] })
      onProgressChange()
      if (next) onStageChange?.(next)
    },
    onError: (error) => {
      // 直すところが新しく見つかったら, 読み直して一覧を出す (次に押すとダイアログが開く)
      if (error instanceof ApiError && error.status === 409) {
        void client.invalidateQueries({ queryKey: ['problem', id] })
      }
    },
  })
  if (!enabled || next === null || problem === undefined) return { action: null, write }
  // ダイアログで書き出すので, 押して出たエラー (409 など) は消す
  const open = () => {
    write.reset()
    openDialog()
  }
  const path = defaultProjectPath(problem, projectsDir ?? undefined)
  // 読めないときは書き出していないものとして書き出す (上書きしないので, 既にあればエラーで止まる)
  const state = progress.isError ? 'none' : progress.data?.state
  const busy = (progress.isPending && !progress.isError) || write.isPending || projectsDir === null
  let action: ExportAction
  if (state === 'done' || state === 'partial') {
    action = {
      label: `${STAGE_NAMES[next]}の段階へ`,
      run: () => onStageChange?.(next),
      busy,
      stage: next,
      path,
      writes: false,
      choose: true,
      stale: null,
    }
  } else if (state === 'stale') {
    action = {
      label: EXPORT_AGAIN,
      run: open,
      busy,
      stage: next,
      path,
      writes: false,
      choose: false,
      stale: progress.data?.summary ?? '',
    }
  } else {
    action = {
      label: write.isPending ? '書き出しています…' : EXPORT_AND_GO,
      run: () => {
        if (problem.open_errors.length > 0) open()
        else write.mutate(path)
      },
      busy,
      stage: next,
      path,
      writes: true,
      choose: true,
      stale: null,
    }
  }
  return { action, write }
}
