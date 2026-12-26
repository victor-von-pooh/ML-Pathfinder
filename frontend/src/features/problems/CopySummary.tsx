import { Check, CircleX, Copy } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Button } from '../../components/common'

/** コピーのボタンの, 押した後の印と文 */
const COPY_STATES = {
  idle: { icon: Copy, label: 'コピーする' },
  done: { icon: Check, label: 'コピーしました' },
  failed: { icon: CircleX, label: 'コピーできませんでした' },
} as const

/** 文字をクリップボードに書く (http で開いたときなど, 書けなければ偽) */
async function copied(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

/**
 * 筋道の文を 1 行に 1 文でコピーするボタン. 書いた課題の形を, 研究の記録や自分で用意するコードの説明に
 * 貼って使えるようにするため
 *
 * @param sentences - 筋道の文
 * @param id - ボタンの id (節を終えたときに focus を移す先)
 */
export function CopySummary({ sentences, id }: { sentences: string[]; id?: string }) {
  const [state, setState] = useState<keyof typeof COPY_STATES>('idle')
  // コピーした印を少し後に戻す (続けてもう一度コピーできると分かるように)
  useEffect(() => {
    if (state === 'idle') return
    const timer = window.setTimeout(() => setState('idle'), 3000)
    return () => window.clearTimeout(timer)
  }, [state])
  const { icon, label } = COPY_STATES[state]
  return (
    <>
      <Button
        id={id}
        icon={icon}
        onClick={() =>
          void copied(sentences.join('\n')).then((ok) => setState(ok ? 'done' : 'failed'))
        }
      >
        {label}
      </Button>
      <span role="status" className="text-xs text-warning-text">
        {state === 'failed' && '文を選んで、コピーしてください。'}
      </span>
    </>
  )
}
