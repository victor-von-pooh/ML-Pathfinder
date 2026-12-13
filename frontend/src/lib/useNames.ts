import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useApi } from '../api/client'

/**
 * 前処理の手順の名前を「」で囲む関数を返すフック
 *
 * 名前は画面に持たず, バックエンドの `/api/names` から 1 回だけ読む (ML-EDA の STEP_NAMES).
 * 名前を読み込むまでと, 表に無い手順のときは, 手順のキー (one_hot など) をそのまま囲む
 */
export function useQuotedStep(): (op: string) => string {
  const api = useApi()
  const names = useQuery({ queryKey: ['names'], queryFn: api.names, staleTime: Infinity })
  const steps = names.data?.steps
  return useCallback(
    (op: string) => `「${steps && Object.hasOwn(steps, op) ? steps[op] : op}」`,
    [steps],
  )
}
