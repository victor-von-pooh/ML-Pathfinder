import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { expect, test, type Locator, type Page } from '@playwright/test'

import {
  CLASSIFICATION_SAMPLE,
  EFFECT_SAMPLE,
  FORECAST_SAMPLE,
  IMAGE_SAMPLE,
  openFold,
  openHandoff,
  openSample,
} from './samples.js'
import { choiceLabel, contains, questionTitle, startsWith } from './quest.js'
import type { FormSupport } from '../src/api/types.js'

/**
 * 文の欄に書いて「確定」を押す. 確定した答えの欄 (読むだけの形) は, 先に「修正」で開く
 * (ボタンは問いの枠の中から探す)
 */
async function confirmText(box: Locator, text: string) {
  await unfold(box.page())
  const field = box.locator('xpath=ancestor::div[starts-with(@id, "field-")][1]')
  if (!(await box.isEditable()))
    await field.getByRole('button', { name: '修正', exact: true }).click()
  await box.fill(text)
  await field.getByRole('button', { name: '確定', exact: true }).click()
}

/**
 * 今の節で畳んだ問いを全て出す (畳んでいなければ何もしない). 画面は次に答える問いより後のまだ答えて
 * いない問いと, 答えた問いを畳むので, 問いの並びと違う順で答えるテストや, 答えた問いを直すテストは
 * 先に出す. 流れで問わない任意の問いは ② 調整する欄にあるので, ② も開く
 */
async function unfold(page: Page) {
  await openFold(page, '調整する')
  const more = page.getByRole('button', { name: 'この節の問いを全て出す' })
  if (await more.isVisible()) await more.click()
  // 型を選んだ段 (答えが型と全て同じ段も) は, 型が入れた問いを閉じるので「答えを直す」で開く
  for (const open of await page.getByRole('button', { name: '答えを直す', exact: true }).all())
    if (await open.isVisible()) await open.click()
  // 答えた問いのうち, 要約 1 行に畳んだものも開く (開いた問いは, 画面を開いている間は開いたまま)
  const rows = page
    .locator('button[aria-expanded="false"][aria-controls^="answer-"]')
    .filter({ visible: true })
  // 上の欄 (次にすることのバーなど) に重なっても押せるように, クリックを直接送る. 数えた後に行が
  // 消えることがあるので, 毎回あるかを確かめてから押す
  for (let i = 0; i < 100; i++) {
    const row = rows.first()
    if ((await row.count()) === 0) break
    await row.dispatchEvent('click', undefined, { timeout: 2000 }).catch(() => undefined)
  }
}

/** 節の一覧で節を開く (節の名前は ML-Quest が決めるので, 番号で探す) */
async function openSection(page: Page, number: number) {
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: new RegExp(`^${number}\\b`) })
    .click()
}

/** 選択肢の問いの 1 つを選び, 保存を待つ (問いの題で探す) */
async function choose(page: Page, title: string, label: string | RegExp) {
  await unfold(page)
  await page.getByRole('radiogroup', { name: title, exact: true }).getByLabel(label).check()
  await expect(page.getByText(`「${title}」を保存しました`)).toBeVisible()
}

/**
 * 選択肢の問いの 1 つを, 選択肢の値 (value の属性) で選び, 保存を待つ
 * (同じ値で名前が条件ごとに違う選択肢は, 画面に出ている 1 つを値で選ぶ)
 */
async function chooseValue(page: Page, title: string, value: string) {
  await unfold(page)
  await page
    .getByRole('radiogroup', { name: title, exact: true })
    .locator(`input[value="${value}"]`)
    .check()
  await expect(page.getByText(`「${title}」を保存しました`)).toBeVisible()
}

/** 文の問いに書き, 確定して保存を待つ */
async function write(page: Page, title: string, text: string) {
  await unfold(page)
  const box = page.getByRole('textbox', { name: title, exact: true })
  await confirmText(box, text)
  await expect(page.getByText(`「${title}」を保存しました`)).toBeVisible()
}

// テスト用の問題の設定で出る通知 (直すところではない. 時系列の予測で, 予測の時点の値として使う列,
// 介入の記録の割り当て方の偏り)
const FORECAST_NOTICE = '目的の値は予測の時点で 2 期前の分までしか分からないのに'
const EFFECT_NOTICE = '介入の記録から効果を見積もるときは'

/** 確認が通知 1 つだけで, 食い違いも足りない答えも無いことを確かめる */
async function expectOnlyNotice(page: Page, text: string) {
  // ① の確認はエラーだけで, 通知は ③ 詳しく見る欄の「注意と参考」に並ぶ
  const checks = page.getByRole('region', { name: '確認' })
  await expect(checks.getByRole('heading', { name: '確認 (0)' })).toBeVisible()
  await openFold(page, '詳しく見る')
  const notes = page.getByRole('region', { name: '注意と参考' })
  await expect(notes.getByRole('heading', { name: '注意と参考 (1)' })).toBeVisible()
  const item = page.getByRole('list', { name: '注意と参考', exact: true }).getByRole('listitem')
  await expect(item).toContainText('通知')
  await expect(item).toContainText(text)
}

/**
 * 学習のプロジェクトを書き出し, ダイアログの通知に文があるかを確かめて閉じ, 書き出した場所を返す
 * (直すところが無いとき)
 */
async function exportProject(page: Page, name: string, texts: string[] = []): Promise<string> {
  const dir = `${process.cwd()}/e2e/.work/${name}`
  await page.getByRole('button', { name: '学習のプロジェクトを書き出す' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('書き出すフォルダ (無ければ作る)').fill(dir)
  await dialog.getByRole('button', { name: '書き出す' }).click()
  await expect(dialog.getByRole('status')).toContainText('train.py')
  for (const text of texts) await expect(dialog.getByRole('status')).toContainText(text)
  // 単独の起動では次の段階へのボタンを出さない
  await expect(dialog.getByRole('button', { name: /の段階へ$/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  return dir
}

/** 5 の節の頭で, 表の列を予測すると答える (目的の列やタスクの問いが出る) */
async function answerColumnPart(page: Page) {
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'predict')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.target.kind'),
    startsWith(choiceLabel('ml.parts.0.target.kind', 'column')),
  )
}

// 作業用の保存場所で, テスト用の問題の設定を開き, 答えを変えて確認が変わり, 骨組みを書き出す
test('答えの埋まった問題を開いて答えを変え, 学習のプロジェクトを書き出す', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()
  await expectOnlyNotice(page, FORECAST_NOTICE)

  // タスクを分類に変えると, 量を決める行動と食い違う
  await openSection(page, 5)
  await unfold(page)
  await page.getByRole('radio', { name: /分類/ }).check()
  await expect(page.getByRole('list', { name: '確認', exact: true })).toContainText(
    '「量を決める」判断には',
  )
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeDisabled()

  // 時系列の予測に戻すと書き出せる
  await page
    .getByRole('radio', { name: contains(choiceLabel('ml.parts.0.task', 'forecasting')) })
    .check()
  await expectOnlyNotice(page, FORECAST_NOTICE)
  await page.getByRole('button', { name: '学習のプロジェクトを書き出す' }).click()
  const dialog = page.getByRole('dialog')
  await dialog
    .getByLabel('書き出すフォルダ (無ければ作る)')
    .fill(`${process.cwd()}/e2e/.work/project`)
  await dialog.getByRole('button', { name: '書き出す' }).click()
  await expect(dialog.getByRole('status')).toContainText('train.py')

  // 書き出した場所は問題に記録され, 受け渡しの値に出る (データセットとモデルの定義の保存場所も.
  // 画面はホームの下を ~ にした短い形で, 全体のパスは title に出す)
  await expect(dialog.getByRole('status')).toContainText('この場所を問題に記録しました')
  await expect(dialog.getByRole('status')).toContainText('検証用とテスト用で今のやり方と比べた評価')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('学習のプロジェクト (書き出した場所)')).toBeVisible()
  await expect(
    page.getByTitle(`${process.cwd()}/e2e/.work/project/outputs/dataset`, { exact: true }),
  ).toBeVisible()
  await expect(
    page.getByTitle(`${process.cwd()}/e2e/.work/project/models/model.yaml`, { exact: true }),
  ).toBeVisible()
})

test('迷った問いを相談すると, LLM が入っていない PC ではそのことが出て, 答えは変わらない', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  const field = page.locator('[id="field-issue.kind"]')
  await field.getByRole('button', { name: '相談する' }).click()
  const box = field.getByRole('textbox', { name: '相談したいこと' })
  await expect(box).toBeFocused()
  await box.press('Enter')

  // 入れ方か, この PC では動かないことの文 (Apple silicon の Mac かで変わる). 質問は欄に戻る
  const log = field.getByRole('log', { name: '質問と返事' })
  await expect(log).toContainText('この問題では、何を入れるとよいですか？')
  await expect(log).toContainText('相談に答える LLM')
  await expect(box).toHaveValue('この問題では、何を入れるとよいですか？')
  await expect(
    field.getByRole('radio', { name: contains(choiceLabel('issue.kind', 'decide')) }),
  ).toBeChecked()

  await field.getByRole('button', { name: '相談を閉じる' }).click()
  await expect(box).toHaveCount(0)
})

test('答えていない問いが残ると, 一覧を確かめてから書き出し, README に一覧が残る', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()

  // 課題の持ち主を消すと受け渡せないが, 骨組みは組めるので押せる. 答えを消しただけなので,
  // 直すところでなく, まだ答えていない問いとして数える
  await write(page, questionTitle('issue.owner'), '')
  // 要点, 確認の欄, 書き出すボタンの下の文は, 同じく書き出しに要る問いだけを数える (答えなくても
  // 先へ進める任意の問いは数えない)
  const checks = page.getByRole('region', { name: '確認' })
  await expect(checks).toContainText('まだ答えていない問いが 1 問あります。')
  await expect(page.getByRole('region', { name: '要点' })).toContainText('全体で残り 1 問')
  await expect(
    page.getByText('まだ答えていない問いが 1 問あります。書き出すときに', { exact: false }),
  ).toBeVisible()
  await expect(page.getByText('書き出しに必要なのは', { exact: false })).toHaveCount(0)
  await expect(page.getByRole('region', { name: '要点' }).getByText('食い違いなし')).toBeVisible()
  const open = page.getByRole('button', { name: '学習のプロジェクトを書き出す' })
  await expect(open).toBeEnabled()
  await open.click()

  // 一覧を出し, 「それでも書き出す」を確かめるまで書き出せない (キーボードで確かめる)
  const dialog = page.getByRole('dialog')
  // 答えていないだけの問いは, 「直すところ」と呼ばずに別の一覧に出す
  await expect(
    dialog.getByRole('heading', { name: 'まだ答えていない問いが 1 問あります' }),
  ).toBeVisible()
  await expect(dialog.getByRole('list', { name: 'まだ答えていない問い' })).toContainText(
    questionTitle('issue.owner'),
  )
  await expect(
    dialog.getByText('答えなくても書き出せる任意の問いは、この一覧に出していません。'),
  ).toBeVisible()
  await expect(dialog.getByRole('list', { name: '残っている直すところ' })).toHaveCount(0)
  const target = `${process.cwd()}/e2e/.work/open-errors-project`
  await dialog.getByLabel('書き出すフォルダ (無ければ作る)').fill(target)
  await expect(dialog.getByRole('button', { name: '書き出す', exact: true })).toBeDisabled()
  await dialog.getByRole('checkbox', { name: /それでも書き出す/ }).focus()
  await page.keyboard.press('Space')
  await dialog.getByRole('button', { name: '答えていない問いが残ったまま書き出す' }).click()
  await expect(dialog.getByRole('status')).toContainText('train.py')
  const readme = readFileSync(`${target}/README.md`, 'utf-8')
  // 答えていないだけの問いは, README でも直すところと別の節に題で残る
  expect(readme).toContain('## 書き出した時点でまだ答えていない問い')
  expect(readme).toContain(`- 「${questionTitle('issue.owner')}」(\`issue.owner\`)`)
  expect(readme).not.toContain('書き出した時点で残っていた直すところ')
})

// ML-Studio の共通の部品: 見出し, 欄の区域, ダイアログの focus と閉じ方, 知らないパス
test('画面の頭の見出しは 1 つで, 欄は区域になり, ダイアログは欄に focus を置いて Esc で戻る', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('問題の設定')
  await expect(page.getByRole('region', { name: '新しく作る' })).toBeVisible()
  // 段階の画面の範囲は 1 つ
  await expect(page.locator('[data-stage-root]')).toHaveCount(1)

  await openSample(page, FORECAST_SAMPLE)
  // 名前を指定せずに作った問題の名前は, 一覧に同じ名前があれば番号が付く
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(
    new RegExp(`^${FORECAST_SAMPLE}`),
  )
  const crumbs = page.getByRole('navigation', { name: 'パンくず' })
  await expect(crumbs.getByRole('link', { name: '問題の設定' })).toBeVisible()
  await expect(page.getByRole('region', { name: '後続の段階に渡す値' })).toBeVisible()

  // 開くと書き出すディレクトリの欄に focus があり, Esc で閉じると押したボタンに戻る
  const write = page.getByRole('button', { name: '学習のプロジェクトを書き出す' })
  await write.click()
  const dialog = page.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })
  await expect(dialog.getByLabel('書き出すフォルダ (無ければ作る)')).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(write).toBeFocused()

  // 枠の外 (背景) を押しても閉じる
  await write.click()
  await expect(dialog).toBeVisible()
  await page.mouse.click(5, 5)
  await expect(dialog).toHaveCount(0)

  // 知らないパスは「ページが見つかりません」と段階の頭へのリンク
  await page.goto('/nowhere')
  await expect(page.getByRole('heading', { name: 'ページが見つかりません' })).toBeVisible()
  await page.getByRole('link', { name: '問題の一覧へ戻る' }).click()
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('問題の設定')
})

test('新しく作って課題に答え, 一覧に進み具合が出る', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('試しの問題')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '試しの問題' })).toBeVisible()
  const pain = page.getByRole('textbox', { name: questionTitle('issue.pain') })
  // 1 の節の最初の問いより後の問いは畳まれているので, 先に出す
  await unfold(page)
  await confirmText(pain, '問い合わせが多い')
  await expect(page.getByText('保存しました')).toBeVisible()
  await page.getByRole('link', { name: '問題の設定' }).first().click()
  await expect(page.getByRole('list', { name: '問題の一覧' })).toContainText('試しの問題')
})

test('要点は右の列に置き, 最初の問いが要点の下でなく画面の上の方から始まる', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('並びの問題')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '並びの問題' })).toBeVisible()
  const summary = page.getByRole('region', { name: '要点' })
  const first = page.locator('[id^="field-"]').first()
  /** 要点が最初の問いの右にあり, 問いが要点の下から始まらないことを確かめる */
  const expectBeside = async () => {
    const box = await summary.boundingBox()
    const question = await first.boundingBox()
    expect(box && question).toBeTruthy()
    expect(box!.x).toBeGreaterThanOrEqual(question!.x + question!.width)
    // 問いは要点の下からでなく, 要点と並んだ高さから始まる
    expect(question!.y).toBeLessThan(box!.y + box!.height)
  }
  await expectBeside()
  await expect(page.getByRole('navigation', { name: '問いの節' })).toBeVisible()

  // ML-Studio でチュートリアルの欄 (360px) を開いた幅 1280 の画面と同じ, 段階の画面が 920px の幅でも 2 列のまま.
  // 節の一覧の代わりに節を選ぶ欄が出る
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.addStyleTag({ content: 'body { width: 920px !important; }' })
  await expectBeside()
  await expect(page.getByLabel('節', { exact: true })).toBeVisible()
})

test('長い文の欄は「確定」で保存して次の問いへ進み, 確定した答えは「修正」で直す', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('確定と修正')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '確定と修正' })).toBeVisible()
  // 最初の問い (課題の種類) に答えると, 誰の課題かを聞く
  await chooseValue(page, questionTitle('issue.kind'), 'decide')
  // 1 行の欄は Enter で確定し, 次に答える問い (長い文の欄) へ進む
  const owner = page.getByRole('textbox', { name: questionTitle('issue.owner'), exact: true })
  await owner.fill('通勤する本人')
  await owner.press('Enter')
  await expect(owner).not.toBeEditable()
  await expect(page.locator('[id="n-issue.pain"]')).toBeVisible()
  const title = questionTitle('issue.pain')
  const pain = page.getByRole('textbox', { name: title })
  const field = page.locator('[id="field-issue.pain"]')
  // 書いている間は「未保存」. 欄の外へ出ても保存せず, 次に答える問いも移らない
  await pain.fill('雨の日に傘を忘れる\n朝は晴れていることが多い')
  await expect(field.getByText('未保存')).toBeVisible()
  await page.getByRole('heading', { name: '確定と修正' }).click()
  await expect(field.getByText('未保存')).toBeVisible()
  await expect(page.getByText(`「${title}」を保存しました`)).toHaveCount(0)
  await expect(page.locator('[id="n-issue.pain"]')).toBeVisible()
  // 「確定」で保存し, 欄は読むだけの形になって, 次の問いへ進む
  await field.getByRole('button', { name: '確定', exact: true }).click()
  await expect(page.getByText(`「${title}」を保存しました。次は`)).toBeVisible()
  await expect(pain).not.toBeEditable()
  await expect(page.locator('[id="n-issue.pain"]')).toHaveCount(0)
  await expect(page.locator('[id="n-issue.current"]')).toBeVisible()
  // 「修正」で開いて直し, もう一度「確定」で保存する
  await field.getByRole('button', { name: '修正', exact: true }).click()
  await expect(pain).toBeEditable()
  await expect(pain).toBeFocused()
  await pain.fill('雨の日に傘を忘れて濡れる')
  // 書きかけのまま再読み込みしても (離れる前の確認は受ける), 欄に戻って「未保存」が出る
  const asked: string[] = []
  page.once('dialog', async (dialog) => {
    asked.push(dialog.type())
    await dialog.accept()
  })
  await page.reload()
  expect(asked).toEqual(['beforeunload'])
  await expect(pain).toHaveValue('雨の日に傘を忘れて濡れる')
  await expect(pain).toBeEditable()
  await expect(field.getByText('未保存')).toBeVisible()
  await field.getByRole('button', { name: '確定', exact: true }).click()
  await expect(pain).not.toBeEditable()
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  await expect
    .poll(async () => {
      const view = await (await page.request.get(`/api/problems/${id}`)).json()
      return (view.questions as { id: string; value: unknown }[]).find((q) => q.id === 'issue.pain')
        ?.value
    })
    .toBe('雨の日に傘を忘れて濡れる')
})

test('書きかけは節を移っても残り, 列の並びは 1 行に 1 つで答えられる', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('書きかけ')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '書きかけ' })).toBeVisible()

  // 3 の分解の書きかけを残して 2 へ移り, 戻る
  await page.getByRole('button', { name: '次の節' }).click()
  await page.getByRole('button', { name: '次の節' }).click()
  await page.getByLabel('要因 1').fill('勘で決める')
  await page.getByRole('button', { name: '前の節' }).click()
  await page.getByRole('button', { name: '次の節' }).click()
  await expect(page.getByLabel('要因 1')).toHaveValue('勘で決める')

  // 機械学習を使うと, 6 の列の問いが出る. 列の一覧が無くても 1 行に 1 つで答えられる
  await page.getByRole('button', { name: '次の節' }).click()
  await page.getByRole('button', { name: '次の節' }).click()
  await page
    .getByRole('radiogroup', { name: questionTitle('ml.use') })
    .getByLabel('はい')
    .check()
  await expect(page.getByText(`「${questionTitle('ml.use')}」を保存しました`)).toBeVisible()
  // 6 の問いは, 役割が表の列の予測のときだけ出る
  await answerColumnPart(page)
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^6\b/ })
    .click()
  const known = page.getByRole('textbox', { name: questionTitle('information.known') })
  await confirmText(known, 'promo\nweather')
  await expect(
    page.getByText(`「${questionTitle('information.known')}」を保存しました`),
  ).toBeVisible()
  await expect(known).toHaveValue('promo\nweather')
})

test('分解の欄は長い文を折り返して全て見せ, 機械学習の行が 2 つなら段に分ける案内が出る', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('分解の行')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '分解の行' })).toBeVisible()
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^3\b/ })
    .click()

  // 長い文は折り返し, 欄が文の分だけ高くなる (横にはみ出さない)
  const long =
    '3 日後の天気が分からないので、出かける前に傘を持っていくかを決められない。' +
    '天気予報の降水確率だけでは、自分にとって傘が要るほどの雨かが分からない'
  const cause = page.getByLabel('要因 1')
  await expect(cause).toBeVisible()
  const before = await cause.boundingBox()
  await cause.fill(long)
  const after = await cause.boundingBox()
  expect(after!.height).toBeGreaterThan(before!.height)
  expect(await cause.evaluate((box) => box.scrollHeight <= box.clientHeight + 1)).toBe(true)
  await page.getByLabel('施策 1').fill('3 日後の状態を予測する')
  await page.getByLabel('1 行目を機械学習で手伝う').check()
  await page.getByRole('button', { name: '行を足す' }).click()
  await page.getByLabel('要因 2').fill('状態から傘が要るかを決める決まりが無い')
  await page.getByLabel('施策 2').fill('状態から傘が要るかを決める')
  await page.getByLabel('2 行目を機械学習で手伝う').check()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText(`「${questionTitle('decomposition')}」を保存しました`)).toBeVisible()

  // 5 の節で機械学習を使うと, 部品の最初の問いの下に 2 つの行と案内が出る
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await choose(page, questionTitle('ml.use'), 'はい')
  const note = page.getByRole('note')
  await expect(note).toContainText('印を付けた行が 2 つあります')
  await expect(note).toContainText('3 日後の状態を予測する')
  await expect(note).toContainText('状態から傘が要るかを決める')
})

test('文の問いは, 問いの欄の形で 1 行の欄か複数行の欄になる', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const view = await (await page.request.get(`/api/problems/${id}`)).json()
  const texts = (
    view.questions as {
      id: string
      section: number
      kind: string
      applies: boolean
      multiline: boolean
      required: boolean
      ask?: boolean
    }[]
  ).filter((q) => q.kind === 'text' && q.applies)
  // 名前で答える問い (課題の持ち主, 指標の名前と単位, 決める人など) は 1 行, 他は複数行
  expect(texts.some((q) => !q.multiline)).toBe(true)
  expect(texts.some((q) => q.multiline)).toBe(true)
  for (const question of texts) {
    await page
      .getByRole('navigation', { name: '問いの節' })
      .getByRole('button', { name: new RegExp(`^${question.section}\\b`) })
      .click()
    // 節の見出しが替わってから, 畳んだ問いを開く (描く前に探すと開き損ねるため)
    await expect(
      page.getByRole('heading', { level: 2, name: new RegExp(`^${question.section}\\. `) }),
    ).toBeVisible()
    await unfold(page)
    // 流れで問わない任意の問いは ② 調整する欄にある
    if (!question.required && !question.ask) await openFold(page, '調整する')
    const box = page.locator(`[id="q-${question.id}"]`)
    await expect(box).toBeVisible()
    expect(await box.evaluate((node) => node.tagName), question.id).toBe(
      question.multiline ? 'TEXTAREA' : 'INPUT',
    )
  }
  const names = texts.filter((q) => !q.multiline).map((q) => q.id)
  expect(names).toEqual(expect.arrayContaining(['issue.owner', 'issue.kpi.name', 'action.who']))
})

test('1 行の欄は, 手で書いた答えの改行を空白にして出し, 直すと 1 行で保存する', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('改行')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '改行' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const file = `${process.cwd()}/e2e/.work/home/problems/${id}/problem.yaml`
  writeFileSync(file, 'format_version: 2\nname: 改行\nissue:\n  owner: "店長\\n副店長"\n')
  await page.reload()
  await expect(page.getByRole('heading', { name: '改行' })).toBeVisible()
  await unfold(page)
  const box = page.getByRole('textbox', { name: questionTitle('issue.owner'), exact: true })
  await expect(box).toHaveValue('店長 副店長')
  await confirmText(box, `${await box.inputValue()} と本部`)
  await expect(page.getByText(`「${questionTitle('issue.owner')}」を保存しました`)).toBeVisible()
  const view = await (await page.request.get(`/api/problems/${id}`)).json()
  const owner = (view.questions as { id: string; value: unknown }[]).find(
    (q) => q.id === 'issue.owner',
  )
  expect(owner?.value).toBe('店長 副店長 と本部')
})

test('確認の次に答える問いへ移ると, その入力に移る', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('移る')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  // 別の節を開いていても, 確認の欄の次に答える問い (1 の節の最初の問い) へ移る
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^2\b/ })
    .click()
  const checks = page.getByRole('region', { name: '確認' })
  const kinds = page.getByRole('radiogroup', { name: questionTitle('issue.kind'), exact: true })
  await expect(checks).toContainText(`次は 1 の節の「${questionTitle('issue.kind')}」です。`)
  await checks.getByRole('button', { name: 'この問いへ移る' }).click()
  await expect(kinds.getByRole('radio').first()).toBeFocused()

  // 答えると, 次は文の欄へ移る
  await kinds.locator('input[value="decide"]').check()
  await expect(checks).toContainText(`次は 1 の節の「${questionTitle('issue.owner')}」です。`)
  await checks.getByRole('button', { name: 'この問いへ移る' }).click()
  await expect(page.getByRole('textbox', { name: questionTitle('issue.owner') })).toBeFocused()
})

test('課題の種類で前半と損得の問いが変わり, 決める課題に戻すと前の答えが出る', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, '解約の引き止め')
  const nav = page.getByRole('navigation', { name: '問いの節' })
  const front = [2, 3, 4].map((n) => nav.getByRole('button', { name: new RegExp(`^${n}\\b`) }))
  const summary = page.getByRole('region', { name: '課題から行動までの筋道' })
  const kind = questionTitle('issue.kind')
  const what = questionTitle('action.what')
  for (const button of front) await expect(button).not.toContainText('問いなし')
  await openFold(page, '詳しく見る')
  await expect(summary).toContainText('解けたと言える指標: ')

  // 作る課題では 2 から 4 の節の問いが無くなり, 1 の節は作りたいものだけを聞く
  await chooseValue(page, kind, 'build')
  for (const button of front) await expect(button).toContainText('問いなし')
  await expect(page.getByRole('textbox', { name: '何を作りたいですか', exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: questionTitle('issue.owner') })).toHaveCount(0)
  await expect(summary).toContainText('作りたいもの: ')
  await expect(summary).not.toContainText('解けたと言える指標: ')

  // 損得を聞かないので 7 の節の名前が変わり, 前に答えた損得を使わないことを伝える
  const costs = nav.getByRole('button', { name: /^7\b/ })
  await expect(costs).not.toContainText('損得')
  await expect(page.getByRole('list', { name: '注意と参考', exact: true })).toContainText(
    '前に答えた行動の損得と制約は、「モデルや仕組みを作る」課題では使いません',
  )
  // 損得の要る使い道は選べなくなるので, 前に選んだ答えの選び直しを確認の欄で伝える
  await expect(page.getByRole('region', { name: '確認' })).toContainText(
    '「決まりで自動に決める」を選べるのは、「出力を使って何かを決める」課題だけです',
  )

  // 次の節へ進むと, 問いの無い節を飛ばして 5 の節を出す
  await page.getByRole('button', { name: '次の節', exact: true }).click()
  await expect(page.getByRole('heading', { level: 2, name: /^5\. / })).toBeVisible()

  // 知る課題では題が変わり, 決める課題に戻すと前の答えがそのまま出る
  await nav.getByRole('button', { name: /^1\b/ }).click()
  await chooseValue(page, kind, 'learn')
  await expect(page.getByRole('textbox', { name: '何を知りたいですか', exact: true })).toBeVisible()
  await chooseValue(page, kind, 'decide')
  await expect(summary).toContainText('解けたと言える指標: ')
  await expect(costs).toContainText('損得と制約')
  await costs.click()
  await expect(page.getByLabel(questionTitle('action.decision')).first()).toBeVisible()
  await front[2].click()
  await unfold(page)
  await expect(page.getByRole('textbox', { name: what, exact: true })).toHaveValue(
    '引き止めの連絡をする会員',
  )
})

test('辺の両端の列が名前から分からない頂点と辺の表は, 列を選ぶとグラフとして読む', async ({
  page,
}) => {
  // 区画ごとの水道管の網 (3 区画)
  const points = ['区画,継ぎ目,高さ']
  const pipes = ['区画,上流,下流,長さ']
  for (const town of ['a', 'b', 'c'])
    for (let index = 0; index < 4; index++) {
      points.push(`${town},P${index},${index}`)
      if (index > 0) pipes.push(`${town},P${index - 1},P${index},${index * 2}`)
    }
  const folder = `${process.cwd()}/e2e/.work/pipes`
  mkdirSync(folder, { recursive: true })
  writeFileSync(`${folder}/points.csv`, points.join('\n') + '\n')
  writeFileSync(`${folder}/pipes.csv`, pipes.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('水道管')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await openSection(page, 5)
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(page, questionTitle('ml.parts.0.role'), /^式で組み立てる/)
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(folder)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: 'このフォルダを選ぶ' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()

  const dialog = page.getByRole('dialog', { name: 'グラフの列を選ぶ: pipes' })
  await dialog.getByRole('combobox', { name: '辺の始まりの列' }).selectOption('上流')
  await dialog.getByRole('combobox', { name: '辺の終わりの列' }).selectOption('下流')
  await dialog.getByRole('button', { name: 'この列で読む' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(page.getByText('グラフとして読みました（3 枚）。')).toBeVisible()

  // 入れた後に選び直すときは, 今の読み方を初めの値にする
  await page.getByRole('button', { name: 'グラフの列を選び直す' }).click()
  await expect(dialog.getByRole('combobox', { name: '辺の始まりの列' })).toHaveValue('上流')
})

test('手元のデータを入れると, 答えの候補が出て押すと答えになる', async ({ page }) => {
  // 2 店の 60 日の売上と, 売上から作った客数
  const rows = ['date,shop,sales,customers']
  for (const shop of ['a', 'b'])
    for (let day = 0; day < 60; day++) {
      const date = new Date(Date.UTC(2025, 0, 1 + day)).toISOString().slice(0, 10)
      const sales = 50 + (day % 7) * 10
      rows.push(`${date},${shop},${sales},${sales * 3 + 1}`)
    }
  const file = `${process.cwd()}/e2e/.work/shop.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('データ')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await answerColumnPart(page)
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('パス').fill(file)
  await dialog.getByRole('button', { name: '移動' }).click()
  await dialog.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(page.getByText('120 行、4 列')).toBeVisible()

  // 列を書き換えた後でも, 「データのファイルから読む」はダイアログを開かず入れたデータの列に戻す
  await write(page, questionTitle('information.columns'), 'x')
  const names = page.getByRole('textbox', {
    name: questionTitle('information.columns'),
    exact: true,
  })
  await page.getByRole('button', { name: '入れたデータから読む' }).click()
  await expect(names).toHaveValue('date\nshop\nsales\ncustomers')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  // 別のファイルを選ぶ道も残る
  await page.getByRole('button', { name: '別のファイルから読む' }).click()
  await expect(page.getByRole('dialog', { name: 'データのファイルを選ぶ' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog')).toHaveCount(0)

  // 目的の列の候補を押すと答えになり, 漏れの疑いが確認に出る
  await page.getByRole('button', { name: 'sales', exact: true }).click()
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.target.column')}」を保存しました`),
  ).toBeVisible()
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^6\b/ })
    .click()
  // 漏れの疑いは注意なので, ③ 詳しく見る欄の「注意と参考」に出る
  await openFold(page, '詳しく見る')
  await expect(
    page
      .getByRole('list', { name: '注意と参考', exact: true })
      .getByText(/customers は目的変数とほぼ同じ動き/),
  ).toBeVisible({ timeout: 20_000 })
})

test('説明の行がある CSV は, 読み方を決めて入れられ, 後から読み方を変えられる', async ({
  page,
}) => {
  // 気象庁の CSV の形 (先頭に説明の行, 項目の行, 補足の行. 1 つの項目が値と補足の列に分かれる)
  const rows = [
    'ダウンロードした時刻：2026/12/08 21:28:31',
    '',
    ',東京,東京,東京,東京',
    '年月日,平均気温(℃),平均気温(℃),降水量の合計(mm),降水量の合計(mm)',
    ',,品質情報,,品質情報',
  ]
  for (let day = 0; day < 30; day++) {
    const date = new Date(Date.UTC(2016, 0, 1 + day))
    const ymd = `${date.getUTCFullYear()}/${date.getUTCMonth() + 1}/${date.getUTCDate()}`
    rows.push(`${ymd},${(5 + (day % 7)).toFixed(1)},8,${day % 3 === 0 ? '2.5' : '0'},8`)
  }
  const file = `${process.cwd()}/e2e/.work/jma.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('傘')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await answerColumnPart(page)
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()

  // エラーで止めずに読み方を決める画面を開き, 案が入っている (見えている行の番号で選ぶ)
  const shape = page.getByRole('dialog', { name: '読み方を決める: jma.csv' })
  await expect(shape).toBeVisible()
  await expect(shape.getByRole('combobox', { name: '列の名前の行' })).toHaveValue('3')
  await expect(shape.getByRole('combobox', { name: 'データの始まる行' })).toHaveValue('5')
  // 名前を短くし, 降水量から傘の列を作る
  await shape.getByRole('textbox', { name: '1 列目（年月日）の名前' }).fill('date')
  await shape.getByRole('textbox', { name: '4 列目（降水量の合計(mm)）の名前' }).fill('rain')
  await shape.getByRole('button', { name: '作る列を足す' }).click()
  const rule = shape.getByRole('group', { name: '1 番目の作る列' })
  await rule.getByLabel('作る列の名前').fill('umbrella')
  await rule.getByLabel('元の列').selectOption({ label: 'rain' })
  await rule.getByLabel('比べる値').fill('1')
  await shape.getByRole('button', { name: 'この読み方で読む' }).click()
  await expect(shape).toHaveCount(0)
  await expect(page.getByText(/30 行、4 列/)).toBeVisible()
  await page.getByRole('button', { name: '入れたデータから読む' }).click()
  await expect(
    page.getByRole('textbox', { name: questionTitle('information.columns'), exact: true }),
  ).toHaveValue('date\n平均気温(℃)\nrain\numbrella')

  // 読み方を変えると今の読み方で開き, 作る列を消して読み直せる (② 調整する欄のデータの読み方)
  await openFold(page, '調整する')
  await page.getByRole('button', { name: '読み方を変える' }).click()
  await expect(shape.getByText('今の読み方です', { exact: false })).toBeVisible()
  await expect(
    shape.getByRole('textbox', { name: '4 列目（降水量の合計(mm)）の名前' }),
  ).toHaveValue('rain')
  await shape
    .getByRole('group', { name: '1 番目の作る列' })
    .getByRole('button', { name: '消す' })
    .click()
  await shape.getByRole('button', { name: 'この読み方で読む' }).click()
  await expect(shape).toHaveCount(0)
  await expect(page.getByText(/30 行、3 列/)).toBeVisible()
})

test('手元のデータが無いときは, 「データのファイルから読む」でファイルを選ぶダイアログが開く', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('データ無し')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await answerColumnPart(page)
  await page.getByRole('button', { name: 'データのファイルから読む' }).click()
  await expect(page.getByRole('dialog', { name: 'データのファイルを選ぶ' })).toBeVisible()
  await expect(page.getByRole('button', { name: '別のファイルから読む' })).toHaveCount(0)
})

test('今のやり方をデータで書くと, 損と指標の今の値の候補が出る', async ({ page }) => {
  // 総菜を作る量の問題の設定と同じ列の 40 日 × 2 店 × 2 品 (曜日で決まる売れた数)
  const rows = ['date,store,item,sales,temperature_forecast,promo,customers']
  for (let day = 0; day < 40; day++) {
    const date = new Date(Date.UTC(2025, 0, 1 + day))
    for (const store of ['east', 'west'])
      for (const item of ['a', 'b']) {
        const sales = 10 + date.getUTCDay()
        rows.push(`${date.toISOString().slice(0, 10)},${store},${item},${sales},15,0,${sales * 3}`)
      }
  }
  const file = `${process.cwd()}/e2e/.work/sozai.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('パス').fill(file)
  await dialog.getByRole('button', { name: '移動' }).click()
  await dialog.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(page.getByText('160 行、7 列')).toBeVisible()

  // 7 の節で「1 日前と同じ」と書くと, 曜日の差の分の損が出る
  await nav.getByRole('button', { name: /^7\b/ }).click()
  // 時系列の予測では, 今のやり方は流れで問う任意の問いなので, ① 次に答える問いで答える
  // (② 調整する欄は開かない)
  const next = page.locator('[data-next-question]')
  await expect(next.getByLabel(questionTitle('action.current'))).toBeVisible()
  await expect(page.getByRole('button', { name: /^調整する/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await next.getByLabel(questionTitle('action.current')).selectOption('lag')
  // 期の数の欄の名前は ML-Quest の問いの欄から
  await page.getByLabel(/期の数 k/).fill('1')
  await page.getByRole('button', { name: '保存' }).last().click()
  await expect(page.getByText(/今のやり方の損は 39 日で/).first()).toBeVisible({ timeout: 20_000 })

  // 2 の節の指標の今の値 (② 調整する欄) に, データからの候補が出る
  await nav.getByRole('button', { name: /^2\b/ }).click()
  await openFold(page, '調整する')
  await expect(page.getByRole('group', { name: /今のやり方の損をデータで求めた値/ })).toBeVisible()
})

// 時系列の予測で 5 の節に書いた比べる相手を, 7 の節でデータの上の決まりで書くかを流れで問う.
// 問われないと, 学習・評価は学習用のデータから作った常に同じ値を返すモデルとだけ比べるため
test('時系列の予測では, 比べる相手をデータで書く問いが次に答える問いに出て, 「答えない」で進める', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^7\b/ })
    .click()
  const next = page.locator('[data-next-question]')
  const title = questionTitle('action.current')
  await expect(next.getByLabel(title)).toBeVisible()
  await expect(page.getByRole('button', { name: /^調整する/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  // 任意の問いなので「答えない」を選べ, 選ぶと次の問いへ移る
  await next.getByRole('button', { name: '答えない' }).click()
  await expect(page.getByText(new RegExp(`「${title}」は答えないことにしました。`))).toBeVisible()
  await expect(page.locator('[data-next-question]').getByLabel(title)).toHaveCount(0)
})

test('値を決める手伝いで損得の幅を書くと, 振れ幅の大きい順に結論の表が出る', async ({ page }) => {
  // 総菜を作る量の問題の設定と同じ列の 40 日 × 1 店 × 1 品 (曜日で決まる売れた数)
  const rows = ['date,store,item,sales,temperature_forecast,promo,customers']
  for (let day = 0; day < 40; day++) {
    const date = new Date(Date.UTC(2025, 0, 1 + day))
    const sales = 10 + date.getUTCDay() * 3
    rows.push(`${date.toISOString().slice(0, 10)},east,a,${sales},15,0,${sales * 3}`)
  }
  const file = `${process.cwd()}/e2e/.work/sensitivity.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('パス').fill(file)
  await dialog.getByRole('button', { name: '移動' }).click()
  await dialog.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(page.getByText('40 行、7 列')).toBeVisible()
  await nav.getByRole('button', { name: /^7\b/ }).click()
  // 時系列の予測では, 今のやり方は流れで問う任意の問いなので, ① 次に答える問いで答える
  await page.getByLabel(questionTitle('action.current')).selectOption('lag')
  await page.getByLabel(/期の数 k/).fill('1')
  await page.getByRole('button', { name: '保存' }).last().click()
  await expect(page.getByText(/今のやり方の損は 39 日で/).first()).toBeVisible({ timeout: 20_000 })

  // 値を決める手伝いは ③ 詳しく見る欄にある. 開くと幅の欄が出る (今ある量と量の刻みは結論を
  // 変えないので出さない)
  await openFold(page, '詳しく見る')
  await page.getByRole('button', { name: '値を決める手伝い' }).click()
  await expect(page.getByLabel('今ある量の下')).toHaveCount(0)
  await page.getByLabel('1 単位足りないときの損の下').fill('100')
  await page.getByLabel('1 単位足りないときの損の上').fill('300')
  await page.getByLabel('1 単位余ったときの損の下').fill('150')
  await page.getByLabel('1 単位余ったときの損の上').fill('151')
  await page.getByRole('button', { name: '求める' }).click()
  const sections = page.getByRole('group', { name: /の幅$/ })
  await expect(sections).toHaveCount(2, { timeout: 20_000 })
  await expect(sections.first()).toHaveAccessibleName('1 単位足りないときの損の幅')
  await expect(sections.first()).toContainText('決め手')
  await expect(sections.first()).toContainText('今のやり方の損（30 日あたり）')
  await expect(sections.first()).toContainText('置く分位点の水準は 0.40 から 0.67')
  await expect(page.getByRole('list', { name: '通知' })).toContainText('予測')

  // 幅のエラーは, ML-Quest の文を画面のエラーに出す
  await page.getByLabel('1 単位余ったときの損の上').fill('100')
  await page.getByRole('button', { name: '求める' }).click()
  await expect(page.getByRole('alert')).toContainText(
    '余ったときの損 (over_cost) の幅は下を上以下にしてください',
  )
})

test('問題のファイルが他で変わると, 読み直して変わった問いの入力に出す', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('他で変わる')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '他で変わる' })).toBeVisible()
  const pain = page.getByRole('textbox', { name: questionTitle('issue.pain') })
  // 1 の節の最初の問いより後の問いは畳まれているので, 先に出す
  await unfold(page)
  await confirmText(pain, '問い合わせが多い')
  await expect(page.getByText('保存しました')).toBeVisible()

  // 別の問いは書きかけ (まだ確定していない)
  const current = page.getByRole('textbox', { name: questionTitle('issue.current') })
  await current.fill('前の週と同じ数')

  // 他のアプリ (データの分析の段階の反映など) がファイルを書き換えたとする
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const file = `${process.cwd()}/e2e/.work/home/problems/${id}/problem.yaml`
  writeFileSync(file, readFileSync(file, 'utf-8').replace('問い合わせが多い', '欠品が多い'))
  await expect(page.getByText(/他の段階で書き換えられたので/)).toBeVisible({
    timeout: 15_000,
  })
  await expect(pain).toHaveValue('欠品が多い')
  // 変わっていない問いの書きかけは残る
  await expect(current).toHaveValue('前の週と同じ数')
})

test('対象を選ぶ効果を確率の差で書くと, 向きの欄が出て, 保存すると食い違いが無い', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, CLASSIFICATION_SAMPLE)
  // 節の一覧のボタンは Pathfinder 自身の短い名前 (ML-Quest の題ではない)
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /損得と制約/ })
    .click()
  await expect(page.getByLabel(/効果の向き/)).toHaveCount(0)
  await page.getByLabel(/効果の渡し方/).selectOption('uplift')
  await page.getByLabel(/^行動の効果 \(/).fill('-0.1')
  await page.getByRole('button', { name: '保存' }).first().click()
  await expect(page.getByRole('list', { name: '確認', exact: true })).toContainText(
    '向き (effect_goal',
  )
  await page.getByLabel(/効果の向き/).selectOption('reduce')
  await page.getByRole('button', { name: '保存' }).first().click()
  await expect(page.getByRole('region', { name: '確認' })).not.toContainText('effect_goal')
  // 無作為に割り当てて確かめる案内は通知なので, ③ 詳しく見る欄の「注意と参考」に出る
  await openFold(page, '詳しく見る')
  await expect(page.getByRole('list', { name: '注意と参考', exact: true })).toContainText('無作為')
})

test('守る指標の名前を書くと, 向きとしきい値の問いが出て, 筋道に出る', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await page.getByRole('button', { name: /解けたと言える/ }).click()
  await expect(page.getByRole('textbox', { name: questionTitle('issue.guard.line') })).toHaveCount(
    0,
  )
  const name = page.getByLabel(contains(questionTitle('issue.guard.name')))
  await confirmText(name, '品切れした品と日の割合')
  await expect(
    page.getByText(`「${questionTitle('issue.guard.name')}」を保存しました`),
  ).toBeVisible()
  // 新しく出た問いは, 次に答える問い (向き) より後なので畳まれる. 全て出してしきい値に答える
  await unfold(page)
  await expect(page.getByRole('textbox', { name: questionTitle('issue.guard.line') })).toBeVisible()
  // しきい値を成功の基準に書く案内は通知なので, ③ 詳しく見る欄の「注意と参考」に出る
  await openFold(page, '詳しく見る')
  await expect(page.getByRole('list', { name: '注意と参考', exact: true })).toContainText(
    'しきい値',
  )
  await confirmText(page.getByRole('textbox', { name: questionTitle('issue.guard.line') }), '5')
  await page
    .getByRole('radiogroup', { name: contains(questionTitle('issue.guard.better')) })
    .getByLabel(choiceLabel('issue.kpi.better', 'lower'))
    .check()
  await expect(
    page.getByText(/ガードレール指標: 品切れした品と日の割合 \(5 を超えない\)/),
  ).toBeVisible()
})

test('予測を下流の仕組みに渡すと, 下流が求めるものの問いが出る', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await openSection(page, 5)
  await unfold(page)
  const downstream = page.getByRole('textbox', { name: questionTitle('ml.parts.0.downstream') })
  await expect(downstream).toHaveCount(0)
  await page
    .getByRole('radio', { name: contains(choiceLabel('ml.parts.0.consumer', 'system')) })
    .check()
  await expect(downstream).toBeVisible()
  // 下流が求めるものが空という注意は, ③ 詳しく見る欄の「注意と参考」に出る
  await openFold(page, '詳しく見る')
  await expect(page.getByRole('list', { name: '注意と参考', exact: true })).toContainText(
    '下流が求める形と精度',
  )
  await confirmText(downstream, '発注の仕組み. 品ごとの個数')
  // 筋道は詳しく見る欄の中にあり, 頭の 4 つの文だけを出すので, 全てを開いてから見る
  await openFold(page, '詳しく見る')
  await page.getByRole('button', { name: /^全てを見る/ }).click()
  await expect(page.getByText(/予測の使い道: 下流の仕組みに渡す/)).toBeVisible()
})

test('相手をまとめる列を選ぶと, 分割がグループごとになって後ろの段階に渡る', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, CLASSIFICATION_SAMPLE)
  await openSection(page, 5)
  // 手元のデータを入れていないので, データの欄が次に答える問いになり, 後の任意の問いは畳まれる
  await unfold(page)
  await page
    .getByLabel(contains(questionTitle('ml.parts.0.group_column')))
    .selectOption('member_id')
  const handoff = page.getByText(/分割は\s*グループごと/)
  await expect(handoff).toBeVisible()
  await expect(page.getByText(/相手をまとめる列\s*member_id/)).toBeVisible()
})

test('予測するで点群の正解が今の処理の出力なら, 処理を問い, データセットを入れて書き出す', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill(choiceLabel('ml.parts.0.target.kind', 'point_cloud'))
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: choiceLabel('ml.parts.0.target.kind', 'point_cloud') }),
  ).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '設計の係'],
    ['issue.pain', '計算に時間がかかる'],
    ['issue.current', '毎回計算する'],
    ['issue.kpi.name', '待ち時間'],
    ['issue.kpi.unit', '分'],
    ['issue.kpi.better', 'lower'],
    ['decomposition', [{ cause: '毎回計算する', lever: '近似で省く', ml: true }]],
    ['action.who', '設計の係'],
    ['action.when', '計算の前'],
    ['action.what', '計算を省くか'],
    ['verification.success', '待ち時間が半分'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 役割と正解の種類に答えるまで, タスクの問いは出ない
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await choose(page, questionTitle('ml.use'), 'はい')
  const task = page.getByRole('radiogroup', { name: questionTitle('ml.parts.0.task') })
  await expect(task).toHaveCount(0)
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'predict')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.unit'),
    startsWith(choiceLabel('ml.parts.0.unit', 'bundle')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.output'),
    startsWith(choiceLabel('ml.parts.0.output', 'shape')),
  )
  const processName = page.getByRole('textbox', {
    name: questionTitle('ml.parts.0.target.process.name'),
  })
  await expect(processName).toHaveCount(0)
  await choose(
    page,
    questionTitle('ml.parts.0.target.source'),
    startsWith(choiceLabel('ml.parts.0.target.source', 'process')),
  )
  await write(page, questionTitle('ml.parts.0.target.process.name'), '今の計算')
  await write(page, questionTitle('ml.parts.0.target.process.settings'), '既定の設定')
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await choose(page, questionTitle('ml.parts.0.target.kind'), /^点群/)
  await expect(task).toHaveCount(0)
  await write(page, questionTitle('ml.parts.0.what'), '形の点群')
  await write(page, questionTitle('ml.parts.0.baseline'), '今の計算')

  // 8 の節の指標の候補は, 役割と正解の種類に合うもの
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^8\b/ })
    .click()
  await expect(
    page.getByRole('radio', { name: contains(choiceLabel('ml.parts.0.evaluation.metric', 'mae')) }),
  ).toHaveCount(0)
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    contains(choiceLabel('ml.parts.0.evaluation.metric', 'chamfer')),
  )

  // 役割, 正解の種類と出どころ, 処理, 指標が渡り, データが無くても骨組みを書き出せる
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('役割: 予測する')
  await expect(card).toContainText('正解の種類: 点群')
  await expect(card).toContainText('正解の出どころ: 今の処理の出力')
  await expect(card).toContainText('正解を作る処理 今の計算')
  await expect(card).toContainText('処理の設定: 既定の設定')
  await expect(card).toContainText('valid/chamfer')
  await expect(card.getByText(/監視の向き/)).toHaveText(/監視の向き\s*min\s*\(小さいほど良い\)/)
  // 一から学習する点群の予測は, 役割に合うテンプレートの名前を渡す
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(
    /モデルの作成・選定のテンプレート:\s*point_cloud_predictor\s*\(モデルの作成・選定の段階で開ける例\)/,
  )
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()
  await expect(page.locator('#export-reason')).toHaveCount(0)

  // ML-EDA のバージョン 2 のデータセットのディレクトリ (serve.sh が書き出したもの) を選んで入れる
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(`${process.cwd()}/e2e/.work`)
  await picker.getByRole('button', { name: '移動' }).click()
  const entry = picker.getByRole('button', { name: /^clouds\s*データセット$/ })
  await expect(entry).toBeVisible()
  await entry.click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)

  // 表の概要の代わりに, 件数と正解の種類を確認で通知する
  const checks = page.getByRole('list', { name: `${questionTitle('data.source')} の確認` })
  // 文は ML-Quest が決めるので写さず, 確認の項目が出たことと正解の種類を見る
  await expect(checks.getByRole('listitem').first()).toBeVisible({ timeout: 20_000 })
  await expect(checks).toContainText('point_cloud')
  await expect(page.getByText(/\d+ 行、\d+ 列/)).toHaveCount(0)

  // 書き出すとスクリプト, config, README とデータセットのコピーができる (学習はしない)
  await page.getByRole('button', { name: '学習のプロジェクトを書き出す' }).click()
  const dialog = page.getByRole('dialog')
  const target = `${process.cwd()}/e2e/.work/cloud-project`
  await dialog.getByLabel('書き出すフォルダ (無ければ作る)').fill(target)
  await dialog.getByRole('button', { name: '書き出す' }).click()
  await expect(dialog.getByRole('status')).toContainText('train.py')
  await expect(dialog.getByRole('status')).toContainText('model.spec')
  for (const file of [
    'train.py',
    'README.md',
    'configs/default/train.yaml',
    'data/clouds/dataset.yaml',
  ])
    expect(existsSync(`${target}/${file}`), file).toBe(true)
  expect(readFileSync(`${target}/configs/default/train.yaml`, 'utf8')).toContain('data/clouds')
})

test('最良を選ぶ指標をその他にすると, 名前と向きを問い, 候補の指標に置き換えて書き出す', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await page.getByRole('button', { name: /学習で見る指標/ }).click()
  const name = page.getByRole('textbox', { name: questionTitle('ml.parts.0.evaluation.name') })
  await expect(name).toHaveCount(0)
  // 確認の欄の残りの数 (書き出しに要る問いだけを数える. 必須の問いに全て答えていれば 0)
  const checks = page.getByRole('region', { name: '確認' })
  const left = async () =>
    Number((await checks.innerText()).match(/まだ答えていない問いが (\d+) 問/)?.[1] ?? 0)
  await expect(checks).toContainText(/まだ答えていない問いが|必須の問いには全て答えました/)
  const before = await left()
  await choose(page, questionTitle('ml.parts.0.evaluation.metric'), /^その他/)
  // 新しく問う指標の名前と向きの 2 問が, 確認の欄の残りの数に入る
  await expect.poll(left).toBe(before + 2)
  await write(page, questionTitle('ml.parts.0.evaluation.name'), 'wape')
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.better'),
    choiceLabel('issue.kpi.better', 'lower'),
  )
  // その他の指標は書き出しを止めず, 確認の欄に見直すところが 1 つだけ出る. 記録しないこと,
  // 置き換える指標, 成功の基準を判定できないことを書く
  await expect(checks.getByRole('heading', { name: '確認 (1)' })).toBeVisible()
  await expect(checks).toContainText('その他の指標 wape は書き出す学習のスクリプトが記録しないので')
  await expect(checks).toContainText('候補の「MAE」で選びます')
  await expect(checks).toContainText('その基準を満たしたかを判定できません')

  // 列の予測の値は今までどおりで, 監視する指標は代わりの指標になる
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card.getByText(/目的変数\s*sales/)).toBeVisible()
  await expect(card.getByText(/監視する指標\s*valid\/mae/)).toBeVisible()
  await expect(card.getByText(/監視の向き\s*min\s*\(小さいほど良い\)/)).toBeVisible()
  // 時系列の予測は, データセットが表なら mlp のテンプレートになる
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toContainText(
    'モデルの作成・選定のテンプレート: データセットの入力の種類で決まります (表なら mlp)',
  )
  await expect(card.getByText(/に置き換えて渡します/)).toContainText('wape')

  // 書き出すダイアログの見直すところにも同じ文が出て, 書き出すと README と config に名前が残る
  const button = page.getByRole('button', { name: '学習のプロジェクトを書き出す' })
  await expect(button).toBeEnabled()
  await button.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(/見直すところが \d+ 件あります/)
  await expect(dialog).toContainText('その他の指標 wape は書き出す学習のスクリプトが記録しないので')
  const target = `${process.cwd()}/e2e/.work/other-metric-project`
  await dialog.getByLabel('書き出すフォルダ (無ければ作る)').fill(target)
  await dialog.getByRole('button', { name: '書き出す' }).click()
  await expect(dialog.getByRole('status')).toContainText('train.py')
  const readme = readFileSync(`${target}/README.md`, 'utf8')
  expect(readme).toContain('## その他の指標')
  expect(readme).toContain('`wape` (小さいほど良い)')
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('monitor: valid/mae')
  expect(config).toContain('その他の指標 wape (小さいほど良い) は記録しないので')
})

test('バージョン 1 のファイルを開くと今のバージョンに移して描き, 保存すると今のバージョンで書く', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('古いバージョン')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '古いバージョン' })).toBeVisible()

  // 古い ML-Quest のアプリが書いたバージョン 1 のファイルにする
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const file = `${process.cwd()}/e2e/.work/home/problems/${id}/problem.yaml`
  writeFileSync(
    file,
    'format_version: 1\nname: 古いバージョン\nml: {use: true, task: regression, target: sales}\n',
  )
  await page.reload()
  await expect(page.getByRole('note')).toContainText('バージョン 1 のファイルを、今のバージョン')
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await unfold(page)
  await expect(
    page
      .getByRole('radiogroup', { name: questionTitle('ml.parts.0.task') })
      .getByLabel(startsWith(choiceLabel('ml.parts.0.task', 'regression'))),
  ).toBeChecked()

  // 答えを保存すると今のバージョン (3) で書く
  await write(page, questionTitle('ml.parts.0.what'), '売れる数')
  await expect(page.getByRole('note')).toHaveCount(0)
  expect(readFileSync(file, 'utf-8')).toContain('format_version: 3')
})

test('方策をシミュレータで学ぶと, 準備のカードと方策の守りが出て, 最良を選ぶ指標に報酬が出る', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()
  const prepare = page.getByRole('region', { name: /学習・評価の段階の準備/ })
  await expect(prepare).toHaveCount(0)

  // 効果の見積もりで, シミュレータ (MuJoCo) で試して集める. 答えの途中からカードが出る
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  // 型の欄が描かれてから, 型が閉じた問いを開く (描く前に探すと開き損ねるため)
  await expect(page.getByRole('button', { name: '答えを直す', exact: true })).toBeVisible()
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'effect')),
  )
  await choose(page, questionTitle('ml.parts.0.autonomous'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.collect'),
    startsWith(choiceLabel('ml.parts.0.collect', 'simulator')),
  )
  // 準備のカードは詳しく見る欄の中
  await openFold(page, '詳しく見る')
  await expect(prepare).toContainText('強化学習')
  await choose(
    page,
    questionTitle('ml.parts.0.simulator'),
    startsWith(choiceLabel('ml.parts.0.simulator', 'mujoco')),
  )
  await expect(prepare.getByRole('listitem')).toHaveCount(2)
  await expect(prepare).toContainText(choiceLabel('ml.parts.0.simulator', 'mujoco'))
  await expect(prepare).toContainText('このまま続けられます')
  // 環境の登録名は任意. 画面で答えて保存する (MuJoCo の環境もここで名前を答える)
  await write(page, questionTitle('ml.parts.0.env_id'), 'Hopper-v5')
  // 準備のカードは何も止めない (問いに答え続けられる)
  await expect(page.getByRole('button', { name: '次の節' })).toBeEnabled()

  // 残りの役割の答えと守りは API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const part = 'ml.parts.0'
  const answers: [string, unknown][] = [
    ['unit', 'row'],
    ['output', 'effect'],
    ['target.source', 'intervention'],
    ['method', 'scratch'],
    ['what', '試しの出力'],
    ['baseline', '今のやり方'],
    ['evaluation.metric', 'loss'],
    // 行動の範囲と止める条件は名前と数の並び
    [
      'policy.action_limits',
      '# 各関節の速さは毎秒 0.5 rad まで\n行動の下限: -0.5, -0.5\n行動の上限: 0.5, 0.5',
    ],
    ['policy.stop', '# 腕の先が台の上 0 から 0.3 m を出たら\n観測の上限: , 0.3'],
    ['policy.approver', '設備の責任者'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: `${part}.${key}`, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 外れたときの動きは画面で選ぶ (7 の節)
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^7\b/ })
    .click()
  await choose(
    page,
    questionTitle('ml.parts.0.policy.fallback'),
    startsWith(choiceLabel('ml.parts.0.policy.fallback', 'handover')),
  )
  // 安全の違反の信号と承認する人は名前で答えるので 1 行の欄
  const signal = page.getByRole('textbox', {
    name: questionTitle('ml.parts.0.policy.safety_key'),
    exact: true,
  })
  expect(await signal.evaluate((node) => node.tagName)).toBe('INPUT')
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^10\b/ })
    .click()
  const approver = page.getByRole('textbox', {
    name: questionTitle('ml.parts.0.policy.approver'),
    exact: true,
  })
  await expect(approver).toHaveValue('設備の責任者')
  expect(await approver.evaluate((node) => node.tagName)).toBe('INPUT')
  await expectOnlyNotice(page, EFFECT_NOTICE)

  // 後ろの段階に渡す値に, 要る機能と方策の守り, 人が決めることが出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('方策の安全上の制約')
  await expect(card).toContainText('各関節の速さは毎秒 0.5 rad まで')
  await expect(card).toContainText('行動の上限: 0.5, 0.5')
  await expect(card).toContainText('外れたときの動き: 元の制御')
  await expect(card).toContainText('安全の違反の信号: cost')
  await expect(card).toContainText('人 (設備の責任者) が決めます')
  await expect(card).toContainText('実機で動かすのはツールの外')
  await expect(card).toContainText('学習・評価の段階に必要な機能')

  // 答えた環境の登録名は受け渡しの方策と保存したファイルに入る (骨組みはそこから読む)
  await expect(card).toContainText('方策を学ぶ環境 (学習、評価)')
  await expect(card).toContainText('Gymnasium の Hopper-v5')
  const saved = await (await page.request.get(`/api/problems/${id}`)).json()
  expect(saved.handoff.policy.env_id).toBe('Hopper-v5')
  const file = await (await page.request.get(`/api/problems/${id}/download`)).text()
  expect(file).toContain('env_id: Hopper-v5')

  // 書き出した骨組みは, config の env.id にその登録名を書き, 自作の環境のテンプレートは書かない
  const named = await exportProject(page, 'policy-named', [
    'Gymnasium の Hopper-v5 (config の env.id)',
    'config の guards に',
    '観測と行動の空間に合わせた',
    'policy/ に安全上の制約と一緒に',
    '安全上の制約をかけたまま環境で',
    'この記録から場所を読みます。モデルの定義は',
  ])
  expect(readFileSync(`${named}/configs/default/train.yaml`, 'utf8')).toContain('id: "Hopper-v5"')
  expect(existsSync(`${named}/env.py`)).toBe(false)
  // 方策で loss を選んだ設定もそのまま開いて書き出せ, 監視は valid/loss を小さく
  const lossConfig = readFileSync(`${named}/configs/default/train.yaml`, 'utf8')
  expect(lossConfig).toMatch(/^ {2}monitor: valid\/loss$/m)
  expect(lossConfig).toMatch(/^ {2}mode: min$/m)

  // 方策の最良を選ぶ指標は報酬が先頭に出て, 選ぶと監視が valid/reward を大きく
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^8\b/ })
    .click()
  const metric = page.getByRole('radiogroup', {
    name: questionTitle('ml.parts.0.evaluation.metric'),
    exact: true,
  })
  await expect(metric.getByRole('radio').first()).toHaveAttribute('value', 'reward')
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'reward')),
  )
  await expectOnlyNotice(page, EFFECT_NOTICE)
  const reward = await exportProject(page, 'policy-reward')
  const rewardConfig = readFileSync(`${reward}/configs/default/train.yaml`, 'utf8')
  expect(rewardConfig).toMatch(/^ {2}monitor: valid\/reward$/m)
  expect(rewardConfig).toMatch(/^ {2}mode: max$/m)

  // 空に戻すと, 骨組みに自作の環境のテンプレートを書き出すことを案内する
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await write(page, questionTitle('ml.parts.0.env_id'), '')
  await expect(card).toContainText('自作の環境 (環境の登録名は答えていません)')
  await expect(card).toContainText(
    'テンプレートには自作の環境のテンプレート (env.py) を書き出します',
  )

  // カードの問いへのリンクで, 1 行の登録名の欄に移る
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^7\b/ })
    .click()
  await card.getByRole('button', { name: `5 の「${questionTitle('ml.parts.0.env_id')}」` }).click()
  const envBox = page.getByRole('textbox', {
    name: questionTitle('ml.parts.0.env_id'),
    exact: true,
  })
  await expect(envBox).toBeFocused()
  expect(await envBox.evaluate((node) => node.tagName)).toBe('INPUT')

  // 書き出した骨組みは, env.id が null で, 自作の環境のテンプレート env.py を持つ
  const own = await exportProject(page, 'policy-own', [
    '自作の環境のテンプレート env.py (ProjectEnv)',
  ])
  expect(readFileSync(`${own}/configs/default/train.yaml`, 'utf8')).toMatch(/^ {2}id: null$/m)
  expect(readFileSync(`${own}/env.py`, 'utf8')).toContain('class ProjectEnv')

  // 集め方を今ある記録にすると, カードと環境の登録名の問いは消える
  await choose(
    page,
    questionTitle('ml.parts.0.collect'),
    startsWith(choiceLabel('ml.parts.0.collect', 'log')),
  )
  await expect(prepare).toHaveCount(0)
  await expect(
    page.getByRole('textbox', { name: questionTitle('ml.parts.0.env_id'), exact: true }),
  ).toHaveCount(0)
  await expect(card).not.toContainText('方策を学ぶ環境')

  // 方策でないと答えると報酬は選択肢から外れ, 選んである報酬は合わないと出る
  await choose(page, questionTitle('ml.parts.0.autonomous'), 'いいえ')
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^8\b/ })
    .click()
  await expect(
    metric.getByLabel(startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'reward'))),
  ).toHaveCount(0)
  await expect(page.getByRole('list', { name: '確認', exact: true })).toContainText(
    /報酬の和の平均.*合いません/,
  )
})

test('作るで画像と答えると, 画像の生成の骨組みを書き出し, 次にすることが生成の手順になる', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()

  // 役割と正解の種類, 出力の形, 指標を API で答える (条件の無い画像の生成)
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['role', 'generate'],
    ['target.kind', 'image'],
    ['output', 'image'],
    ['evaluation.metric', 'loss'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: `ml.parts.0.${key}`, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 後ろの段階に渡す値は, 画像と表の生成では分割を渡すと書く
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText(
    /画像と表の生成、クラスタリング: 分割\s*ランキング: 分割と反応の時刻の列/,
  )

  await page.getByRole('button', { name: '学習のプロジェクトを書き出す' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel(/^実験の名前/)).toHaveAccessibleName(/省略すると image_generate/)
  await dialog
    .getByLabel('書き出すフォルダ (無ければ作る)')
    .fill(`${process.cwd()}/e2e/.work/generate`)
  await dialog.getByRole('button', { name: '書き出す' }).click()
  const status = dialog.getByRole('status')
  await expect(status).toContainText('train.py')
  await expect(status).toContainText('目的変数の無いレシピ')
  await expect(status).toContainText('件数と種で画像を作る推論パッケージ')
  await expect(status).toContainText('データセットは')
  await expect(status).not.toContainText('意思決定')
  const readme = readFileSync(`${process.cwd()}/e2e/.work/generate/README.md`, 'utf8')
  expect(readme).toContain('拡散のモデルを学ぶ')
})

test('作るで表と画面で答え, 表を入れると, 列ごとの分布の近さを選べて表の生成の骨組みを書き出す', async ({
  page,
}) => {
  // 数の列と種類の列の表
  const rows = ['age,income,city']
  for (let index = 0; index < 60; index++)
    rows.push(`${20 + (index % 40)},${300 + ((index * 7) % 50) * 10},${'abc'[index % 3]}`)
  const file = `${process.cwd()}/e2e/.work/customers.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('似た表')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '似た表' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '営業の係'],
    ['issue.pain', '顧客の表を外に出せない'],
    ['issue.current', '手で作った表で試す'],
    ['issue.kpi.name', '試しの準備の日数'],
    ['issue.kpi.unit', '日'],
    ['issue.kpi.better', 'lower'],
    ['decomposition', [{ cause: '本物の表を使えない', lever: '似た表を作る', ml: true }]],
    ['action.who', '営業の係'],
    ['action.when', '試しの前'],
    ['action.what', '作った表で試す'],
    ['verification.success', '準備の日数が半分'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, 生成で正解の種類を表と画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'generate')),
  )
  await choose(page, questionTitle('ml.parts.0.unit'), /^行/)
  await choose(page, questionTitle('ml.parts.0.output'), /^表 \(合成のデータ\)/)
  await choose(
    page,
    questionTitle('ml.parts.0.target.source'),
    startsWith(choiceLabel('ml.parts.0.target.source', 'self')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await choose(page, questionTitle('ml.parts.0.target.kind'), /^表 \(合成のデータ\)/)
  await write(page, questionTitle('ml.parts.0.what'), '顧客の表に似た行')
  await write(page, questionTitle('ml.parts.0.baseline'), '手で作る')

  // 手元のデータに表を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('60 行、3 列')).toBeVisible({ timeout: 20_000 })

  // 8 の節の指標の候補に列ごとの分布の近さが言葉と向きの付いた名前で出て, 画像の FID は出ない
  await nav.getByRole('button', { name: /^8\b/ }).click()
  const metric = page.getByRole('radiogroup', {
    name: questionTitle('ml.parts.0.evaluation.metric'),
    exact: true,
  })
  await expect(
    metric.getByLabel(contains(choiceLabel('ml.parts.0.evaluation.metric', 'column_distance'))),
  ).toBeVisible()
  await expect(metric).toContainText(/列ごとの分布の近さ.*小さいほど良い/)
  await expect(
    metric.getByLabel(contains(choiceLabel('ml.parts.0.evaluation.metric', 'fid'))),
  ).toHaveCount(0)
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    contains(choiceLabel('ml.parts.0.evaluation.metric', 'column_distance')),
  )

  // 確認に直すところ (食い違い) が無い
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()
  await expect(page.locator('#export-reason')).toHaveCount(0)

  // 後ろの段階に渡す値に, 表の生成のテンプレートと, 分布の近さを小さく見る監視が出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('正解の種類: 表')
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(
    /モデルの作成・選定のテンプレート:\s*diffusion_denoiser\s*\(モデルの作成・選定の段階で開ける例\)/,
  )
  await expect(card.getByText(/監視する指標/)).toHaveText(
    /監視する指標\s*valid\/column_distance\s*\(作った表と本物の表の列ごとの分布の近さ\)/,
  )
  await expect(card.getByText(/監視の向き/)).toHaveText(/監視の向き\s*min\s*\(小さいほど良い\)/)
  await expect(card).toContainText(
    /画像と表の生成、クラスタリング: 分割\s*ランキング: 分割と反応の時刻の列/,
  )

  // 書き出すと, 表の生成の手順と, 入れた表のコピーができる
  const target = `${process.cwd()}/e2e/.work/table-project`
  await exportProject(page, 'table-project', [
    'データの分析の段階で表を読み',
    'diffusion_denoiser',
    '行の数と種で表を作る推論パッケージ',
    'データセットは',
  ])
  for (const file of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/customers.csv'])
    expect(existsSync(`${target}/${file}`), file).toBe(true)
  expect(readFileSync(`${target}/README.md`, 'utf8')).toContain('元の表に似た行を作る')
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/column_distance')
})

test('並べると画面で答え, 反応の表を入れると, 列と件数を選べて並べるの骨組みを書き出す', async ({
  page,
}) => {
  // ユーザー, 品物, 時刻, 反応の強さの列の反応の表
  const rows = ['member,item_id,ts,qty']
  for (let index = 0; index < 200; index++)
    rows.push(`m${index % 7},i${index % 11},${index},${index % 3}`)
  const file = `${process.cwd()}/e2e/.work/reactions.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('勧める品')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '勧める品' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '売り場の係'],
    ['issue.pain', '会員に勧める品が合わない'],
    ['issue.current', '人気順に並べる'],
    ['issue.kpi.name', '勧めた品の売上'],
    ['issue.kpi.unit', '円 / 月'],
    ['issue.kpi.better', 'higher'],
    ['decomposition', [{ cause: '好みが会員ごとに違う', lever: '会員ごとに並べる', ml: true }]],
    ['action.who', '売り場の係'],
    ['action.when', '毎朝'],
    ['action.what', '会員ごとに勧める品を並べる'],
    ['verification.success', '売上が 1 割増える'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, ランキングで出力の形を順位と画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'rank')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.unit'),
    startsWith(choiceLabel('ml.parts.0.unit', 'query')),
  )
  await choose(page, questionTitle('ml.parts.0.output'), /^順位/)
  await choose(page, questionTitle('ml.parts.0.target.source'), /^行動の結果/)
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await write(page, questionTitle('ml.parts.0.what'), '会員ごとに勧める品')
  await write(page, questionTitle('ml.parts.0.baseline'), '人気順')
  // 列の予測の問いは出ない
  await expect(
    page.getByText(questionTitle('ml.parts.0.target.column'), { exact: true }),
  ).toHaveCount(0)

  // 手元のデータに反応の表を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('200 行、4 列')).toBeVisible({ timeout: 20_000 })

  // 列の問い 4 つは入れた表の列から選び, 件数は数で書く
  for (const [title, column] of [
    [questionTitle('ml.parts.0.rank.user'), 'member'],
    [questionTitle('ml.parts.0.rank.item'), 'item_id'],
    [questionTitle('ml.parts.0.rank.time'), 'ts'],
    [questionTitle('ml.parts.0.rank.reaction'), 'qty'],
  ]) {
    await page.getByLabel(title, { exact: true }).selectOption(column)
    await expect(page.getByText(`「${title}」を保存しました`)).toBeVisible()
  }
  await write(page, questionTitle('ml.parts.0.rank.k'), '10')

  // 8 の節で NDCG を選ぶ
  await nav.getByRole('button', { name: /^8\b/ }).click()
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'ndcg')),
  )

  // 確認に直すところが無く, 書き出せる
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 後ろの段階に渡す値に, 並べる件数と列の役割, 時刻の順の分割, 2 塔のテンプレートが出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('役割: ランキング')
  await expect(card).toContainText('ユーザーごとに上位 10 件を並べる')
  await expect(card.getByText(/^ユーザーの列/)).toHaveText(
    /ユーザーの列\s*member\s*\(ユーザーごとにアイテムを並べる\)/,
  )
  await expect(card.getByText(/^反応の時刻の列/)).toHaveText(
    /反応の時刻の列\s*ts\s*\(古い反応で学び、新しい反応で確認する\)/,
  )
  await expect(card.getByText(/分割は時刻の順/)).toBeVisible()
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(/two_tower_retrieval/)
  await expect(card.getByText(/監視する指標/)).toHaveText(/監視する指標\s*valid\/ndcg\s*\(NDCG\)/)

  // 書き出すと, ランキングの手順と, 入れた表のコピーができる
  const target = await exportProject(page, 'rank-project', [
    '反応の表 (1 行が 1 つの反応',
    'two_tower_retrieval',
    'Recall@K と NDCG',
  ])
  for (const name of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/reactions.csv'])
    expect(existsSync(`${target}/${name}`), name).toBe(true)
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/ndcg')
  expect(config).toContain('item_id_rank')
})

test('まとめると画面で答え, 表を入れると, 群の列と数と数え方を選べてまとめるの骨組みを書き出す', async ({
  page,
}) => {
  // 使う額, 来た回数, 地域の違う 3 つの群の顧客の表
  const rows = ['customer,spend,visits,region']
  for (let index = 0; index < 240; index++)
    rows.push(
      `c${index},${(index % 3) * 100 + (index % 7)},${(index % 3) * 5 + (index % 2)},${['east', 'west', 'north'][index % 3]}`,
    )
  const file = `${process.cwd()}/e2e/.work/customers.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('顧客の群')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '顧客の群' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '売り場の係'],
    ['issue.pain', '顧客への案内が一律で響かない'],
    ['issue.current', '使う額で 3 段に分けて案内する'],
    ['issue.kpi.name', '案内からの売上'],
    ['issue.kpi.unit', '円 / 月'],
    ['issue.kpi.better', 'higher'],
    ['decomposition', [{ cause: '顧客の使い方が違う', lever: '群ごとに案内を変える', ml: true }]],
    ['action.who', '売り場の係'],
    ['action.when', '月の初め'],
    ['action.what', '群ごとに案内を変える'],
    ['verification.success', '群ごとの案内で売上が 1 割増える'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, クラスタリングで出力の形を群と画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'group')),
  )
  await choose(page, questionTitle('ml.parts.0.unit'), /^行/)
  await choose(page, questionTitle('ml.parts.0.output'), /^グループ/)
  await choose(page, questionTitle('ml.parts.0.target.source'), /^無い$/)
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await write(page, questionTitle('ml.parts.0.what'), '顧客の群')
  await write(page, questionTitle('ml.parts.0.baseline'), '使う額で 3 段に分ける')
  // 列の予測の問いは出ない
  await expect(
    page.getByText(questionTitle('ml.parts.0.target.column'), { exact: true }),
  ).toHaveCount(0)

  // 手元のデータに顧客の表を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('240 行、4 列')).toBeVisible({ timeout: 20_000 })

  // 群を作る列は入れた表の列から選び, 行を見分ける列, 群の数, 数え方を答える
  const columns = page.getByRole('group', {
    name: questionTitle('ml.parts.0.group.columns'),
    exact: true,
  })
  for (const column of ['spend', 'visits', 'region']) {
    // 答えは保存した値から描くので, 押した後に保存を待つ
    await columns.getByLabel(column, { exact: true }).click()
    await expect(columns.getByLabel(column, { exact: true })).toBeChecked()
  }
  await page
    .getByLabel(questionTitle('ml.parts.0.group.id'), { exact: true })
    .selectOption('customer')
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.group.id')}」を保存しました`),
  ).toBeVisible()
  await write(page, questionTitle('ml.parts.0.group.k'), '3')
  await choose(
    page,
    questionTitle('ml.parts.0.group.stability'),
    startsWith(choiceLabel('ml.parts.0.group.stability', 'sample')),
  )

  // 8 の節でシルエット係数を選ぶ
  await nav.getByRole('button', { name: /^8\b/ }).click()
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'silhouette')),
  )

  // クラスタリングでは守る指標の問いが出ない (2 の節にも, 7 の数える量にも)
  await nav.getByRole('button', { name: /^2\b/ }).click()
  await expect(page.getByText(questionTitle('issue.kpi.name'), { exact: true })).toBeVisible()
  await expect(page.getByText(contains(questionTitle('issue.guard.name')))).toHaveCount(0)
  await nav.getByRole('button', { name: /^7\b/ }).click()
  await expect(page.getByText(contains(questionTitle('issue.guard.counted')))).toHaveCount(0)

  // 確認に直すところが無く, 書き出せる
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 後ろの段階に渡す値に, 群の数と列, 数え方の言葉, 評価, 無作為の分割, テンプレートが出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('役割: クラスタリング')
  await expect(card).toContainText('3 つのグループに分ける')
  await expect(card.getByText(/^グループ分けに使う列/)).toHaveText(
    /グループ分けに使う列\s*spend\s*visits\s*region/,
  )
  await expect(card.getByText(/^行を見分ける列/)).toHaveText(/行を見分ける列\s*customer/)
  await expect(card.getByText(/グループの安定性の測り方/)).toHaveText(
    'グループの安定性の測り方: 標本を変えて作り直す (行の 8 割を引き直す)',
  )
  await expect(card.getByText(/^評価は、グループの安定性/)).toContainText('グループの要約')
  await expect(card.getByText(/分割は無作為/)).toBeVisible()
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(/contrastive_encoder/)
  await expect(card.getByText(/監視する指標/)).toHaveText(
    /監視する指標\s*valid\/silhouette\s*\(シルエット係数\)/,
  )
  await expect(card.getByText(/ガードレール指標を問いません/)).toBeVisible()
  await expect(card).not.toContainText(/ガードレール指標:/)
  // 数え方の値の名前は出さない
  await expect(card).not.toContainText(/\bsample\b/)

  // 書き出すと, クラスタリングの手順と, 入れた表のコピーができる
  const target = await exportProject(page, 'group-project', [
    'グループ分けする表 (1 行が 1 つの対象',
    'contrastive_encoder',
    'グループの要約',
  ])
  for (const name of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/customers.csv'])
    expect(existsSync(`${target}/${name}`), name).toBe(true)
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/silhouette')
  expect(config).toContain('group_3')
  expect(config).toMatch(/stability: "?sample"?/)
})

test('異常の検知と画面で答え, センサの表を入れると, 列と度合いと件数の上限を選べて異常の検知の骨組みを書き出す', async ({
  page,
}) => {
  // 正常の行が多く, 異常の行にだけ目印のあるセンサの表
  const rows = ['reading_id,temp,vibration,is_anomaly']
  for (let index = 0; index < 200; index++)
    rows.push(`r${index},${20 + (index % 5)},${(index % 7) / 10},${index % 40 === 0 ? 1 : ''}`)
  const file = `${process.cwd()}/e2e/.work/sensors.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('機械の異常')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '機械の異常' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '保全の係'],
    ['issue.pain', '機械の故障の兆しを見逃す'],
    ['issue.current', '決まった値を超えたら点検する'],
    ['issue.kpi.name', '見逃した故障'],
    ['issue.kpi.unit', '件 / 月'],
    ['issue.kpi.better', 'lower'],
    [
      'decomposition',
      [{ cause: '兆しが値の組み合わせに出る', lever: '度合いの高い順に点検する', ml: true }],
    ],
    ['action.who', '保全の係'],
    ['action.when', '毎朝'],
    ['action.what', '点検する機械'],
    ['verification.success', '見逃した故障が半分になる'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, 予測で正解の種類を異常, 正解は少しと画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'predict')),
  )
  await choose(page, questionTitle('ml.parts.0.unit'), /^行/)
  await choose(page, questionTitle('ml.parts.0.output'), /^値$/)
  await choose(
    page,
    questionTitle('ml.parts.0.target.source'),
    startsWith(choiceLabel('ml.parts.0.target.source', 'few')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.target.kind'),
    startsWith(choiceLabel('ml.parts.0.target.kind', 'anomaly')),
  )
  await write(page, questionTitle('ml.parts.0.what'), '機械の異常の度合い')
  await write(page, questionTitle('ml.parts.0.baseline'), '決まった値を超えたら点検する')
  // 列の予測の問いは出ない
  await expect(
    page.getByText(questionTitle('ml.parts.0.target.column'), { exact: true }),
  ).toHaveCount(0)

  // 手元のデータにセンサの表を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('200 行、4 列')).toBeVisible({ timeout: 20_000 })

  // 正解の列, 行の id の列, 度合いに使う列, 度合いの決め方を答える
  await page
    .getByLabel(questionTitle('ml.parts.0.anomaly.label'), { exact: true })
    .selectOption('is_anomaly')
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.anomaly.label')}」を保存しました`),
  ).toBeVisible()
  await page
    .getByLabel(questionTitle('ml.parts.0.anomaly.id'), { exact: true })
    .selectOption('reading_id')
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.anomaly.id')}」を保存しました`),
  ).toBeVisible()
  const columns = page.getByRole('group', {
    name: questionTitle('ml.parts.0.anomaly.columns'),
    exact: true,
  })
  for (const column of ['temp', 'vibration']) {
    await columns.getByLabel(column, { exact: true }).click()
    await expect(columns.getByLabel(column, { exact: true })).toBeChecked()
  }
  await choose(
    page,
    questionTitle('ml.parts.0.anomaly.score'),
    startsWith(choiceLabel('ml.parts.0.anomaly.score', 'autoencoder')),
  )

  // 7 の節で人が確かめる件数の上限を答え, 損得の問いは出ない
  await nav.getByRole('button', { name: /^7\b/ }).click()
  await write(page, questionTitle('ml.parts.0.anomaly.capacity'), '5')
  await expect(page.getByText(questionTitle('action.decision'), { exact: true })).toHaveCount(0)

  // 8 の節で PR-AUC を選ぶ
  await nav.getByRole('button', { name: /^8\b/ }).click()
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'average_precision')),
  )

  // 確認に直すところが無く, 書き出せる
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 後ろの段階に渡す値に, 列, 度合いの決め方の言葉, 件数の上限, 評価, 振り分けが出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('正解の種類: 異常か正常か')
  await expect(card.getByText(/^異常の正解の列/)).toHaveText(/is_anomaly/)
  await expect(card.getByText(/^異常スコアに使う列/)).toHaveText(/temp\s*vibration/)
  await expect(card.getByText(/異常スコアの決め方:/)).toContainText(
    'オートエンコーダーの再構成誤差',
  )
  await expect(card.getByText(/件数の上限は 5 件/)).toContainText('K は 5')
  await expect(card.getByText(/Precision@K と PR-AUC/)).toBeVisible()
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(/tabular_autoencoder/)
  await expect(card.getByText(/監視する指標/)).toHaveText(/valid\/average_precision\s*\(PR-AUC\)/)
  await expect(card.getByText(/^意思決定:/)).toContainText('振り分ける')
  await expect(card.getByText(/異常スコアの高い順に、件数の上限まで/)).toBeVisible()
  await expect(card).not.toContainText(/目的変数/)

  // 書き出すと, 異常の検知の手順と, 入れた表のコピーができる
  const target = await exportProject(page, 'anomaly-project', [
    '異常の検知の表をデータセットの書き出し先',
    'tabular_autoencoder',
    'Precision@K と PR-AUC',
    '異常スコアを出す推論パッケージ',
  ])
  for (const name of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/sensors.csv'])
    expect(existsSync(`${target}/${name}`), name).toBe(true)
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/average_precision')
  expect(config).toContain('anomaly_autoencoder')

  // 正解が無く距離にすると, 正解の列と指標の問いが消え, 分布と上位の行の要約で見る
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.parts.0.target.source'), /^無い$/)
  await choose(
    page,
    questionTitle('ml.parts.0.anomaly.score'),
    startsWith(choiceLabel('ml.parts.0.anomaly.score', 'distance')),
  )
  await expect(
    page.getByText(questionTitle('ml.parts.0.anomaly.label'), { exact: true }),
  ).toHaveCount(0)
  await expect(card.getByText(/^異常の正解の列/)).toContainText(
    '異常の正解の列: - (全ての行を正常と見なす)',
  )
  await expect(card.getByText(/異常スコアの分布と上位 K 行の要約/)).toBeVisible()
  await expect(card.getByText(/モデルは作りません/)).toBeVisible()
  await expect(card.getByText(/監視する指標/)).toHaveCount(0)
})

test('効果を見積もるで今ある記録からと画面で答え, クーポンの記録を入れると, 列と K と配る数の上限を選べて効果の見積もりの骨組みを書き出す', async ({
  page,
}) => {
  // クーポンを無作為に配った記録 (来店の回数の多い顧客ほど配ると買う)
  const rows = ['customer_id,age,visits,coupon,purchased,used']
  for (let index = 0; index < 240; index++) {
    const coupon = index % 2
    const visits = index % 9
    const purchased = (index * 7) % 10 < 3 + Math.floor((coupon * visits) / 3) ? 1 : 0
    rows.push(`c${index},${20 + (index % 40)},${visits},${coupon},${purchased},${coupon}`)
  }
  const file = `${process.cwd()}/e2e/.work/coupons.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('クーポンの配り先')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'クーポンの配り先' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '販促の係'],
    ['issue.pain', '配っても買わない顧客にクーポンの費用がかかる'],
    ['issue.current', '全員に配る'],
    ['issue.kpi.name', 'クーポンで増えた売上'],
    ['issue.kpi.unit', '円 / 月'],
    ['issue.kpi.better', 'higher'],
    [
      'decomposition',
      [{ cause: '配ると買う顧客が限られる', lever: '効果の大きい顧客から配る', ml: true }],
    ],
    ['action.who', '販促の係'],
    ['action.when', '月の初め'],
    ['action.what', 'クーポンを配る顧客'],
    ['verification.success', 'クーポンで増えた売上が 2 割増える'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, 効果の見積もりで方策でなく, 今ある記録から集めると画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'effect')),
  )
  await choose(page, questionTitle('ml.parts.0.unit'), /^行/)
  await choose(
    page,
    questionTitle('ml.parts.0.output'),
    startsWith(choiceLabel('ml.parts.0.output', 'effect')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.target.source'),
    startsWith(choiceLabel('ml.parts.0.target.source', 'intervention')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await write(page, questionTitle('ml.parts.0.what'), 'クーポンで買う確率がどれだけ上がるか')
  await choose(page, questionTitle('ml.parts.0.autonomous'), 'いいえ')
  await choose(
    page,
    questionTitle('ml.parts.0.collect'),
    startsWith(choiceLabel('ml.parts.0.collect', 'log')),
  )
  await write(page, questionTitle('ml.parts.0.baseline'), '全員に配る')
  // 列の予測の問いは出ない
  await expect(
    page.getByText(questionTitle('ml.parts.0.target.column'), { exact: true }),
  ).toHaveCount(0)

  // 手元のデータにクーポンの記録を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('240 行、6 列')).toBeVisible({ timeout: 20_000 })

  // 処置の列, 結果の列と種類, 行の id の列, 見積もりに使う列を答える
  await page
    .getByLabel(questionTitle('ml.parts.0.uplift.treatment'), { exact: true })
    .selectOption('coupon')
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.uplift.treatment')}」を保存しました`),
  ).toBeVisible()
  await page
    .getByLabel(questionTitle('ml.parts.0.uplift.outcome'), { exact: true })
    .selectOption('purchased')
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.uplift.outcome')}」を保存しました`),
  ).toBeVisible()
  await choose(
    page,
    questionTitle('ml.parts.0.uplift.outcome_kind'),
    startsWith(choiceLabel('ml.parts.0.uplift.outcome_kind', 'binary')),
  )
  await page
    .getByLabel(questionTitle('ml.parts.0.anomaly.id'), { exact: true })
    .selectOption('customer_id')
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.anomaly.id')}」を保存しました`),
  ).toBeVisible()
  const columns = page.getByRole('group', {
    name: questionTitle('ml.parts.0.uplift.columns'),
    exact: true,
  })
  for (const column of ['age', 'visits']) {
    await columns.getByLabel(column, { exact: true }).click()
    await expect(columns.getByLabel(column, { exact: true })).toBeChecked()
  }

  // 7 の節で, 効果の上位から配る判断と配る数の上限を答える (値を決める手伝いは出ない)
  await nav.getByRole('button', { name: /^7\b/ }).click()
  await page.getByLabel(questionTitle('action.decision'), { exact: true }).selectOption('treat')
  await page.getByLabel('配る数の上限 (ガードレール指標。1 以上の整数)', { exact: true }).fill('50')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(
    page.getByText(`「${questionTitle('action.decision')}」を保存しました`),
  ).toBeVisible()
  await expect(page.getByRole('button', { name: /値を決める手伝い/ })).toHaveCount(0)

  // 8 の節で Qini 係数と, 評価の上位の割合 K を答える
  await nav.getByRole('button', { name: /^8\b/ }).click()
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'qini')),
  )
  await write(page, questionTitle('ml.parts.0.uplift.k'), '0.3')

  // 確認に直すところが無く, 書き出せる
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 後ろの段階に渡す値に, 列, 効果の意味, K と配る数の上限, 評価, 配る判断が出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('役割: 効果を見積もる')
  await expect(card.getByText(/^処置の列/)).toHaveText(/coupon/)
  await expect(card.getByText(/^結果の列/)).toHaveText(/purchased\s*\(起きたか\)/)
  await expect(card.getByText(/^見積もりに使う列/)).toHaveText(/age\s*visits/)
  await expect(card.getByText(/^除く列/)).toHaveText(/used/)
  await expect(card.getByText(/分割は層化/)).toBeVisible()
  await expect(card.getByText(/^効果は処置したとき/)).toContainText('確率の差')
  await expect(card.getByText(/見るか\) は 0\.3/)).toContainText('配る数の上限は 50')
  await expect(card.getByText(/顧客ごとの正解の効果は見えません/)).toContainText(
    '上位 K 割の効果の差',
  )
  await expect(card.getByText(/顧客ごとの正解の効果は見えません/)).toContainText('Qini 曲線')
  await expect(card.getByText(/顧客ごとの正解の効果は見えません/)).toContainText('Qini 係数')
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(/tabular_uplift/)
  await expect(card.getByText(/監視する指標/)).toHaveText(/valid\/qini/)
  await expect(card.getByText(/^意思決定:/)).toContainText('効果の上位から配る')
  await expect(card.getByText(/効果の高い順に、配る数の上限まで/)).toBeVisible()
  await expect(card).not.toContainText(/目的変数/)

  // 書き出すと, 効果の見積もりの手順と, 入れた表のコピーができる
  const target = await exportProject(page, 'uplift-project', [
    '介入の記録の表をデータセットの書き出し先',
    'tabular_uplift',
    '上位 K 割の効果の差',
    'uplift_estimator.json',
  ])
  for (const name of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/coupons.csv'])
    expect(existsSync(`${target}/${name}`), name).toBe(true)
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/qini')
  expect(config).toContain('purchased_uplift')
  expect(config).toMatch(/^ {2}budget: 50$/m)

  // 幅 390 でも, 節を選ぶ欄と節のカードはページの幅に収まる (長い答えの行で横に広がらない)
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByLabel('節', { exact: true })).toBeVisible()
  type Box = { scrollWidth: number; clientWidth: number }
  const width = (node: Box) => ({ scroll: node.scrollWidth, client: node.clientWidth })
  for (const area of [page.locator('html'), page.locator('main')]) {
    const { scroll, client } = await area.evaluate(width)
    expect(scroll).toBeLessThanOrEqual(client)
  }
})

test('効果を見積もるで今ある記録の値段を変えたと画面で答え, 売れ行きの記録を入れると, 列と値段の候補と上限を選べて価格の最適化の骨組みを書き出す', async ({
  page,
}) => {
  // 試しに値段を上げ下げした売れ行きの記録 (種類ごとに値段の効き方が違う)
  const rows = ['record_id,product_id,category,weekday,price,units,unit_cost,left']
  for (let index = 0; index < 240; index++) {
    const step = (index % 5) - 2
    const category = index % 3
    const units = 20 - (step + 2) * (1 + category)
    rows.push(
      `r${index},p${index % 12},${category},${index % 7},${100 * (1 + step * 0.05)},${units},60,${index % 4}`,
    )
  }
  const file = `${process.cwd()}/e2e/.work/sales.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('商品の値段')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '商品の値段' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '値付けの係'],
    ['issue.pain', '値段を変えたときの売れ行きが分からず, 利益を逃している'],
    ['issue.current', '値段を変えない'],
    ['issue.kpi.name', '粗利'],
    ['issue.kpi.unit', '円 / 月'],
    ['issue.kpi.better', 'higher'],
    [
      'decomposition',
      [{ cause: '値段の効き方が商品ごとに違う', lever: '商品ごとに値段を変える', ml: true }],
    ],
    ['action.who', '値付けの係'],
    ['action.when', '週の初め'],
    ['action.what', '商品ごとの値段'],
    ['verification.success', '粗利が 1 割増える'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, 効果の見積もりで方策でなく, 今ある記録で値段を変えたと画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'effect')),
  )
  await choose(page, questionTitle('ml.parts.0.unit'), /^行/)
  await choose(
    page,
    questionTitle('ml.parts.0.output'),
    startsWith(choiceLabel('ml.parts.0.output', 'effect')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.target.source'),
    startsWith(choiceLabel('ml.parts.0.target.source', 'intervention')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await write(page, questionTitle('ml.parts.0.what'), '値段ごとの売れた数')
  await choose(page, questionTitle('ml.parts.0.autonomous'), 'いいえ')
  await choose(
    page,
    questionTitle('ml.parts.0.collect'),
    startsWith(choiceLabel('ml.parts.0.collect', 'log')),
  )
  await choose(page, questionTitle('ml.parts.0.varied'), /^値段/)
  await write(page, questionTitle('ml.parts.0.baseline'), '今の値段のまま')
  // 効果の見積もりと列の予測の問いは出ない
  await expect(
    page.getByText(questionTitle('ml.parts.0.uplift.treatment'), { exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByText(questionTitle('ml.parts.0.target.column'), { exact: true }),
  ).toHaveCount(0)

  // 手元のデータに売れ行きの記録を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('240 行、8 列')).toBeVisible({ timeout: 20_000 })

  // 値段, 売れた数, 原価, 商品の id, 行の id の列と, 予測に使う列を答える
  for (const [title, column] of [
    [questionTitle('ml.parts.0.price.price'), 'price'],
    [questionTitle('ml.parts.0.price.units'), 'units'],
    [questionTitle('ml.parts.0.price.cost'), 'unit_cost'],
    [questionTitle('ml.parts.0.price.product'), 'product_id'],
    [questionTitle('ml.parts.0.anomaly.id'), 'record_id'],
  ]) {
    await page.getByLabel(title, { exact: true }).selectOption(column)
    await expect(page.getByText(`「${title}」を保存しました`)).toBeVisible()
  }
  const columns = page.getByRole('group', {
    name: questionTitle('ml.parts.0.price.columns'),
    exact: true,
  })
  for (const column of ['category', 'weekday']) {
    await columns.getByLabel(column, { exact: true }).click()
    await expect(columns.getByLabel(column, { exact: true })).toBeChecked()
  }

  // 7 の節で, 利益が最も大きい値段を選ぶ判断と, 値段の候補 (カンマで区切る) と上限を答える
  await nav.getByRole('button', { name: /^7\b/ }).click()
  await page.getByLabel(questionTitle('action.decision'), { exact: true }).selectOption('price')
  await page.getByLabel(/^値段の候補 \(/).fill('-0.1, -0.05, 0, 0.05, 0.1')
  await page.getByLabel(/^値段を変える幅の上限 \(/).fill('0.1')
  // 欄の下の, 割合の小数で書く案内
  await expect(page.getByText('割合は小数で書く（0.1 は 10 %）。')).toBeVisible()
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(
    page.getByText(`「${questionTitle('action.decision')}」を保存しました`),
  ).toBeVisible()
  // 保存した並びはカンマで区切って出て, 書きかけの目印は消える
  await expect(page.getByLabel(/^値段の候補 \(/)).toHaveValue('-0.1, -0.05, 0, 0.05, 0.1')
  await expect(page.getByText('未保存')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /値を決める手伝い/ })).toHaveCount(0)

  // 8 の節で売れた数の MAE を答える (評価の上位の割合は問わない)
  await nav.getByRole('button', { name: /^8\b/ }).click()
  await choose(
    page,
    questionTitle('ml.parts.0.evaluation.metric'),
    startsWith(choiceLabel('ml.parts.0.evaluation.metric', 'mae')),
  )
  await expect(page.getByText(contains(questionTitle('ml.parts.0.uplift.k')))).toHaveCount(0)

  // 確認に直すところが無く, 書き出せる
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 後ろの段階に渡す値に, 列, 今の値段, 候補と上限, 評価, 値段の判断が出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('役割: 効果を見積もる')
  await expect(card.getByText(/^値段の列/)).toHaveText(/price/)
  await expect(card.getByText(/^販売数の列/)).toHaveText(/units/)
  await expect(card.getByText(/^原価の列/)).toHaveText(/unit_cost/)
  await expect(card.getByText(/^商品の id の列/)).toHaveText(/product_id/)
  await expect(card.getByText(/^予測に使う列/)).toHaveText(/category\s*weekday/)
  await expect(card.getByText(/^除く列/)).toHaveText(/left/)
  await expect(card.getByText(/分割は層化/)).toBeVisible()
  await expect(card.getByText(/^今の値段は/)).toContainText('中央値')
  await expect(card.getByText(/^値段の候補 \(/)).toContainText('-10 %, -5 %, 0 %, +5 %, +10 %')
  await expect(card.getByText(/^値段を変える幅の上限 \(/)).toContainText('は 10 %')
  await expect(card.getByText(/弾力性も数えます/)).toBeVisible()
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(/tabular_price/)
  await expect(card.getByText(/監視する指標/)).toHaveText(/valid\/mae/)
  await expect(card.getByText(/^意思決定:/)).toContainText('利益が最も大きい値段を選ぶ')
  await expect(card.getByText(/^意思決定:/)).toContainText('-10 %, -5 %, 0 %, +5 %, +10 %')
  await expect(card.getByText(/^意思決定:/)).toContainText('値段を変える幅の上限: 10 %')
  await expect(card.getByText(/price_estimator\.json/)).toBeVisible()
  await expect(card).not.toContainText(/目的変数/)
  await expect(card).not.toContainText(/処置の列/)

  // 書き出すと, 価格の最適化の手順と, 入れた表のコピーができる
  const target = await exportProject(page, 'price-project', [
    '値段を変えた記録の表をデータセットの書き出し先',
    'tabular_price',
    'price_choices.csv',
    'price_estimator.json',
  ])
  for (const name of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/sales.csv'])
    expect(existsSync(`${target}/${name}`), name).toBe(true)
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/mae')
  expect(config).toContain('units_price')
  expect(config).toMatch(/^ {2}max_change: 0\.1$/m)
})

test('予測するで先の期間の需要と画面で答え, 日ごとの売れた数の記録を入れると, 列と学ぶ水準と発注の判断を選べて需要の予測と発注の骨組みを書き出す', async ({
  page,
}) => {
  // 4 つの商品の 28 日の売れた数の記録 (商品ごとに売れ方が違う)
  const rows = ['record_id,product_id,date,category,units,stock,waste']
  for (let index = 0; index < 4 * 28; index++) {
    const product = index % 4
    const day = String(1 + Math.floor(index / 4)).padStart(2, '0')
    rows.push(
      `r${index},p${product},2026-01-${day},${product % 2},${3 + (index % 5) + product},2,${index % 3}`,
    )
  }
  const file = `${process.cwd()}/e2e/.work/daily.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('商品の発注')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '商品の発注' })).toBeVisible()

  // 役割に依らない節 (1 から 4, 9, 10) は API で答える
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const answers: [string, unknown][] = [
    ['issue.owner', '発注の係'],
    ['issue.pain', '品切れと売れ残りが多く, 利益を逃している'],
    ['issue.current', '前の週と同じ数を発注する'],
    ['issue.kpi.name', '品切れと売れ残りの損'],
    ['issue.kpi.unit', '円 / 週'],
    ['issue.kpi.better', 'lower'],
    [
      'decomposition',
      [{ cause: '売れる数が商品と曜日で違う', lever: '商品ごとに発注の数を変える', ml: true }],
    ],
    ['action.who', '発注の係'],
    ['action.when', '週の初め'],
    ['action.what', '商品ごとの発注の数'],
    ['verification.success', '損が 1 割減る'],
  ]
  for (const [key, value] of answers) {
    const response = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: key, value },
    })
    expect(response.ok()).toBe(true)
  }
  await page.reload()

  // 5 の節で, 予測で正解の種類が先の期間の需要と画面で答える
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^5\b/ }).click()
  await choose(page, questionTitle('ml.use'), 'はい')
  await choose(
    page,
    questionTitle('ml.parts.0.role'),
    startsWith(choiceLabel('ml.parts.0.role', 'predict')),
  )
  await choose(page, questionTitle('ml.parts.0.unit'), /^行/)
  await choose(
    page,
    questionTitle('ml.parts.0.output'),
    startsWith(choiceLabel('ml.parts.0.output', 'distribution')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.target.source'),
    startsWith(choiceLabel('ml.parts.0.target.source', 'column')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.method'),
    startsWith(choiceLabel('ml.parts.0.method', 'scratch')),
  )
  await choose(
    page,
    questionTitle('ml.parts.0.target.kind'),
    startsWith(choiceLabel('ml.parts.0.target.kind', 'demand')),
  )
  await write(page, questionTitle('ml.parts.0.what'), '先の 7 日の売れる数')
  await write(page, questionTitle('ml.parts.0.baseline'), '前の 7 日と同じ数を発注する')
  // 列の予測の問いは出ない
  await expect(
    page.getByText(questionTitle('ml.parts.0.target.column'), { exact: true }),
  ).toHaveCount(0)

  // 手元のデータに日ごとの売れた数の記録を選んで入れる
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText('112 行、7 列')).toBeVisible({ timeout: 20_000 })

  // 商品の id, 日付, 売れた数, 在庫の数, 行の id の列と, 商品の特徴の列を答える
  for (const [title, column] of [
    [questionTitle('ml.parts.0.demand.product'), 'product_id'],
    [questionTitle('ml.parts.0.demand.date'), 'date'],
    [questionTitle('ml.parts.0.demand.units'), 'units'],
    [questionTitle('ml.parts.0.demand.stock'), 'stock'],
    [questionTitle('ml.parts.0.anomaly.id'), 'record_id'],
  ]) {
    await page.getByLabel(title, { exact: true }).selectOption(column)
    await expect(page.getByText(`「${title}」を保存しました`)).toBeVisible()
  }
  const columns = page.getByRole('group', {
    name: questionTitle('ml.parts.0.demand.columns'),
    exact: true,
  })
  await columns.getByLabel('category', { exact: true }).click()
  await expect(columns.getByLabel('category', { exact: true })).toBeChecked()
  await write(page, questionTitle('ml.parts.0.demand.horizon'), '7')

  // 学ぶ水準は数の並びをカンマで区切って書く. 末尾のカンマは ML-Quest のエラーが欄の下に出て,
  // 書いた文は残る. 直すと保存し, 保存した並びもカンマで区切って出す
  const title = questionTitle('ml.parts.0.demand.levels')
  const levels = page.getByRole('textbox', { name: title, exact: true })
  await expect(levels).toHaveAttribute('placeholder', '数をカンマで区切って並べる')
  await confirmText(levels, '0.1,0.9,')
  await expect(page.getByText(/空の要素があります/)).toBeVisible()
  await expect(levels).toHaveValue('0.1,0.9,')
  await write(page, title, '0.1,0.9')
  await expect(levels).toHaveValue('0.1, 0.9')

  // 7 の節で, 損の比で発注の数を決める判断と, 2 つの損と上限を答える
  await nav.getByRole('button', { name: /^7\b/ }).click()
  await page.getByLabel(questionTitle('action.decision'), { exact: true }).selectOption('order')
  await page.getByLabel(/^品切れの損 \(/).fill('3')
  await page.getByLabel(/^売れ残りの損 \(/).fill('1')
  await page.getByLabel(/^発注の数の上限 \(/).fill('60')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(
    page.getByText(`「${questionTitle('action.decision')}」を保存しました`),
  ).toBeVisible()
  await expect(page.getByText('未保存')).toHaveCount(0)
  await expect(page.getByRole('button', { name: /値を決める手伝い/ })).toHaveCount(0)

  // 8 の節で pinball loss を答える
  await nav.getByRole('button', { name: /^8\b/ }).click()
  await chooseValue(page, questionTitle('ml.parts.0.evaluation.metric'), 'loss')

  // 確認に直すところが無く, 書き出せる
  const list = page.getByRole('list', { name: '確認', exact: true })
  await expect(list.getByText('直す', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 後ろの段階に渡す値に, 列, 期間, 水準と τ, 評価, 発注の判断が出る
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card).toContainText('役割: 予測する')
  await expect(card.getByText(/^商品の id の列/)).toHaveText(/product_id/)
  await expect(card.getByText(/^日付の列/)).toHaveText(/date/)
  await expect(card.getByText(/^日ごとの販売数の列/)).toHaveText(/units/)
  await expect(card.getByText(/^在庫の数の列/)).toHaveText(/stock/)
  await expect(card.getByText(/^予測に使う商品の特徴の列/)).toHaveText(/category/)
  await expect(card.getByText(/^除く列/)).toHaveText(/waste/)
  await expect(card.getByText(/分割は時刻の順/)).toBeVisible()
  await expect(card.getByText(/^商品と発注を決める日ごとに/)).toContainText('先の 7 日')
  await expect(card.getByText(/^学ぶ分位点の水準は/)).toContainText('0.1, 0.5, 0.75, 0.9')
  await expect(card.getByText(/^発注に使う水準 τ/)).toContainText('は 0.75')
  await expect(card.getByText(/モデルの作成・選定のテンプレート/)).toHaveText(/tabular_demand/)
  await expect(card.getByText(/^入力は行 x/)).toContainText('大きさ 4')
  await expect(card.getByText(/監視する指標/)).toHaveText(/valid\/loss/)
  await expect(card.getByText(/^意思決定:/)).toContainText('損の比で発注の数を決める')
  await expect(card.getByText(/^意思決定:/)).toContainText('発注の数の上限: 60')
  await expect(card.getByText(/^意思決定:/)).toContainText('水準 τ: 0.75')
  await expect(card.getByText(/demand_estimator\.json/)).toBeVisible()
  await expect(card.getByText(/^発注の数は見積もりです/)).toBeVisible()
  await expect(card).not.toContainText(/目的変数/)

  // 書き出すと, 需要の予測と発注の手順と, 入れた表のコピーができる
  const target = await exportProject(page, 'demand-project', [
    '需要の記録の表 (1 行が商品と発注を決める日',
    // 前処理の手順は ML-EDA の名前 (バックエンドの /api/names から読む)
    '「ラグと移動平均」の手順でずらした列に、曜日は「日時の分解」の手順で列にします',
    'tabular_demand',
    'demand_orders.csv',
    'demand_estimator.json',
  ])
  for (const name of ['train.py', 'README.md', 'configs/default/train.yaml', 'data/daily.csv'])
    expect(existsSync(`${target}/${name}`), name).toBe(true)
  const config = readFileSync(`${target}/configs/default/train.yaml`, 'utf8')
  expect(config).toContain('valid/loss')
  expect(config).toContain('units_demand')
  expect(config).toMatch(/^ {2}max_order: 60$/m)
})

test('守る指標の数える量は 7 の節に意思決定の型に合う選択肢で出て, 受け渡しに言葉で出る', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, CLASSIFICATION_SAMPLE)
  await expect(page.getByRole('heading', { name: CLASSIFICATION_SAMPLE })).toBeVisible()
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^7\b/ }).click()
  // 数える量は流れで問わない任意の問いなので, ② 調整する欄にある
  await openFold(page, '調整する')
  const title = questionTitle('issue.guard.counted')
  const group = page.getByRole('radiogroup', { name: title, exact: true })
  // 選ぶ意思決定の量だけ (量を決める型の量は出ない)
  await expect(
    group.getByLabel(choiceLabel('issue.guard.counted', 'selected'), { exact: true }),
  ).toBeVisible()
  await expect(group.getByLabel(/足りなかった/)).toHaveCount(0)
  await choose(page, title, choiceLabel('issue.guard.counted', 'selected'))
  const card = page.getByRole('region', { name: '後続の段階に渡す値' })
  await openHandoff(page)
  await expect(card.getByText(/バックテストで数える量/)).toHaveText(
    'バックテストで数える量: 選んだ件数',
  )
})

test('意思決定のある問題は 7 の節で行動の言い方, 数え方, 損の単位を書くと保存される', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, CLASSIFICATION_SAMPLE)
  const nav = page.getByRole('navigation', { name: '問いの節' })
  await nav.getByRole('button', { name: /^7\b/ }).click()
  // 行動の言い方, 数え方, 損の単位は流れで問わない任意の問いなので, ② 調整する欄にある
  await openFold(page, '調整する')
  const action = page.getByRole('textbox', { name: contains(questionTitle('action.terms.action')) })
  const unit = page.getByRole('textbox', { name: contains(questionTitle('action.terms.unit')) })
  const lossUnit = page.getByRole('textbox', {
    name: contains(questionTitle('action.terms.loss_unit')),
  })
  // 見本には模範の答えが入っている. 見本と違う値に書き換える
  await expect(lossUnit).toHaveValue('円')
  await confirmText(action, 'に連絡する')
  await expect(
    page.getByText(`「${questionTitle('action.terms.action')}」を保存しました`),
  ).toBeVisible()
  await confirmText(unit, '名')
  await expect(
    page.getByText(`「${questionTitle('action.terms.unit')}」を保存しました`),
  ).toBeVisible()
  await confirmText(lossUnit, '分')
  await expect(
    page.getByText(`「${questionTitle('action.terms.loss_unit')}」を保存しました`),
  ).toBeVisible()
  // 書いた言葉は問題の設定のファイルに残り, 読み直しても欄に出る
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const file = `${process.cwd()}/e2e/.work/home/problems/${id}/problem.yaml`
  expect(readFileSync(file, 'utf-8')).toMatch(
    /terms:\s+action: に連絡する\s+unit: 名\s+loss_unit: 分/,
  )
  await page.reload()
  await nav.getByRole('button', { name: /^7\b/ }).click()
  // 開き直すと ② はたたんだ形に戻るので, 開いてから見る
  await openFold(page, '調整する')
  await expect(action).toHaveValue('に連絡する')
  await expect(unit).toHaveValue('名')
  await expect(lossUnit).toHaveValue('分')
})

test('データの場所が文字でないファイルは, 確認に形のエラーを 1 件だけ出し, 欄から外せる', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('場所が数')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '場所が数' })).toBeVisible()
  page.on('dialog', (dialog) => void dialog.accept())

  // 手で書いて場所を数にしたファイル
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''
  const file = `${process.cwd()}/e2e/.work/home/problems/${id}/problem.yaml`
  writeFileSync(file, 'format_version: 2\nname: 場所が数\ndata: {source: 123, loader: csv}\n')
  await page.reload()
  // ML-Quest の確認とデータの分析が同じエラーを返しても, 1 件だけ出す (文は ML-Quest が
  // 決めるので, API の確認から引く)
  const errorsOf = async (key: string) => {
    const view = await (await page.request.get(`/api/problems/${id}`)).json()
    return (view.findings as { level: string; id: string; message: string }[]).filter(
      (finding) => finding.id === key,
    )
  }
  const errors = await errorsOf('data.source')
  expect(errors.map((finding) => finding.level)).toEqual(['error'])
  const list = page.getByRole('list', { name: '確認', exact: true })
  // まだ答えていない問いは一覧に並べず, 欄の頭に残りの数を出す
  const checks = page.getByRole('region', { name: '確認' })
  const item = list.getByRole('listitem').filter({ hasText: errors[0].message })
  await expect(item).toHaveCount(1)

  // 確認から手元のデータの欄に移ると (機械学習を使うと決める前でも出る), 場所のエラーが出て,
  // 外すと他の確認が戻る
  await item.getByRole('button', { name: /の問いへ/ }).click()
  const field = page.locator('[id="field-data.source"]')
  await expect(field).toContainText('場所が誤っています')
  await expect(field).toContainText(errors[0].message)
  await field.getByRole('button', { name: 'データを外す' }).click()
  await expect(item).toHaveCount(0)
  // 機械学習を使うと決める前なので, 外すと手元のデータの欄は要らない問いに戻る
  await expect(field).toHaveCount(0)
  await expect(checks).toContainText('まだ答えていない問いが')

  // 手元のデータの項目が辞書でない間も, 確認から欄に移って外せる
  writeFileSync(file, 'format_version: 2\nname: 場所が数\ndata: [1, 2]\n')
  await page.reload()
  const shape = await errorsOf('data')
  expect(shape.map((finding) => finding.level)).toEqual(['error'])
  const shapeItem = list.getByRole('listitem').filter({ hasText: shape[0].message })
  await shapeItem.getByRole('button', { name: /の問いへ/ }).click()
  await expect(field).toContainText('場所が誤っています')
  await expect(field).toContainText(shape[0].message)
  await field.getByRole('button', { name: 'データを外す' }).click()
  await expect(shapeItem).toHaveCount(0)
  await expect(field).toHaveCount(0)

  // 数の場所からデータを入れ直しても, 他の確認が戻る
  writeFileSync(file, 'format_version: 2\nname: 場所が数\ndata: {source: 123, loader: csv}\n')
  await page.reload()
  await expect(item).toHaveCount(1)
  const csv = `${process.cwd()}/e2e/.work/sales.csv`
  writeFileSync(csv, 'date,sales\n2024-01-01,1\n2024-01-02,2\n')
  const attached = await page.request.post(`/api/problems/${id}/data`, { data: { path: csv } })
  expect(attached.ok(), await attached.text()).toBe(true)
  await page.reload()
  await expect(item).toHaveCount(0)
  await expect(checks).toContainText('まだ答えていない問いが')
})

// 選べなくなった作り方の答えが残った古い問題も開け, 確認に選び直す文が出て, 済みにはならない
test('選べなくなった作り方の古い問題は, 開くと作り方を選び直すよう伝える', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  const id = new URL(page.url()).pathname.split('/').pop() ?? ''

  // 前に保存した古い問題の設定と同じく, 作り方を「学習済みのモデルをそのまま」にする
  const file = `${process.cwd()}/e2e/.work/home/problems/${id}/problem.yaml`
  const before = readFileSync(file, 'utf-8')
  expect(before).toContain('\n    method: scratch\n')
  writeFileSync(file, before.replace('\n    method: scratch\n', '\n    method: pretrained\n'))
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: FORECAST_SAMPLE })).toBeVisible()
  await expect(page.getByRole('list', { name: '確認', exact: true })).toContainText(
    '作り方の「学習済みのモデルをそのまま」は選べなくなりました。',
  )

  // 問題の設定の段階は済みにせず, 作り方を選び直す
  const progress = await (await page.request.get(`/api/progress?problem=${id}`)).json()
  expect(progress).toMatchObject({
    state: 'none',
    summary:
      '作り方の「学習済みのモデルをそのまま」は選べなくなりました。作り方を選び直すと、後ろの段階へ進めます。',
    next: { label: '作り方を選び直す' },
  })
})

// 学習する画像の分類の問題は, 画像のフォルダを手元のデータに入れ, 学習の骨組みを書き出す
test('図形の写真の仕分けの問題は, 画像のフォルダを入れて書き出す', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, IMAGE_SAMPLE)
  await expect(page.getByRole('heading', { name: IMAGE_SAMPLE })).toBeVisible()

  // 5 の節で, 画像のフォルダを選んで入れる
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(`${process.cwd()}/e2e/.work`)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: 'shapes', exact: true }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
  await expect(page.getByText(/8 件（画像）/)).toBeVisible({ timeout: 20_000 })
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()

  // 最良を選ぶ指標を accuracy にすると, 今のやり方の値の問いの題が指標の名前で問う
  // (8 の節は全て答えてあり畳む問いが無いので, 畳んだ問いを出さずに選ぶ)
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^8\b/ })
    .click()
  const metricTitle = questionTitle('ml.parts.0.evaluation.metric')
  await page
    .getByRole('radiogroup', { name: metricTitle, exact: true })
    .locator('input[value="accuracy"]')
    .check()
  await expect(page.getByText(`「${metricTitle}」を保存しました`)).toBeVisible()
  // 指標の今の値は流れで問わない任意の問いなので, ② 調整する欄にある
  await openFold(page, '調整する')
  await expect(page.getByText(/で、accuracy はいくつですか \(分かれば\)/)).toBeVisible()

  const dir = await exportProject(page, 'shapes-project')
  expect(existsSync(`${dir}/train.py`)).toBe(true)
  expect(existsSync(`${dir}/data`)).toBe(true)
})

// 効果を見積もる問題は, 問いに全て答えた状態で開き, 直すところが無く書き出せる
test('クーポンを配る相手の問題は, 全て答えた状態で開き, 書き出せる', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, EFFECT_SAMPLE)
  await expect(page.getByRole('heading', { name: EFFECT_SAMPLE })).toBeVisible()
  // 確認の欄が描かれ, 食い違いも足りない答えも無い (割り当て方の偏りの通知だけ)
  await expectOnlyNotice(page, EFFECT_NOTICE)
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toBeEnabled()
  await exportProject(page, 'uplift-sample-project')
})

// 節の問いの欄は, 右の確認の欄が長くても中身の高さで終わる (下に空の余白を作らない)
test('問題の画面の節の問いの欄は中身の下に余白を作らない', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()
  const card = page.getByRole('region', { name: '節の問い' })
  await expect(card).toBeVisible()
  // 枠の余白だけ (中身の下に右の欄の高さまでの空きがない)
  await expect
    .poll(() =>
      card.evaluate((el) => {
        const last = el.lastElementChild as Element
        return el.getBoundingClientRect().bottom - last.getBoundingClientRect().bottom
      }),
    )
    .toBeLessThan(40)
})

// 書き出すディレクトリの欄には既定の場所が入っている
test('書き出すダイアログの欄に既定の場所と説明を出す', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await page.getByRole('button', { name: '学習のプロジェクトを書き出す' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('書き出すフォルダ (無ければ作る)')).toHaveValue(
    /^~\/ml-projects\/.+/,
  )
  await expect(dialog.getByText('入力し直す必要はありません')).toBeVisible()
})

// ML-Studio の「次にすること」の「書き出す」は, 検索の引数 export 付きの問題の画面を
// 行き先にする. 開くと書き出すダイアログが開き, 引数は外れて閉じた後も開き直さない
test('検索の引数 export で問題の画面を開くと, 書き出すダイアログが開く', async ({ page }) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()
  await page.goto(`${page.url().split('?')[0]}?export=0`)
  const dialog = page.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })
  await expect(dialog).toBeVisible()
  await expect(page).not.toHaveURL(/export=/)
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await page.reload()
  await expect(page.getByRole('heading', { name: FORECAST_SAMPLE })).toBeVisible()
  await expect(dialog).toBeHidden()
})

// ML-Studio の「次にすること」の行き先 (GET /progress の next.path) が段に分けた問題の 2 段目を
// 指すとき, その行き先を開くと, 画面は 2 段目の次に答える問いに印を付ける. 画面はその問いまで
// スクロールし, 問いの入力にフォーカスを移す
test('段の次にすることの行き先を開くと, その段の次に答える問いへスクロールする', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  const added = await page.request.post(`/api/problems/${id}/parts`, { data: { name: '傘' } })
  expect(added.ok()).toBe(true)
  const progress = await (
    await page.request.get(`/api/progress?problem=${id}&part=${encodeURIComponent('傘')}`)
  ).json()
  expect(progress.next.path).toBe(`/problems/${id}?section=5&handoff=1`)

  await page.goto(progress.next.path)
  const next = page.locator('[data-next-question]')
  await expect(next).toHaveCount(1)
  await expect(next.locator('[id="field-ml.parts.1.from"]')).toHaveCount(1)
  await expect(next).toBeInViewport()
  // ユーザーが入力欄を探さずにそのまま答えられるように, 問いの入力にフォーカスがある
  await expect(next.locator(':focus')).toHaveCount(1)
  // 受け渡しの欄 (詳しく見る欄の中) も 2 段目
  await openFold(page, '詳しく見る')
  await expect(
    page.getByRole('group', { name: '受け渡しを見る段' }).getByRole('button', { pressed: true }),
  ).toHaveText(/傘/)
})

/** 画面が「次に答える問い」として出している問いの枠 */
function nextQuestion(page: Page): Locator {
  return page.locator('[data-next-question] [id^="field-"]').filter({ visible: true }).first()
}

/** 節の問いに答え終えたら, 流れで問う任意の問いは「答えない」にして, 「先へ進む」で次の節へ */
async function forward(page: Page) {
  const skip = page.getByRole('button', { name: '答えない' })
  while (await skip.isVisible()) await skip.click()
  await page.getByRole('button', { name: '先へ進む' }).click()
}

// 5 の節で機械学習を使わないと答えると後の節に問いが無いので, 「先へ進む」の代わりに終わりの案内を
// 出す. 学習のプロジェクトは書き出さず, 進捗は済み (done) で次にすることは無い
test('新しく作って機械学習を使わないと答えると, 書き出さずに終えると案内して一覧に戻れる', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('問い合わせの振り分け')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '問い合わせの振り分け' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  await write(page, questionTitle('issue.owner'), 'サポートの窓口の担当者')
  await write(page, questionTitle('issue.pain'), '問い合わせを部署に振り分けるのに時間がかかる')
  await write(page, questionTitle('issue.current'), '担当者が読んで手で振り分けている')
  await forward(page)
  await write(page, questionTitle('issue.kpi.name'), '振り分けにかかる時間')
  await choose(page, questionTitle('issue.kpi.better'), /小さい/)
  await forward(page)
  await page.getByLabel('要因 1').fill('問い合わせの種類ごとの担当が決まっていない')
  await page.getByLabel('施策 1').fill('種類ごとの担当の表を作る')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  await expect(page.getByText(`「${questionTitle('decomposition')}」を保存しました`)).toBeVisible()
  await forward(page)
  // 4 の節の「何を決めますか」は, 3 の節の施策を選ぶと欄に入り, 直してから確定する
  await page.getByRole('radio', { name: '種類ごとの担当の表を作る' }).check()
  await expect(
    page.getByRole('textbox', { name: questionTitle('action.what'), exact: true }),
  ).toHaveValue('種類ごとの担当の表を作る')
  await write(page, questionTitle('action.what'), '問い合わせを送る部署')
  await write(page, questionTitle('action.who'), '窓口の担当者')
  await write(page, questionTitle('action.when'), '問い合わせが届いたとき')
  await forward(page)

  // 理由に答えるまでは案内を出さない
  await choose(page, questionTitle('ml.use'), 'いいえ')
  const note = page.getByRole('group', { name: '答え終えたときの案内' })
  await expect(note).toHaveCount(0)
  await write(page, questionTitle('ml.reason'), '担当の表を作れば、ルールで振り分けられるため')
  await expect(note).toContainText(
    '機械学習は使わないので、学習のプロジェクトは書き出しません。問題の設定はこれで終わりです。',
  )
  await expect(note).toContainText('使わない判断は、データでは確かめていません。')
  await expect(page.getByRole('button', { name: '先へ進む' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /書き出/ })).toHaveCount(0)
  const progress = await (await page.request.get(`/api/progress?problem=${id}`)).json()
  expect(progress).toMatchObject({
    state: 'done',
    summary: '機械学習を使わないと決めました (データでは確かめていません)。',
    next: null,
  })

  await note.getByRole('link', { name: '問題の一覧へ' }).click()
  await expect(page.getByRole('list', { name: '問題の一覧' })).toContainText(
    '機械学習を使わないで終えた',
  )
})

// 機械学習を使うときも, 最後の節の問いに答え終えると終わりの案内と書き出すボタンを出す.
// ボタンは要点の欄と同じ書き出すダイアログを開く. 方策でない問題では 10 の節に問いが無いので,
// 問いのある最後の節 (9 の節) に出る
test('最後の節まで答えた問題は, 節の下の書き出すボタンで書き出すダイアログを開く', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await openSample(page, FORECAST_SAMPLE)
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^9\b/ })
    .click()
  const note = page.getByRole('group', { name: '答え終えたときの案内' })
  await expect(note).toContainText(
    '全ての問いに答えました。これで学習のプロジェクトを書き出せます。',
  )
  await note.getByRole('button', { name: '書き出す', exact: true }).click()
  await expect(page.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })).toBeVisible()
})

test('型のカードを押すと段の答えがまとめて入り, 答えを直してから型を変えると確認が出る', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('来店数の予測')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '来店数の予測' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  // 機械学習を使うと答えて 5 の節を開く (1 から 4 の節は他のテストで通す)
  for (const [question, value] of [['ml.use', true]] as const) {
    const saved = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: question, value },
    })
    expect(saved.ok()).toBeTruthy()
  }
  await page.goto(`/problems/${id}?section=5`)
  const area = page.getByRole('region', { name: '型' })
  const role = page.getByRole('radiogroup', { name: questionTitle('ml.parts.0.role'), exact: true })
  const method = page.getByRole('radiogroup', {
    name: questionTitle('ml.parts.0.method'),
    exact: true,
  })
  // まだ選んでいない段は, 部品の最初の問いの前にカードを並べる. どれにも近くない人は,
  // カードを押さずに次の問いへ進める
  await expect(area.getByRole('button', { name: /クラス分類/ })).toBeVisible()
  await expect(area).toContainText('どれにも近くなければ、選ばずに次の問いへ進んでください。')
  await expect(nextQuestion(page)).toHaveAttribute('id', 'field-ml.parts.0.keeps')

  // カードを押すと, 答えがまとめて入り, 型が入れた問いは閉じる
  await area.getByRole('button', { name: /時系列予測/ }).click()
  await expect(area.getByRole('list', { name: '型の答え' })).toContainText('問題の種類: 時系列予測')
  await expect(role).toBeHidden()
  await expect(method).toBeHidden()
  await expect(area.getByRole('button', { name: /クラス分類/ })).toBeHidden()
  const filled = await (await page.request.get(`/api/problems/${id}`)).json()
  const task = filled.questions.find((q: { id: string }) => q.id === 'ml.parts.0.task')
  expect(task.value).toBe('forecasting')

  // 「答えを直す」で開き, 型と違う答えにすると, カードに直したことと外れた問いが出る
  await area.getByRole('button', { name: '答えを直す', exact: true }).click()
  await expect(role).toBeVisible()
  await method.locator('input[value="finetune"]').check()
  await expect(
    page.getByText(`「${questionTitle('ml.parts.0.method')}」を保存しました`),
  ).toBeVisible()
  await expect(area.getByText('答えを直した')).toBeVisible()
  await expect(area.getByRole('list', { name: '型と違う答え' })).toContainText(
    choiceLabel('ml.parts.0.method', 'finetune'),
  )

  // 別の型を押すと, 直した答えが戻ることを確認してから入れる
  await area.getByRole('button', { name: '型を変える', exact: true }).click()
  const asked = page.waitForEvent('dialog')
  const click = area.getByRole('button', { name: /クラス分類/ }).click()
  const dialog = await asked
  expect(dialog.message()).toBe('直した答えを、型の答えに戻します。よろしいですか。')
  await dialog.accept()
  await click
  await expect(area.getByRole('list', { name: '型の答え' })).toContainText('問題の種類: クラス分類')
  await expect(area.getByText('答えを直した')).toBeHidden()
  await expect(role).toBeHidden()
})

test('リポジトリの ml-studio のファイルから問題を作ると, 書いた問いが答えた状態で開き, 書き間違えたキーが確認に出る', async ({
  page,
}) => {
  // 一時フォルダに合成のリポジトリを作る. 課題, 型, 相対パスのデータだけを書いたファイル
  // (isue は issue の書き間違い) と, YAML として読めないファイルを置く
  const root = mkdtempSync(join(tmpdir(), 'repo-'))
  mkdirSync(join(root, 'ml-studio'))
  mkdirSync(join(root, 'data'))
  writeFileSync(
    join(root, 'data', 'rain.csv'),
    'date,temp,umbrella\n2025-01-01,10.0,0\n2025-01-02,12.5,1\n2025-01-03,8.0,1\n',
  )
  writeFileSync(
    join(root, 'ml-studio', 'umbrella.yaml'),
    [
      'name: 傘を持っていくか',
      'issue:',
      '  owner: 自分',
      '  pain: 傘を持たずに出て濡れる',
      'isue:',
      '  current: 毎朝の空を見て決める',
      'ml:',
      '  use: true',
      '  parts:',
      '    - type: classification',
      'data:',
      '  source: data/rain.csv',
      '',
    ].join('\n'),
  )
  writeFileSync(join(root, 'ml-studio', 'broken.yml'), 'issue: [\n')

  // 一覧の「リポジトリから作る」でリポジトリのフォルダを選ぶ. 選ぶダイアログを閉じると, focus は
  // 「リポジトリを選ぶ」に戻る
  await page.goto('/api/auth?token=e2e-token')
  const start = page.getByRole('button', { name: 'リポジトリを選ぶ' })
  await start.click()
  const picker = page.getByRole('dialog', { name: 'リポジトリのフォルダを選ぶ' })
  await page.keyboard.press('Escape')
  await expect(picker).toBeHidden()
  await expect(start).toBeFocused()
  await start.click()
  await picker.getByLabel('パス').fill(root)
  await picker.getByRole('button', { name: '移動' }).click()
  await expect(picker.getByRole('button', { name: /ml-studio/ }).first()).toBeVisible()
  await picker.getByRole('button', { name: 'このフォルダを選ぶ' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()

  // ml-studio のファイルが並び, 読めないファイルは理由と一緒に出る
  const dialog = page.getByRole('dialog', { name: '問題のファイルを選ぶ' })
  const files = dialog.getByRole('list', { name: '問題のファイル' })
  const broken = files.getByRole('listitem').filter({ hasText: 'broken.yml' })
  await expect(broken).toContainText('読めません')
  await expect(broken.getByRole('button')).toHaveCount(0)

  // 「フォルダを選び直す」から選んだ後, 作らずにファイルのダイアログを閉じても, focus は
  // 「リポジトリを選ぶ」に戻る
  await dialog.getByRole('button', { name: 'フォルダを選び直す' }).click()
  await picker.getByRole('button', { name: 'このフォルダを選ぶ' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(files).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden()
  await expect(start).toBeFocused()
  await start.click()
  await picker.getByRole('button', { name: 'このフォルダを選ぶ' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await files
    .getByRole('listitem')
    .filter({ hasText: 'umbrella.yaml' })
    .getByRole('button', { name: /この問題を作る/ })
    .click()

  // 作った問題が開き, 書いた問いは答えた状態, 書いていない問いはまだ答えていない
  await expect(page.getByRole('heading', { name: '傘を持っていくか' })).toBeVisible()
  await unfold(page)
  await expect(
    page.getByRole('textbox', { name: questionTitle('issue.pain'), exact: true }),
  ).toHaveValue('傘を持たずに出て濡れる')
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  const view = await (await page.request.get(`/api/problems/${id}`)).json()
  const byId = new Map(
    (view.questions as { id: string; answered: boolean; value: unknown }[]).map((q) => [q.id, q]),
  )
  expect(byId.get('ml.parts.0.task')?.value).toBe('classification')
  expect(byId.get('issue.kpi.name')?.answered).toBe(false)

  // 5 の節では型を選んだ形で開き, 相対パスで書いたデータは列まで読んである
  await page
    .getByRole('navigation', { name: '問いの節' })
    .getByRole('button', { name: /^5\b/ })
    .click()
  await expect(
    page.getByRole('region', { name: '型' }).getByRole('list', { name: '型の答え' }),
  ).toContainText('問題の種類: クラス分類')
  await expect(page.getByText('3 行、3 列')).toBeVisible({ timeout: 20_000 })

  // 書き間違えたキーは, ③ 詳しく見る欄の「注意と参考」に出る
  await openFold(page, '詳しく見る')
  await expect(
    page.getByRole('list', { name: '注意と参考', exact: true }).getByText(/isue は知らない項目/),
  ).toBeVisible()
})

/** 手元のデータの問いで, 場所を書いてファイルを入れる */
async function enterData(page: Page, file: string) {
  await page.getByRole('button', { name: 'データを入れる' }).click()
  const picker = page.getByRole('dialog')
  await picker.getByLabel('パス').fill(file)
  await picker.getByRole('button', { name: '移動' }).click()
  await picker.getByRole('button', { name: '選ぶ', exact: true }).click()
  await expect(picker).toHaveCount(0)
}

/** 複数選べる問いで選択肢を順に押す (値で探す. 確定はしない) */
async function pickValues(field: Locator, id: string, values: string[]) {
  for (const value of values) await field.locator(`label:has([id="cn-${id}-${value}"])`).click()
}

/** 選択肢の名前 (説明の括弧より前) */
function shortLabel(id: string, value: string): string {
  return choiceLabel(id, value).split(' (')[0]
}

// テンプレートの無い難しい課題 (写真から 3D を 1 回で出すモデル. 再描画の誤差で学ぶ) を, 事実と違う答えを
// 選ばずに最後まで書ける. 学習のプロジェクトは書き出さず, 進捗は済み (done) になる
test('合うテンプレートの無い課題は, 複数選べる問いで形を書き, 書き出さずに済みになって文をコピーできる', async ({
  page,
  context,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('数枚の写真から 3D を出す')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '数枚の写真から 3D を出す' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  const field = (question: string) => page.locator(`[id="field-${question}"]`)
  const part = 'ml.parts.0'
  /** 次に答える問いがこの問いであることを確かめて返す */
  const asked = async (question: string) => {
    await expect(nextQuestion(page)).toHaveAttribute('id', `field-${question}`)
    return field(question)
  }
  const fill = async (question: string, text: string) => {
    const box = await asked(question)
    await box.getByRole('textbox').first().fill(text)
    await box.getByRole('button', { name: '確定', exact: true }).click()
  }
  const pick = async (question: string, values: string[]) => {
    const box = await asked(question)
    await pickValues(box, question, values)
    await box.getByRole('button', { name: '確定', exact: true }).click()
  }

  await (await asked('issue.kind')).locator('input[value="build"]').check()
  await fill('issue.pain', '写真 2〜8 枚から、場面の 3D を 1 回の推論で出すモデル')
  await page.getByRole('button', { name: '先へ進む' }).click()
  await (await asked('ml.use')).getByLabel('はい').check()

  // 型のカードは部品の最初の問いの前に出る. 押さずに答える. 複数選ぶ途中で次の問いへ移らない
  const types = page.getByRole('region', { name: '型' })
  await expect(types.getByRole('button', { name: /時系列予測/ })).toBeVisible()
  const keeps = await asked(`${part}.keeps`)
  await pickValues(keeps, `${part}.keeps`, ['scene'])
  await expect(keeps.getByText('未保存')).toBeVisible()
  await pickValues(keeps, `${part}.keeps`, ['model', 'work'])
  // もう一度押すと外れ, 選んだものは上に選択肢の名前で並ぶ
  await pickValues(keeps, `${part}.keeps`, ['work'])
  const chosen = keeps.getByRole('list', { name: /選んだもの/ })
  await expect(chosen.getByRole('listitem')).toHaveText([
    shortLabel(`${part}.keeps`, 'scene'),
    shortLabel(`${part}.keeps`, 'model'),
  ])
  await asked(`${part}.keeps`)
  await keeps.getByRole('button', { name: '確定', exact: true }).click()
  await fill(`${part}.receives`, '向きの分かる写真を 2 枚から 8 枚')
  await fill(`${part}.what`, '場面の 3D (Gaussian の並び)')
  await pick(`${part}.materials`, ['capture'])
  // 選択肢の多い問いは探して選べ, 無いものは自分の言葉で足して消せる (キーボードだけで)
  const shapes = await asked(`${part}.shapes`)
  await shapes.getByRole('searchbox').fill('3d')
  await expect(shapes.getByRole('checkbox')).toHaveCount(1)
  await shapes.getByRole('checkbox').focus()
  await page.keyboard.press('Space')
  await shapes.getByLabel('選択肢に無いもの').fill('カメラの位置')
  await page.keyboard.press('Enter')
  const added = shapes.getByRole('list', { name: /選んだもの/ })
  await expect(added.getByRole('listitem')).toHaveCount(2)
  await shapes.getByRole('button', { name: '「カメラの位置」を外す' }).focus()
  await page.keyboard.press('Enter')
  await expect(added.getByRole('listitem')).toHaveText([shortLabel(`${part}.shapes`, 'three_d')])
  await shapes.getByRole('button', { name: '確定', exact: true }).click()
  await pick(`${part}.clues`, ['formula'])

  // 近いテンプレートには, そのテンプレートが使わない答えが付く. 合うテンプレートは無いを選ぶ
  const role = await asked(`${part}.role`)
  await expect(role).toContainText(shortLabel(`${part}.clues`, 'formula'))
  await role.locator('input[value="own"]').check()
  const summary = page.getByRole('region', { name: '要点' })
  await expect(summary).toContainText('書き出さない')
  await expect(page.getByRole('button', { name: '学習のプロジェクトを書き出す' })).toHaveCount(0)

  await pick(`${part}.builds`, ['scratch'])
  await fill(`${part}.baseline`, '場面ごとに時間をかけて最適化した 3D')
  await page.getByRole('button', { name: '先へ進む' }).click()
  // 7 の節は流れで問わない任意の問いだけなので, 答えずに進める
  await expect(page.getByRole('heading', { level: 2, name: /^7\. / })).toBeVisible()
  await page.getByRole('button', { name: '先へ進む' }).click()
  await pick(`${part}.checks`, ['truth'])
  await (await asked(`${part}.truth`)).getByRole('radio').first().check()
  await pick(`${part}.held`, ['place'])
  await page.getByRole('button', { name: '先へ進む' }).click()
  await fill('verification.success', '見たことの無い場面で、最適化した 3D に近い画質で描ける')
  await page.getByRole('button', { name: '先へ進む' }).click()
  await pick('ml.upkeep', ['once'])

  // 書き終えると, 式で組み立てる道と近いテンプレートの道を伝え, 終える人は書いた形を読んでコピーできる
  const note = page.getByRole('group', { name: '答え終えたときの案内' })
  await expect(note).toContainText('学習のコードは書き出さず、問題の設定はこれで終わりです。')
  await expect(page.getByRole('button', { name: /書き出(す|し直す)$/ })).toHaveCount(0)
  // テンプレートに足りないものは, 案内の文が指す行に ML-Quest の文で出る
  const reason = (await (await page.request.get(`/api/problems/${id}`)).json()).support.text
  const lines = note.getByRole('list', { name: '書いた課題の形' }).getByRole('listitem')
  await expect(note).toContainText('詳しくは、下の「テンプレートの状況」の行に書いてあります。')
  await expect(lines.filter({ hasText: /^学習のコード: / })).toHaveCount(1)
  const state = lines.filter({ hasText: /^テンプレートの状況: / })
  await expect(state).toHaveCount(1)
  expect(reason).toContain((await state.innerText()).replace('テンプレートの状況: ', ''))
  await expect(page.getByRole('region', { name: '確認' })).toContainText('直すところも')
  await note.getByRole('button', { name: 'コピーする' }).click()
  await expect(note.getByRole('button', { name: 'コピーしました' })).toBeVisible()
  const copied = await page.evaluate(() => navigator.clipboard.readText())
  expect(copied).toContain('場面の 3D (Gaussian の並び)')
  expect(copied).toContain(shortLabel(`${part}.keeps`, 'scene'))
  expect(copied).not.toMatch(/three_d|formula|scene/)
  // 後続の段階に渡す値の欄は, 合わない表や案内を出さない
  await openFold(page, '詳しく見る')
  await expect(page.getByRole('region', { name: '後続の段階に渡す値' })).toContainText(
    '渡すものなし',
  )
  const progress = await (await page.request.get(`/api/progress?problem=${id}`)).json()
  expect(progress).toMatchObject({ state: 'done', next: null })

  // 学習のコードまで進みたい人は, 案内のボタンからテンプレートの問いへ移り, 「式で組み立てる」に選び直せる
  await expect(note).toContainText('「式で組み立てる」に選び直すと')
  await expect(note).toContainText('近いテンプレートから始めるときも、同じ問いで選び直せます。')
  await note.getByRole('button', { name: 'テンプレートを選び直す' }).click()
  await page.locator(`[id="field-${part}.role"]`).locator('input[value="compose"]').check()
  await expect(nextQuestion(page)).toContainText('式で使うものは何ですか')
  // 選び直しても, 「合うテンプレートは無い」へ戻せば書き終えたままになる
  await page.locator(`[id="field-${part}.role"]`).locator('input[value="own"]').check()
  await expect(summary).toContainText('課題の形を書き終えました。')
  await page.getByRole('link', { name: '問題の設定' }).first().click()
  await expect(page.getByRole('list', { name: '問題の一覧' })).toContainText('課題の形を書き終えた')
})

// 課題の形に答えた所で, 学習のコードを書き出せるかと足りないものが分かる. 文は ML-Quest のものを
// そのまま出すので, API の値と比べる
test.describe('学習のコードを書き出せるかの案内', () => {
  /**
   * 手がかりの手前までを API で答え, 手がかりを画面で選ぶ
   *
   * @returns 案内の欄, 答えた後に API が返す答え, 問題の API の場所
   */
  const shape = async (page: Page, name: string, form: Record<string, string[]>) => {
    await page.goto('/api/auth?token=e2e-token')
    const made = await page.request.post('/api/problems', { data: { name } })
    const url = `/api/problems/${(await made.json()).id}`
    const { clues, ...others } = form
    const front: [string, unknown][] = [
      ['issue.kind', 'build'],
      ['issue.pain', `${name}モデル`],
      ['ml.use', true],
      ['ml.parts.0.receives', '使うときに受け取るもの'],
      ['ml.parts.0.what', '出すもの'],
      ...Object.entries(others).map(([axis, value]): [string, unknown] => [
        `ml.parts.0.${axis}`,
        value,
      ]),
    ]
    for (const [id, value] of front)
      expect((await page.request.put(`${url}/answers`, { data: { id, value } })).ok()).toBe(true)

    await page.goto(`${url.replace('/api', '')}?section=5`)
    const note = page.getByRole('region', { name: '学習のコードを書き出せるか' })
    const field = page.locator('[id="field-ml.parts.0.clues"]')
    await expect(nextQuestion(page)).toHaveAttribute('id', 'field-ml.parts.0.clues')
    // 課題の形を答え終えるまでは出さない
    await expect(note).toHaveCount(0)
    await pickValues(field, 'ml.parts.0.clues', clues)
    await field.getByRole('button', { name: '確定', exact: true }).click()
    await expect(nextQuestion(page)).not.toHaveAttribute('id', 'field-ml.parts.0.clues')
    const { support } = await (await page.request.get(url)).json()
    return { note, support: support as FormSupport, url }
  }
  /** 案内に, 結論の文と次にできることが, 画面の中に見える形で 1 回ずつ出ていることを確かめる */
  const expectShown = async (note: Locator, support: FormSupport) => {
    await expect(note.getByText(support.text, { exact: true })).toBeInViewport()
    await expect(
      note.getByRole('list', { name: '次にできること' }).getByRole('listitem'),
    ).toHaveText(support.next)
  }

  test('答えの全てに合うテンプレートがある課題では, 案内を出さない', async ({ page }) => {
    const { note, support } = await shape(page, '表から来月の売上を出す', {
      keeps: ['answers'],
      materials: ['table'],
      shapes: ['value'],
      clues: ['labels'],
    })
    expect(support.status).toBe('ready')
    await expect(page.getByText(/この答えは自動で入りました/)).toBeVisible()
    await expect(note).toHaveCount(0)
  })

  test('一部だけ合う課題では, 一緒に使えない入力データを伝え, 近いテンプレートを選ぶと案内を閉じる', async ({
    page,
  }) => {
    const { note, support } = await shape(page, '点群と材質の表から部品の重さを出す', {
      keeps: ['answers'],
      materials: ['table', 'points'],
      shapes: ['value'],
      clues: ['labels'],
    })
    expect(support.status).toBe('partial')
    await expectShown(note, support)
    await expect(note).toContainText('「表」「点群」')
    const role = page.locator('[id="field-ml.parts.0.role"]')
    await role.locator('input[value="predict"]').check()
    await expect(nextQuestion(page)).not.toHaveAttribute('id', 'field-ml.parts.0.role')
    await expect(note).toHaveCount(0)
  })

  test('合うテンプレートが無い課題では, 足りないものを伝え, 理由を繰り返さずに次の問いへ進む', async ({
    page,
  }) => {
    const { note, support } = await shape(page, '声を短いベクトルに圧縮する', {
      keeps: ['representation'],
      materials: ['wave'],
      shapes: ['latent'],
      clues: ['self'],
    })
    expect(support.status).toBe('missing')
    await expectShown(note, support)
    await expect(note).toContainText('「潜在ベクトル」')
    // テンプレートの問いは自動で決めず, 案内の文で「式で組み立てる」と「合うテンプレートは無い」を選び分けてもらう
    await expect(note).toContainText('「式で組み立てる」を選びます')
    await expect(note).toContainText(
      '人が見たり聞いたりして決めるしかないなら、「合うテンプレートは無い」',
    )
    await expect(page.getByText(/「合うテンプレートは無い」が自動で入りました/)).toHaveCount(0)
    await expect(page.getByText(/上の答えに近いテンプレートが無いので/)).toHaveCount(0)
  })

  test('狭い画面で画面より高い案内が出ても, 見出しから読める', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 })
    const { note, support } = await shape(page, '商品の並び順と発注の数を一緒に決める', {
      keeps: ['answers', 'solution'],
      materials: ['table'],
      shapes: ['order', 'distribution'],
      clues: ['labels', 'reward'],
    })
    expect(support.status).toBe('stages')
    await expect(note.getByRole('heading', { name: '学習のコードを書き出せるか' })).toBeInViewport()
    // 成果物は段によって違うので, 段ごとに出す
    const last = note.getByRole('list', { name: '段の分け方' }).getByRole('listitem').last()
    await expect(last).toContainText('成果物: 良い解')
    await expect(note.getByRole('button', { name: '段を足す欄へ' })).not.toBeInViewport()
  })

  // 広い画面では案内が次の問いの上に, 狭い画面では画面より高く出る
  for (const [name, width, height] of [
    ['広い', 1440, 900],
    ['狭い', 390, 700],
  ] as const)
    test(`${name}画面で前の答えを直して案内が出たら, 案内の見出しを見える所に出す`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height })
      const { note } = await shape(page, '製品の写真から傷の種類を出す', {
        keeps: ['answers'],
        materials: ['image'],
        shapes: ['class'],
        clues: ['labels'],
      })
      await expect(note).toHaveCount(0)
      await page.getByRole('button', { name: /^どんな形で出しますか、答え: クラス/ }).click()
      const id = 'ml.parts.0.shapes'
      const shapes = page.locator(`[id="field-${id}"]`)
      await shapes.getByRole('button', { name: '修正' }).click()
      await pickValues(shapes, id, ['dense'])
      await shapes.getByRole('button', { name: '確定', exact: true }).click()
      await expect(
        note.getByRole('heading', { name: '学習のコードを書き出せるか' }),
      ).toBeInViewport()
      await expect(note.getByText(/^課題を「クラス」を出す段と/)).toBeInViewport()
    })

  test('段に分ければ学べる課題では, 段の分け方を伝え, 段ごとに答えると 2 つとも書き出せる', async ({
    page,
  }) => {
    const { note, support, url } = await shape(page, '製品の写真から傷の種類と領域を出す', {
      keeps: ['answers'],
      materials: ['image'],
      shapes: ['class', 'dense'],
      clues: ['labels'],
    })
    expect(support.status).toBe('stages')
    await expectShown(note, support)
    const stages = note.getByRole('list', { name: '段の分け方' }).getByRole('listitem')
    await expect(stages).toHaveText(
      support.stages.map(
        ({ labels }) => new RegExp(`「${labels.join('」「')}」を出す段.*学習できる`),
      ),
    )

    // 段を足すと, 次にすることを書いた 1 段目の案内へ戻る
    await note.getByRole('button', { name: '段を足す欄へ' }).click()
    await expect(page.getByLabel('足す段の名前')).toBeFocused()
    await page.keyboard.type('傷の領域')
    await page.getByRole('button', { name: '段を足す', exact: true }).click()
    await expect(note).toBeFocused()
    await expect(note.getByRole('heading', { name: '学習のコードを書き出せるか' })).toBeInViewport()

    // 1 段目で出すものの形を種類だけにすると, テンプレートが決まって案内が消える
    const role = (part: number) => page.locator(`[id="field-ml.parts.${part}.role"]`)
    const first = 'ml.parts.0.shapes'
    await note.getByRole('button', { name: /を選び直す$/ }).click()
    const shapes = page.locator(`[id="field-${first}"]`)
    await shapes.getByRole('button', { name: '修正' }).click()
    await pickValues(shapes, first, ['dense'])
    await shapes.getByRole('button', { name: '確定', exact: true }).click()
    await expect(role(0)).toContainText('予測する')
    await expect(note).toHaveCount(0)

    // 残りの必須の問い (画面の動きは, ほかのテストで確かめている)
    const answer = async (id: string, value: unknown) =>
      expect((await page.request.put(`${url}/answers`, { data: { id, value } })).ok()).toBe(true)
    for (const [id, value] of [
      ['unit', 'pair'],
      ['method', 'finetune'],
      ['information.columns', ['image', 'label']],
      ['information.known', ['image']],
      ['task', 'classification'],
      ['target.column', 'label'],
      ['baseline', '人が見て分ける'],
      ['evaluation.metric', 'accuracy'],
    ] as const)
      await answer(`ml.parts.0.${id}`, value)

    // 段の並びで 2 段目を選び, 領域だけを出すと答える. 1 段目の出力は使わない
    await page.reload()
    await page
      .getByRole('list', { name: '段の並び' })
      .getByRole('button', { name: /^2 段目「傷の領域」/ })
      .click()
    const second = 'ml.parts.1'
    await expect(nextQuestion(page)).toHaveAttribute('id', `field-${second}.from`)
    await page.getByRole('button', { name: '答えない' }).click()
    for (const [axis, value] of [
      ['keeps', ['answers']],
      ['receives', '製品の写真 1 枚'],
      ['what', '傷の領域'],
      ['materials', ['image']],
      ['shapes', ['dense']],
      ['clues', ['labels']],
    ] as const) {
      const id = `${second}.${axis}`
      const field = page.locator(`[id="field-${id}"]`)
      await expect(nextQuestion(page)).toHaveAttribute('id', `field-${id}`)
      if (typeof value === 'string') await field.getByRole('textbox').first().fill(value)
      else await pickValues(field, id, [...value])
      await field.getByRole('button', { name: '確定', exact: true }).click()
    }
    await expect(role(1)).toContainText('予測する')
    await expect(note).toHaveCount(0)

    // 領域のテンプレートは「一から学習」だけを書き出せる
    for (const [id, value] of [
      [`${second}.unit`, 'pair'],
      [`${second}.method`, 'scratch'],
      [`${second}.baseline`, '人が塗り分ける'],
      [`${second}.evaluation.metric`, 'iou'],
      ['action.part', '傷の領域'],
      ['verification.success', '見落としが 1% より少ない'],
    ])
      await answer(id, value)
    await page.goto(`${url.replace('/api', '')}?section=9`)
    const finish = page.getByRole('group', { name: '答え終えたときの案内' })
    for (const [index, name] of ['1 段目', '傷の領域'].entries()) {
      await finish.getByRole('button', { name: `「${name}」の段を書き出す` }).click()
      const dialog = page.getByRole('dialog')
      await dialog
        .getByLabel('書き出すフォルダ (無ければ作る)')
        .fill(`${process.cwd()}/e2e/.work/defect-${index}`)
      await dialog.getByRole('button', { name: '書き出す' }).click()
      await expect(dialog.getByRole('status')).toContainText('train.py')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
    }
  })
})

// 先に作ったものを後の段で使う難しい課題を, 段に分けて最後まで書ける. 1 段目で声の潜在空間を作り,
// 2 段目でその表現を固定して読み上げに使う
test('音声の課題を 2 段に分け, 2 段目が 1 段目の表現を受け取ることを書いて, 済みになる', async ({
  page,
}) => {
  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('声の潜在空間から読み上げる')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '声の潜在空間から読み上げる' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  /** 次に答える問いがこの問いであることを確かめて返す */
  const asked = async (question: string) => {
    await expect(nextQuestion(page)).toHaveAttribute('id', `field-${question}`)
    return page.locator(`[id="field-${question}"]`)
  }
  const confirm = (box: Locator) => box.getByRole('button', { name: '確定', exact: true }).click()
  const fill = async (question: string, text: string) => {
    const box = await asked(question)
    await box.getByRole('textbox').first().fill(text)
    await confirm(box)
  }
  const pick = async (question: string, values: string[]) => {
    const box = await asked(question)
    await pickValues(box, question, values)
    await confirm(box)
  }
  const forward = () => page.getByRole('button', { name: '先へ進む' }).click()

  await (await asked('issue.kind')).locator('input[value="build"]').check()
  await fill('issue.pain', '話し方の細かい違いを保って、文章を読み上げる声')
  await forward()
  await (await asked('ml.use')).getByLabel('はい').check()

  // 1 段目. 近いテンプレートが無いので, 「式で組み立てる」と「合うテンプレートは無い」から選ぶ
  const first = 'ml.parts.0'
  await pick(`${first}.keeps`, ['representation'])
  await fill(`${first}.receives`, '話し声の録音')
  await fill(`${first}.what`, '声の潜在ベクトル')
  await pick(`${first}.materials`, ['wave'])
  await pick(`${first}.shapes`, ['latent'])
  await pick(`${first}.clues`, ['self'])
  await (await asked(`${first}.role`)).locator('input[value="own"]').check()
  await pick(`${first}.builds`, ['scratch'])
  await fill(`${first}.baseline`, 'メルスペクトログラム')

  // 段を足す. 段の名前は, 受け取る段を選ぶときに出る
  await page.getByRole('button', { name: '段を足す欄へ' }).first().click()
  await page.getByLabel('足す段の名前').fill('読み上げ')
  await page.getByRole('button', { name: '段を足す', exact: true }).click()
  await page.getByRole('button', { name: /この段の名前は何ですか、答え: 1 段目/ }).click()
  const name = page.locator(`[id="field-${first}.id"]`)
  await name.getByRole('button', { name: '修正' }).click()
  await name.getByRole('textbox').fill('潜在空間')
  await confirm(name)

  // 2 段目が受け取るもの. 選べる段が 1 つなので選んであり, 答える前は「見直す」を出さない
  const second = 'ml.parts.1'
  const uses = await asked(`${second}.uses`)
  await expect(uses.getByLabel(/^どの段の/)).toHaveValue('潜在空間')
  await expect(page.getByText(/ほかのどの段も受け取っていません/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: '何も受け取らない' })).toBeVisible()
  await uses.getByLabel(/^何を/).selectOption('representation')
  await uses.getByLabel(/^どう使うか/).fill('固定して入力に')
  // 自分の言葉で書くと選んだまま確定すると, 保存せずに書く欄へ移る
  await uses.getByRole('button', { name: 'もう 1 つ足す' }).click()
  await uses.getByLabel(/^何を/).nth(1).selectOption({ label: '自分の言葉で書く' })
  await confirm(uses)
  await expect(uses.getByText('何を受け取るかを書いてください。')).toBeVisible()
  await expect(uses.getByLabel('受け取るもの（2 件目）')).toBeFocused()
  await page.keyboard.type('話者ごとの声の平均')
  await confirm(uses)
  await expect(uses.getByRole('listitem')).toHaveText([
    '「潜在空間」の表現 (固定して入力に)',
    '「潜在空間」の話者ごとの声の平均',
  ])

  await pick(`${second}.keeps`, ['work'])
  await fill(`${second}.receives`, '読み上げる文章')
  await fill(`${second}.what`, '読み上げの音声')
  await pick(`${second}.materials`, ['text'])
  await pick(`${second}.shapes`, ['series'])
  await pick(`${second}.clues`, ['self'])
  await (await asked(`${second}.role`)).locator('input[value="own"]').check()
  await pick(`${second}.builds`, ['scratch'])
  // 2 段目も合うテンプレートが無いと決まると, 答えた問いは言葉の 1 行に畳む
  await expect(
    page.getByRole('button', {
      name: /ほかの段から何を受け取りますか、答え: 「潜在空間」の表現 \(固定して入力に\)、/,
    }),
  ).toBeVisible()
  await fill(`${second}.baseline`, '公開されている読み上げのモデル')
  await forward()
  await (await asked('action.part')).getByRole('radio', { name: '読み上げ' }).check()
  await forward()
  for (const part of [first, second]) {
    await pick(`${part}.checks`, ['truth'])
    await (await asked(`${part}.truth`)).getByRole('radio').first().check()
    await (await asked(`${part}.held`)).locator('label:has([id^="cn-"])').first().click()
    await confirm(page.locator(`[id="field-${part}.held"]`))
  }
  await forward()
  await fill('verification.success', '聞いた人が、本人の録音と区別できない')
  await forward()
  await pick('ml.upkeep', ['once'])

  // 書き終えると済みになり, 書いた形に, 受け取るものが言葉で残る
  const note = page.getByRole('group', { name: '答え終えたときの案内' })
  await expect(note).toContainText('学習のコードは書き出さず、問題の設定はこれで終わりです。')
  const written = note.getByRole('list', { name: '書いた課題の形' })
  await expect(written).toContainText('表現 (固定して入力に)')
  await expect(written).toContainText('話者ごとの声の平均')
  await expect(written).not.toContainText('representation')
  const progress = await (await page.request.get(`/api/progress?problem=${id}`)).json()
  expect(progress).toMatchObject({ state: 'done', next: null })
  // 段に分けた問題でも, 段階の短い文で, 選び直すと書き出せることを伝える
  expect(progress.summary).toBe(
    '「潜在空間」の段: 課題の形を書き終えました。5 の節で「式で組み立てる」に選び直すと、学習のコードを書き出せます。今のままなら、書き出しません。',
  )
})

// 普通の予測の人の手間を増やさない: 型のカードを押すと, 成果物, 入力データ, 出すものの形,
// 手がかりを聞かず, 列や先の長さなど, 型だけでは決まらない問いだけを聞いて書き出せる
test('普通の予測は, 型のカードを押すと部品の問いを聞かずに, 列の問いだけで書き出せる', async ({
  page,
}) => {
  // 60 日の傘の売上
  const rows = ['date,sales,weather']
  for (let day = 0; day < 60; day++) {
    const date = new Date(Date.UTC(2025, 5, 1 + day)).toISOString().slice(0, 10)
    const rain = day % 5 === 0 || day % 7 === 3
    rows.push(`${date},${(rain ? 40 : 8) + ((day * 13) % 9)},${rain ? '雨' : '晴れ'}`)
  }
  const file = `${process.cwd()}/e2e/.work/umbrella.csv`
  writeFileSync(file, rows.join('\n') + '\n')

  await page.goto('/api/auth?token=e2e-token')
  await page.getByLabel(/問題の名前/).fill('傘の売上の予測')
  await page.getByRole('button', { name: '作る', exact: true }).click()
  await expect(page.getByRole('heading', { name: '傘の売上の予測' })).toBeVisible()
  const id = new URL(page.url()).pathname.split('/').at(-1) ?? ''
  // 課題の節 (1 から 4) と損得は API で答える (型のカードより前と, 型で変わらない問い)
  const front: [string, unknown][] = [
    ['issue.kind', 'decide'],
    ['issue.owner', '店長'],
    ['issue.pain', '雨の日に傘が足りない'],
    ['issue.current', '前の週と同じ数を発注する'],
    ['issue.kpi.name', '売り逃した数'],
    ['issue.kpi.better', 'lower'],
    ['decomposition', [{ cause: '売れる数が分からない', lever: '売れる数を予測する', ml: true }]],
    ['action.what', '傘の発注の数'],
    ['action.who', '店長'],
    ['action.when', '毎朝'],
    ['action.decision', { type: 'quantity', under_cost: 300, over_cost: 50 }],
  ]
  for (const [question, value] of front) {
    const saved = await page.request.put(`/api/problems/${id}/answers`, {
      data: { id: question, value },
    })
    expect(saved.ok(), question).toBe(true)
  }
  await page.goto(`/problems/${id}?section=5`)
  await nextQuestion(page).getByLabel('はい').check()
  await page
    .getByRole('region', { name: '型' })
    .getByRole('button', { name: /時系列予測/ })
    .click()
  await expect(nextQuestion(page)).toHaveAttribute('id', 'field-ml.parts.0.what')

  /** 必須の問いに書く答え (列は, 使えるデータの列から選ぶ) */
  const texts: Record<string, string> = {
    'ml.parts.0.what': '明日の傘の売れる数',
    'ml.parts.0.target.column': 'sales',
    'ml.parts.0.time_column': 'date',
    'ml.parts.0.available_lag': '1',
    'ml.parts.0.horizon': '1',
    'ml.parts.0.baseline': '前の週の同じ曜日の売れた数',
    'information.known': 'weather',
    'information.unknown': 'sales',
    'verification.success': '売り逃した数が半分になる',
  }
  const asked: string[] = []
  const exported = page.getByRole('group', { name: '答え終えたときの案内' })
  const forwardButton = page.getByRole('button', { name: '先へ進む' })
  const sectionTitle = page
    .getByRole('region', { name: '節の問い' })
    .getByRole('heading', { level: 2 })
  // 画面が次に出した問いに順に答え, 出た問いを控える
  for (let i = 0; i < 40 && !(await exported.isVisible()); i++) {
    const box = nextQuestion(page)
    await expect(box.or(forwardButton).or(exported).first()).toBeVisible()
    if (await exported.isVisible()) break
    if (!(await box.isVisible())) {
      // 次の節が出るのを待つ (待たないと, 移る前の同じボタンをもう一度押そうとして止まる. URL は,
      // 節が替わるより先に変わる)
      const from = await sectionTitle.innerText()
      await forwardButton.click()
      await expect(sectionTitle).not.toHaveText(from)
      continue
    }
    const question = ((await box.getAttribute('id')) ?? '').replace('field-', '')
    asked.push(question)
    const skip = page.getByRole('button', { name: '答えない' })
    if (question === 'data.source') await enterData(page, file)
    else if (await skip.isVisible()) await skip.click()
    else if ((await box.getByRole('radio').count()) > 0)
      await box.getByRole('radio').first().check()
    else if ((await box.locator('select').count()) > 0)
      await box.locator('select').first().selectOption(texts[question])
    else if ((await box.getByRole('checkbox').count()) > 0) {
      // 選んでいる間は次の問いへ移らず, 「選び終えた」で移る
      await box.getByRole('checkbox', { name: texts[question] }).check()
      await page.getByRole('button', { name: '選び終えた' }).click()
    } else {
      await box.locator('input, textarea').first().fill(texts[question])
      await box.getByRole('button', { name: '確定', exact: true }).click()
    }
    // 保存して次へ移るのを待つ (最後の問いの後は, 次に答える問いが無い)
    await expect(page.locator(`[data-next-question] [id="field-${question}"]`)).toHaveCount(0)
  }
  // 部品の問い (keeps, receives, materials, shapes, clues) は 1 つも出ない
  expect(asked).toEqual([
    'ml.parts.0.what',
    'data.source',
    'ml.parts.0.target.column',
    'ml.parts.0.target.extra',
    'ml.parts.0.group_column',
    'ml.parts.0.time_column',
    'ml.parts.0.available_lag',
    'ml.parts.0.horizon',
    'ml.parts.0.horizon_mode',
    'ml.parts.0.baseline',
    'information.known',
    'information.unknown',
    'action.current',
    'ml.parts.0.evaluation.metric',
    'verification.success',
  ])
  await expect(exported).toContainText('これで学習のプロジェクトを書き出せます。')
  await exportProject(page, 'umbrella-project')
})
