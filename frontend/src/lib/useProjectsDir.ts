import { useQuery } from '@tanstack/react-query'

import { useApi } from '../api/client'
import { shortPath } from './format'
import { DEFAULT_PROJECTS_DIR } from './projectFolder'

/**
 * 学習のプロジェクトの書き出し先の既定の親 (ホームの下は ~ にした形) を返す
 *
 * `/api/info` の `projects_dir` (環境変数 ML_PATHFINDER_PROJECTS か ~/ml-projects) から作る. 読んでいる
 * 間は null (環境変数で変えた場所の代わりにホームの下へ書き出さないよう, 書き出しを待たせるため).
 * 読めなかったときと, 古いバックエンドで欄が無いときは ~/ml-projects
 */
export function useProjectsDir(): string | null {
  const api = useApi()
  const info = useQuery({ queryKey: ['info'], queryFn: api.info })
  if (info.isPending) return null
  const dir = info.data?.projects_dir
  if (!dir) return DEFAULT_PROJECTS_DIR
  return shortPath(dir, info.data?.home)
}
