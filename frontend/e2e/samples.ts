import { execFileSync } from 'node:child_process'

import { expect, type Page } from '@playwright/test'

/**
 * テストで使う答えの埋まった問題の設定 (ML-Quest の EXAMPLES). 名前は ML-Quest が決めるので,
 * 名前を写さず, 問題の設定の答え (作り方と役割, タスク) で選ぶ. 名前を変えても,
 * 取り込みのたびにテストが落ちないため
 */
const PICK = `
import json
import ml_quest
from ml_quest import find_example

# 表の分類と画像の分類は, 作り方, 役割, タスクが同じなので, 結果を使う相手の答えで分ける
consumer = f"{ml_quest.PART}.consumer"
print(json.dumps({
    "classification": find_example(
        "scratch", "predict", "classification", {consumer: "rule"}
    ),
    "image": find_example(
        "scratch", "predict", "classification", {consumer: "human"}
    ),
    "forecast": find_example("scratch", "predict", "forecasting"),
    "ready": find_example("pretrained", "predict"),
    "group": find_example("pretrained", "group"),
    "rank": find_example("pretrained", "rank"),
    "effect": find_example("scratch", "effect"),
}, ensure_ascii=False))
`

const names = JSON.parse(
  execFileSync('uv', ['run', 'python', '-c', PICK], {
    cwd: `${process.cwd()}/../backend`,
    encoding: 'utf-8',
  }),
) as Record<'classification' | 'image' | 'forecast' | 'ready' | 'group' | 'rank' | 'effect', string>

/** 一から学習する表の分類の問題の設定の名前 */
export const CLASSIFICATION_SAMPLE = names.classification
/** 一から学習する画像の分類 (表の分類と作り方, 役割, タスクが同じで, 結果を使う相手の答えで分ける) */
export const IMAGE_SAMPLE = names.image
/** 一から学習する時系列の予測 */
export const FORECAST_SAMPLE = names.forecast
/** 既製のモデルを使う列の予測 */
export const READY_SAMPLE = names.ready
/** 既製の埋め込みでグループに分ける */
export const GROUP_SAMPLE = names.group
/** 既製の埋め込みで似たものを探す */
export const RANK_SAMPLE = names.rank
/** 効果の見積もり */
export const EFFECT_SAMPLE = names.effect

/**
 * テスト用の問題の設定を API で作り, その問題の画面を開く (画面には一覧を出さないので, テストが作る)
 *
 * 名前の指定が無いので, 一覧に同じ名前があれば「名前 (2)」のように番号が付く
 */
export async function openSample(page: Page, name: string): Promise<void> {
  const response = await page.request.post('/api/problems', { data: { example: name } })
  expect(response.status()).toBe(201)
  const view = (await response.json()) as { id: string }
  await page.goto(`/problems/${view.id}`)
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible()
  await openHandoff(page)
}

/**
 * たたんだ欄 (② 調整する, ③ 詳しく見る) を開く. 開いていれば何もしない. 本物の Chrome では
 * ボタンの名前が「調整する 、 既定のまま」のように読まれるので, 前だけで合わせる
 */
export async function openFold(page: Page, title: '調整する' | '詳しく見る'): Promise<void> {
  const toggle = page.getByRole('button', { name: new RegExp(`^${title}`) })
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click()
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
}

/**
 * 詳しく見る欄を開き, 後続の段階に渡す値の「詳しく」を開く (渡せないうちは「詳しく」が無いので
 * 何もしない). 開いたかは欄が持っているので, 答えで欄の形が替わっても開いたまま
 */
export async function openHandoff(page: Page): Promise<void> {
  await openFold(page, '詳しく見る')
  const details = page.getByRole('region', { name: '後続の段階に渡す値' }).locator('details')
  if ((await details.count()) === 0) return
  if (!(await details.evaluate((element) => (element as HTMLDetailsElement).open)))
    await details.locator('summary').click()
  await expect(details).toHaveAttribute('open', '')
}
