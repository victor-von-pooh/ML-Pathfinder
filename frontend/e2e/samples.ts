import { execFileSync } from 'node:child_process'

/**
 * 見本の名前は ML-Quest が決めるので, 名前を写さず, 問題の設定の答え
 * (作り方と受け持ち, タスク) で選ぶ. 見本の名前を変えても,
 * 取り込みのたびにテストが落ちないため
 */
const PICK = `
import json
import ml_quest

value = ml_quest.active_value


def pick(method, role, task=None):
    for name in ml_quest.EXAMPLES:
        problem = ml_quest.example_problem(name)
        if value(problem, f"{ml_quest.PART}.method") != method:
            continue
        if value(problem, f"{ml_quest.PART}.role") != role:
            continue
        if task and value(problem, f"{ml_quest.PART}.task") != task:
            continue
        return name
    raise LookupError(f"{method}, {role}, {task}")


print(json.dumps({
    "classification": pick("scratch", "predict", "classification"),
    "forecast": pick("scratch", "predict", "forecasting"),
    "ready": pick("pretrained", "predict"),
    "group": pick("pretrained", "group"),
    "rank": pick("pretrained", "rank"),
    "effect": pick("scratch", "effect"),
}, ensure_ascii=False))
`

const names = JSON.parse(
  execFileSync('uv', ['run', 'python', '-c', PICK], {
    cwd: `${process.cwd()}/../backend`,
    encoding: 'utf-8',
  }),
) as Record<'classification' | 'forecast' | 'ready' | 'group' | 'rank' | 'effect', string>

/** 一から学習する表の分類の見本 */
export const CLASSIFICATION_SAMPLE = names.classification
/** 一から学習する時系列の予測の見本 */
export const FORECAST_SAMPLE = names.forecast
/** 既製のモデルを使う列の予測の見本 */
export const READY_SAMPLE = names.ready
/** 既製の埋め込みでグループに分ける見本 */
export const GROUP_SAMPLE = names.group
/** 既製の埋め込みで似たものを探す見本 */
export const RANK_SAMPLE = names.rank
/** 効果の見積もりの見本 */
export const EFFECT_SAMPLE = names.effect
