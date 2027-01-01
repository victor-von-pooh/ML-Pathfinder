import type { ChosenBase } from '../../api/types'

/**
 * 作り方の問いの前に出す, 元にする公開のモデルと層. 使う人が ML-Studio で選んだものを, 答えを決めるときに
 * 確かめられるようにする. 使う作り方, 使わない理由と, 反映したレシピが合わないときの直し方は, 確認の文
 * (ML-Quest の check) が問いの下に出すので繰り返さない
 *
 * @param base - 元にする公開のモデルと層
 */
export function BaseNote({ base }: { base: ChosenBase }) {
  return (
    <section
      aria-label="元にする公開のモデル"
      className="mt-4 flex flex-col gap-1 rounded-lg border border-line bg-surface-2 px-3 py-3 text-sm"
    >
      <p className="font-medium">元にする公開のモデル</p>
      <p className="[overflow-wrap:anywhere]">{base.text}</p>
      <p className="text-[13px] text-ink-2 [overflow-wrap:anywhere]">
        {`${base.kind_name}を受け取るモデルです。`}
        {base.revision !== null && `バージョンは ${base.revision} です。`}
        {base.example !== null &&
          (base.drafted
            ? 'データの分析の手順の下書きと、モデルのテンプレートは、この層に合わせて作ります。'
            : 'モデルのテンプレートは、この層に合わせて作ります。')}
      </p>
    </section>
  )
}
