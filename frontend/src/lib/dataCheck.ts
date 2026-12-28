import type { DataCheck } from '../api/types'
import { formatBytes } from './format'

/** 選んだ場所の確認の 1 文 (error は読めない理由, warning は使わないものとメモリ, info は時間の目安) */
export interface PickedMessage {
  tone: 'error' | 'warning' | 'info'
  text: string
}

/** 選んだ場所の確認の結果 (blocked なら「選ぶ」を押せない) */
export interface PickedCheck {
  blocked: boolean
  messages: PickedMessage[]
}

// 時間の目安を出す下限の秒 (これより短く終わる見込みなら出さない)
const SHOW_SECONDS = 15
// メモリの目安を出す下限のバイト (これより少なければ出さない)
const SHOW_MEMORY = 1024 ** 3

// 分でなく時間の単位で言う上限の秒 (120 分を超えたら時間で言う)
const MINUTES_UPTO = 120 * 60

/** 秒を「7 分」「3 時間」のような言い方にする (1 分に満たなければ 1 分. round で丸め方を決める) */
function amountText(seconds: number, round: (value: number) => number): string {
  if (seconds > MINUTES_UPTO) return `${Math.max(1, round(seconds / 3600))} 時間`
  return `${Math.max(1, round(seconds / 60))} 分`
}

/** 秒の目安の幅を, 「1〜5 分ほど」「30 分〜3 時間ほど」のような言い方にする */
export function durationText([low, high]: [number, number]): string {
  if (high < 60) return '1 分ほど'
  if (high > MINUTES_UPTO) {
    const to = Math.ceil(high / 3600)
    if (low <= MINUTES_UPTO) return `${amountText(low, Math.round)}〜${to} 時間ほど`
    const from = Math.min(to - 1, Math.round(low / 3600))
    return `${from}〜${to} 時間ほど`
  }
  const from = Math.max(1, Math.round(low / 60))
  const to = Math.max(from + 1, Math.ceil(high / 60))
  return `${from}〜${to} 分ほど`
}

/** 数えきらなかったときの時間の言い方 (数えた分の短い方の時間を下限に「7 分以上」) */
export function atLeastText(low: number): string {
  return `${amountText(low, Math.floor)}以上`
}

/** 確認の結果から時間の目安を言う (数えきらなかったときは「7 分以上」. 読めなければ空) */
export function checkDuration(check: DataCheck): string {
  if (!check.seconds) return ''
  return check.truncated ? atLeastText(check.seconds[0]) : durationText(check.seconds)
}

/** ファイルの数の言い方. 数えきらなかったときは「10 万個以上」のように万の単位で切り捨てる */
function countText(files: number, truncated: boolean): string {
  if (!truncated) return `${files.toLocaleString()} 個`
  if (files >= 10000) return `${Math.floor(files / 10000).toLocaleString()} 万個以上`
  return `${files.toLocaleString()} 個以上`
}

/**
 * 手元のデータを入れる前の確認を, 画面に出す文にする. 読めなければ理由と直し方だけを出して止める.
 * 読めれば, 使わないもの, 時間とメモリの目安 (大きいときだけ) を出す
 */
export function pickedCheck(check: DataCheck): PickedCheck {
  // 頂点と辺の表のフォルダは, 辺の両端の列を選べば読めることがあるので止めない
  if (check.choosable)
    return {
      blocked: false,
      messages: [
        {
          tone: 'warning',
          text:
            '列の名前だけでは、頂点と辺の表か分かりません。頂点の表と辺の表のフォルダなら、' +
            '「選ぶ」を押すと、辺の両端の列を選ぶ画面が開きます。',
        },
      ],
    }
  if (!check.readable)
    return {
      blocked: true,
      messages: [{ tone: 'error', text: check.reason ?? 'このデータは読めません。' }],
    }
  const messages: PickedMessage[] = check.notes.map((text) => ({ tone: 'warning', text }))
  if (check.memory && check.memory[1] >= SHOW_MEMORY)
    messages.push({
      tone: 'warning',
      text: `読むのに PC のメモリを ${formatBytes(check.memory[0])}〜${formatBytes(check.memory[1])} ほど使います。ほかのアプリを閉じてから入れてください。`,
    })
  if (check.seconds && check.seconds[1] >= SHOW_SECONDS) {
    const size =
      check.files > 1
        ? `このフォルダにはファイルが ${countText(check.files, check.truncated)}あり`
        : `このデータは ${formatBytes(check.bytes)} あり`
    messages.push({
      tone: 'info',
      text: `${size}、入れるのに ${checkDuration(check)}かかります。保存先にコピーしてから、全体を読むためです。`,
    })
  }
  return { blocked: false, messages }
}
