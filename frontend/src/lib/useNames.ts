import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useApi } from '../api/client'
import type { Names } from '../api/types'

/**
 * バックエンドの `/api/names` の名前の表を 1 回だけ読むフック (読み込むまでと, 読めなかったときは
 * undefined)
 */
function useNames(): Names | undefined {
  const api = useApi()
  const names = useQuery({ queryKey: ['names'], queryFn: api.names, staleTime: Infinity })
  return names.data
}

/** 表からキーの名前を引く (表が無いときと表に無いキーは, キーのまま) */
function lookup(table: Record<string, string> | undefined, key: string): string {
  return table && Object.hasOwn(table, key) ? table[key]! : key
}

/**
 * 前処理の手順の名前を「」で囲む関数を返すフック
 *
 * 名前は画面に持たず, バックエンドの `/api/names` から 1 回だけ読む (ML-EDA の STEP_NAMES).
 * 名前を読み込むまでと, 表に無い手順のときは, 手順のキー (one_hot など) をそのまま囲む
 */
export function useQuotedStep(): (op: string) => string {
  const steps = useNames()?.steps
  return useCallback((op: string) => `「${lookup(steps, op)}」`, [steps])
}

/**
 * データの種類の名前を引く関数を返すフック
 *
 * 名前は画面に持たず, バックエンドの `/api/names` から 1 回だけ読む (ML-EDA の KIND_NAMES).
 * 名前を読み込むまでと, 表に無い種類のときは, 種類のキー (table など) のまま
 */
export function useKindName(): (kind: string) => string {
  const kinds = useNames()?.kinds
  return useCallback((kind: string) => lookup(kinds, kind), [kinds])
}
