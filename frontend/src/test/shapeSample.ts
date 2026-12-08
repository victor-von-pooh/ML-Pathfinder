import type { Shape } from '../api/types'

/** 気象庁の CSV の形の案 (説明の行, 空行, 項目の行, 補足の行, データ) */
export const JMA_SHAPE: Shape = {
  encoding: 'shift_jis',
  sep: ',',
  rows: [
    ['ダウンロードした時刻：2026/12/08 21:28:31'],
    [],
    ['年月日', '降水量の合計(mm)', '降水量の合計(mm)', '降水量の合計(mm)'],
    ['', '', '現象なし情報', '品質情報'],
    ['2016/1/1', '0', '1', '8'],
    ['2016/1/2', '3.5', '0', '8'],
  ],
  options: {
    header_row: 2,
    data_start: 4,
    columns: [0, 1],
    names: ['年月日', '降水量の合計(mm)'],
    headers: ['年月日', '降水量の合計(mm)'],
  },
  needed: true,
  columns: [0, 1, 2, 3].map((position) => ({
    position,
    header: '',
    note: '',
    values: [],
    used: position < 2,
  })),
}
