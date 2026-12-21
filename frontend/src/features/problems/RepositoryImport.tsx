import { useMutation, useQuery } from '@tanstack/react-query'
import { FileText, FolderGit2 } from 'lucide-react'
import { useState } from 'react'

import { useApi } from '../../api/client'
import type { Problem, RepositoryItem } from '../../api/types'
import { PathPicker } from '../../components/PathPicker'
import { Button, Dialog, ErrorBox, ShortPath, Spinner } from '../../components/common'

/** リポジトリの直下に置く, 問題のファイルのフォルダの名前 (ML-Quest の REPOSITORY_FOLDER) */
const FOLDER = 'ml-studio'

/**
 * 問題の一覧の「リポジトリから作る」の欄. リポジトリのフォルダを選ぶと ml-studio フォルダの中の
 * 問題のファイルを並べ, 1 つ選ぶと問題を作る (保存場所へのコピー)
 */
export function RepositoryImport({ onCreated }: { onCreated: (view: Problem) => void }) {
  // 選ぶダイアログを開いているか, 選んだリポジトリのフォルダ
  const [picking, setPicking] = useState(false)
  const [root, setRoot] = useState<string | null>(null)
  return (
    <>
      <p className="mb-3 text-xs text-ink-2">
        リポジトリの直下の {FOLDER}{' '}
        フォルダに置いた問題のファイルから作ります。書いていない問いは、作った後に画面で答えます。
      </p>
      <Button icon={FolderGit2} onClick={() => setPicking(true)}>
        リポジトリを選ぶ
      </Button>
      {picking && (
        <PathPicker
          title="リポジトリのフォルダを選ぶ"
          pickFiles={false}
          onClose={() => setPicking(false)}
          onPick={(path) => {
            setPicking(false)
            setRoot(path)
          }}
        />
      )}
      {root && (
        <RepositoryDialog
          root={root}
          onClose={() => setRoot(null)}
          onRepick={() => {
            setRoot(null)
            setPicking(true)
          }}
          onCreated={onCreated}
        />
      )}
    </>
  )
}

/** 選んだリポジトリの ml-studio フォルダの問題のファイルを並べ, 選んだファイルから問題を作るダイアログ */
function RepositoryDialog({
  root,
  onClose,
  onRepick,
  onCreated,
}: {
  root: string
  onClose: () => void
  onRepick: () => void
  onCreated: (view: Problem) => void
}) {
  const api = useApi()
  // 開くたびに今のファイルを読む (書き直した後に古い一覧を出さないため)
  const listing = useQuery({
    queryKey: ['repository', root],
    queryFn: () => api.repository(root),
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  const create = useMutation({ mutationFn: api.createFromRepository })
  // 作ったがデータを読めなかった問題 (理由を見てから開く)
  const created = create.data && create.data.data_errors.length > 0 ? create.data : null
  const items = listing.data?.items ?? []
  return (
    <Dialog
      title="問題のファイルを選ぶ"
      onClose={() => (created ? onCreated(created) : onClose())}
      busy={create.isPending}
    >
      <p className="mb-3 flex flex-wrap items-center gap-1 text-xs text-ink-2">
        リポジトリ:
        <span className="font-mono">
          <ShortPath path={root} />
        </span>
      </p>
      {listing.isPending && <Spinner />}
      {listing.error && <ErrorBox error={listing.error} />}
      {created ? (
        <div className="flex flex-col gap-3" role="status">
          <p className="text-sm">「{created.name}」を作りました。</p>
          <ul className="list-disc space-y-1 pl-5 text-sm text-warning-text">
            {created.data_errors.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <p className="text-xs text-ink-2">
            問題を開いて、5 の節の「手元のデータはどこにありますか」でデータを入れてください。
          </p>
          <div>
            <Button onClick={() => onCreated(created)}>問題を開く</Button>
          </div>
        </div>
      ) : (
        <>
          {listing.data && items.length === 0 && (
            <div className="flex flex-col gap-2 text-sm" role="status">
              <p>このフォルダには {FOLDER} フォルダが無いか、中に問題のファイルがありません。</p>
              <p className="text-xs text-ink-2">
                リポジトリの直下に {FOLDER} フォルダを作り、問題 1 つにつき YAML のファイル（.yaml
                か .yml）を 1 つ置いてください。
              </p>
            </div>
          )}
          {items.length > 0 && (
            <ul
              aria-label="問題のファイル"
              className="max-h-80 relative divide-y divide-line overflow-auto rounded-lg border border-line"
            >
              {items.map((item) => (
                <FileRow
                  key={item.file}
                  item={item}
                  disabled={create.isPending}
                  onCreate={() =>
                    create.mutate(
                      { path: root, file: item.file },
                      {
                        onSuccess: (view) => {
                          // データを読めなかったときは, 理由を見せてから開く
                          if (view.data_errors.length === 0) onCreated(view)
                        },
                      },
                    )
                  }
                />
              ))}
            </ul>
          )}
          {create.isPending && <Spinner label="問題を作っています" />}
          {create.error && <ErrorBox error={create.error} />}
          <div className="mt-4">
            <Button variant="ghost" onClick={onRepick} disabled={create.isPending}>
              フォルダを選び直す
            </Button>
          </div>
        </>
      )}
    </Dialog>
  )
}

/** 問題のファイルの 1 行 (読めるファイルは作るボタン, 読めないファイルは理由) */
function FileRow({
  item,
  disabled,
  onCreate,
}: {
  item: RepositoryItem
  disabled: boolean
  onCreate: () => void
}) {
  return (
    <li className="flex flex-wrap items-center gap-3 px-3 py-2">
      <FileText size={14} className="shrink-0 text-ink-3" aria-hidden />
      <div className="min-w-0 flex-1">
        {item.name && <p className="truncate text-sm font-medium">{item.name}</p>}
        <p className="truncate font-mono text-xs text-ink-3">{item.file}</p>
        {item.error && <p className="mt-1 text-xs text-critical-text">{item.error}</p>}
      </div>
      {item.error ? (
        <span className="text-xs text-critical-text">読めません</span>
      ) : (
        <Button
          className="shrink-0 whitespace-nowrap"
          disabled={disabled}
          aria-label={`この問題を作る（${item.name ?? item.file}）`}
          onClick={onCreate}
        >
          この問題を作る
        </Button>
      )}
    </li>
  )
}
