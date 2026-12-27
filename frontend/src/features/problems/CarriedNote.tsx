import type { CarriedEnvironment } from '../../api/types'

/** 使う人がコピーするファイルの名前を, 文の中に並べる数 (多ければ残りは数だけにする) */
const SHOWN = 5

/**
 * 前の問題から引き継いだ環境の説明. 次の問題の env.py が見本ではなく, 前の問題のものだと分かるようにする.
 * コピーの無いファイル (大きいもの, 鍵が入っていそうなもの) は, 使う人がコピーするので名前を出す
 *
 * @param environment - 引き継いだ環境
 * @param written - 学習のプロジェクトを書き出した後か
 * @param kept - 書き出すときに, 既にある env.py を残したか
 */
export function CarriedNote({
  environment,
  written,
  kept = false,
}: {
  environment: CarriedEnvironment
  written: boolean
  kept?: boolean
}) {
  const { trained, others, left } = environment
  const files = `${trained ? '前の問題で学習に使った env.py' : '前の問題の env.py'}${
    others > 0 ? ` と、ほかのファイル ${others} 個` : ' '
  }`
  const names = `${left.slice(0, SHOWN).join('、')}${
    left.length > SHOWN ? ` など ${left.length} 個` : ''
  }`
  const copy = '前のプロジェクトから同じ場所にコピーしてください。'
  return (
    <div className="flex flex-col gap-1 text-[13px] text-ink-2">
      <p>
        {kept
          ? '既にある env.py は、上書きせずに残しました。'
          : written
            ? `${files}を引き継いでいます。報酬を変えるときは、env.py を書き換えてください。`
            : `書き出すプロジェクトには、${files}が入ります。報酬を変えるときは、書き出した後に env.py を書き換えてください。`}
      </p>
      {!trained && !kept && <p>{`env.py がほかのファイルを読むときは、${copy}`}</p>}
      {left.length > 0 && (
        <p className="[overflow-wrap:anywhere]">
          {written
            ? `${names} は引き継いでいません。${copy}`
            : `${names} は入りません。書き出した後に、${copy}`}
        </p>
      )}
    </div>
  )
}
