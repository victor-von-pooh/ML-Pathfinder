import { execFileSync } from 'node:child_process'

/**
 * ML-Quest の問いの題と選択肢の名前を, 問いの識別子から引く
 * (問いの文は ML-Quest が決めるので, 文を写さず, 取り込みのたびにテストが落ちないため).
 * 無い識別子は例外で止まる
 */
const DUMP = `
import json

import ml_quest

# 選択肢は, 条件ごとに同じ値で名前が違うものがあるので, 同じ値の中での並びの順 (nth) で持つ
found = {}
for item in ml_quest.QUESTIONS:
    found[item["id"]] = item["title"]
    counts = {}
    for choice in item.get("choices") or []:
        value = str(choice["value"])
        nth = counts.get(value, 0)
        counts[value] = nth + 1
        found[f'{item["id"]}:{value}#{nth}'] = choice["label"]
print(json.dumps(found, ensure_ascii=False))
`

const found = JSON.parse(
  execFileSync('uv', ['run', 'python', '-c', DUMP], {
    cwd: `${process.cwd()}/../backend`,
    encoding: 'utf-8',
  }),
) as Record<string, string>

/** 問いの識別子から題を返す */
export function questionTitle(id: string): string {
  const title = found[id]
  if (title === undefined) throw new Error(`ML-Quest に問いがありません: ${id}`)
  return title
}

/**
 * 選択肢の問いの選択肢の名前を, 問いの識別子と値から返す
 * (同じ値で条件ごとに名前が違うときは, 並びの nth 番目)
 */
export function choiceLabel(id: string, value: string, nth = 0): string {
  const label = found[`${id}:${value}#${nth}`]
  if (label === undefined) {
    throw new Error(`ML-Quest に選択肢がありません: ${id} の ${value} の ${nth} 番目`)
  }
  return label
}

/** 正規表現に入れる文字を無効にする */
function escapeRegExp(text: string): RegExp['source'] {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 題や選択肢の名前で始まる名前に当たる正規表現 */
export function startsWith(text: string): RegExp {
  return new RegExp(`^${escapeRegExp(text)}`)
}

/** 題や選択肢の名前を含む名前に当たる正規表現 */
export function contains(text: string): RegExp {
  return new RegExp(escapeRegExp(text))
}
