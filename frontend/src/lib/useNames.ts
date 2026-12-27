import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useApi } from '../api/client'
import type { Names, FormulaFunction } from '../api/types'

/**
 * バックエンドの `/api/names` の名前の表を 1 回だけ読むフック (読み込むまでと, 読めなかったときは
 * undefined)
 */
function useNames(): Names | undefined {
  const api = useApi()
  const names = useQuery({ queryKey: ['names'], queryFn: api.names, staleTime: Infinity })
  return names.data
}

/** 式に使える関数の一覧を返すフック (読み込むまでは空) */
export function useFormulaFunctions(): FormulaFunction[] {
  return useNames()?.formula_functions ?? []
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

/** キーから名前への表 (/api/names のうち, 入れ子でないもの) */
type FlatTable =
  | 'steps'
  | 'kinds'
  | 'options'
  | 'params'
  | 'decision_fields'
  | 'effect_units'
  | 'decision_types'
  | 'metrics'

/**
 * 名前の表の 1 つからキーの名前を引く関数を返すフック
 *
 * 名前は画面に持たず, バックエンドの `/api/names` から 1 回だけ読む (options と params は ML-EDA の
 * OPTION_NAMES と PARAM_NAMES, decision_fields, effect_units, decision_types, metrics は ML-Quest の
 * DECISION_FIELD_NAMES, EFFECT_UNIT_NAMES, DECISION_TYPE_NAMES, METRIC_NAMES). 名前を読み込むまでと,
 * 表に無いキーのときは, キーのまま
 */
export function useNameOf(table: FlatTable): (key: string) => string {
  const names = useNames()?.[table]
  return useCallback((key: string) => lookup(names, key), [names])
}

/**
 * 意思決定の欄の名前を引く関数を返すフック
 *
 * 型を渡せば, 型ごとに名前の変わる欄 (ML-Quest の DECISION_TYPE_FIELD_NAMES) を先に引き, 無ければ
 * DECISION_FIELD_NAMES から引く. 名前を読み込むまでと, 表に無い欄のときは, 欄の key のまま
 */
export function useDecisionFieldName(): (key: string, type?: string) => string {
  const names = useNames()
  const fields = names?.decision_fields
  const typeFields = names?.decision_type_fields
  return useCallback(
    (key: string, type?: string) => {
      const own =
        type !== undefined && typeFields && Object.hasOwn(typeFields, type)
          ? typeFields[type]
          : undefined
      return own && Object.hasOwn(own, key) ? own[key]! : lookup(fields, key)
    },
    [fields, typeFields],
  )
}
