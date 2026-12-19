/**
 * 「Finder で選ぶ」のボタンの部品. ML-Studio の parts/finder-buttons.tsx が正で, 各アプリは
 * frontend/src/components/finder-buttons.tsx にコピーして使う (コピーを直さない. 変えるときは
 * 正を直してからコピーし直す. ML-Studio の docs/DESIGN.md の R21)
 */
import clsx from 'clsx'
import { FolderSearch } from 'lucide-react'

import { Button, ErrorBox } from './common'

/** Finder のダイアログで選ぶものの種類 (バックエンドの finder.py の COMMANDS の鍵) */
export type FinderKind = 'file' | 'folder'

/** ボタンの文 (ファイルとフォルダのどちらも選べるときは種類を添える) */
function finderLabel(kind: FinderKind, both: boolean): string {
  if (!both) return 'Finder で選ぶ'
  return kind === 'file' ? 'Finder で選ぶ (ファイル)' : 'Finder で選ぶ (フォルダ)'
}

/**
 * macOS の Finder のダイアログで選ぶボタン (使えるときだけ出す). 待っている間はボタンを押せなくし
 * (focus は残す), 「やめる」でダイアログを閉じる
 */
export function FinderButtons({
  kinds,
  waiting,
  error,
  onChoose,
  onStop,
}: {
  kinds: FinderKind[]
  waiting: boolean
  error: unknown
  onChoose: (kind: FinderKind) => void
  onStop: () => void
}) {
  return (
    <div className="mb-3">
      <div className="flex flex-wrap items-center gap-2">
        {kinds.map((kind) => (
          <Button
            key={kind}
            icon={FolderSearch}
            aria-disabled={waiting}
            className={clsx(waiting && 'cursor-not-allowed opacity-50')}
            onClick={() => {
              if (waiting) return
              onChoose(kind)
            }}
          >
            {finderLabel(kind, kinds.length > 1)}
          </Button>
        ))}
        {waiting && (
          <Button variant="ghost" onClick={onStop}>
            やめる
          </Button>
        )}
        <span role="status" className="text-xs text-ink-3">
          {waiting ? 'Finder のダイアログが開いています。選ぶか閉じてください。' : ''}
        </span>
      </div>
      {error !== null && error !== undefined && (
        <div className="mt-2">
          <ErrorBox error={error} />
        </div>
      )}
    </div>
  )
}
