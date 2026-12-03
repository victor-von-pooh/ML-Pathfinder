import type { Finding } from '../api/types'

/** 確認の重大度の名前 */
export const LEVEL_NAMES: Record<Finding['level'], string> = {
  error: '直す',
  warning: '見直す',
  info: 'お知らせ',
}
