import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query'
import clsx from 'clsx'
import {
  ArrowUp,
  CircleAlert,
  Database,
  File,
  Folder,
  FolderSearch,
  Home,
  Info,
  Package,
  TriangleAlert,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'

import { useApi } from '../api/client'
import type { FinderKind } from '../api/types'
import type { PickedCheck } from '../lib/dataCheck'
import { formatBytes } from '../lib/format'
import { Button, Dialog, ErrorBox, Spinner } from './common'

/** Finder のダイアログのボタンの文 (ファイルとディレクトリのどちらも選べるときは種類を添える) */
function finderLabel(kind: FinderKind, both: boolean): string {
  if (!both) return 'Finder で選ぶ'
  return kind === 'file' ? 'Finder で選ぶ (ファイル)' : 'Finder で選ぶ (フォルダ)'
}

/**
 * macOS の Finder のダイアログで選ぶボタン (使えるときだけ出す). 待っている間はボタンを押せなくし
 * (focus は残す), 「やめる」でダイアログを閉じる
 */
function FinderButtons({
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

/**
 * 手元のファイルかディレクトリを選ぶダイアログ (ML-Found のプロジェクトと, ML-EDA のデータセットの
 * ディレクトリには目印). macOS では Finder のダイアログでも選べる
 */
export function PathPicker({
  title,
  description,
  pickDirs = true,
  pickFiles = true,
  start = '~',
  onClose,
  onPick,
  checkPicked,
}: {
  title: string
  description?: ReactNode
  pickDirs?: boolean
  pickFiles?: boolean
  start?: string
  onClose: () => void
  onPick: (path: string) => void
  /**
   * 選んだ場所を「選ぶ」の前に確認する (手元のデータを入れる前に, 読めない理由や大きさの目安を出すため).
   * blocked なら「選ぶ」を押せない. 渡すと, Finder で選んだ場所もすぐには選ばず, 確認を出す
   */
  checkPicked?: (path: string) => Promise<PickedCheck>
}) {
  const api = useApi()
  const [dir, setDir] = useState(start)
  const [typed, setTyped] = useState('')
  // 開けないディレクトリの後も, 前の一覧と「上へ」を使えるように
  const listing = useQuery({
    queryKey: ['browse', dir],
    queryFn: () => api.browse(dir),
    placeholderData: keepPreviousData,
  })
  const [picked, setPicked] = useState<string | null>(null)
  // 「移動」で打った場所を調べている間 (まだ前のフォルダの一覧が出ている)
  const [moving, setMoving] = useState(false)
  const check = useQuery({
    queryKey: ['picked-check', picked],
    queryFn: () => checkPicked!(picked!),
    enabled: !!picked && !!checkPicked,
    // 選び直すたびに今のファイルを見る (置き直した後に古い結果を出さないため)
    staleTime: 0,
    gcTime: 0,
    retry: false,
  })
  // 確認が済むまでは選べない. 読めない場所と, 確認できない場所も選べない
  const checking =
    !!checkPicked && !!picked && (check.isPending || !!check.error || !!check.data?.blocked)
  const [missing, setMissing] = useState('')
  // 開いたらパスを打つ欄に focus を置く (打って移るのが最初の操作のため)
  const pathInput = useRef<HTMLInputElement>(null)
  // Finder のダイアログ (使えるかは起動の間は変わらないので 1 度だけ聞く. 聞けなければ出さない)
  const finder = useQuery({ queryKey: ['finder'], queryFn: api.finder, staleTime: Infinity })
  const choose = useMutation({ mutationFn: api.chooseInFinder })
  const stopFinder = useMutation({ mutationFn: api.stopFinder })
  const kinds: FinderKind[] = [
    ...(pickFiles ? ['file' as const] : []),
    ...(pickDirs ? ['folder' as const] : []),
  ]
  const waiting = choose.isPending
  // 待っている間にダイアログを閉じたら, Finder のダイアログも閉じる (外した後は結果を使わない)
  const waitingNow = useRef(false)
  useLayoutEffect(() => {
    waitingNow.current = waiting
  }, [waiting])
  useEffect(
    () => () => {
      if (waitingNow.current) void api.stopFinder().catch(() => undefined)
    },
    [api],
  )
  return (
    <Dialog title={title} onClose={onClose} initialFocus={pathInput}>
      {description && <div className="mb-3 text-xs text-ink-2">{description}</div>}
      <form
        className="mb-3 flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          // ディレクトリなら開き, ファイルならそれを選ぶ
          const value = typed.trim()
          if (!value) return
          setMissing('')
          // 打った場所を調べている間は, 前のフォルダを選べないようにする
          setMoving(true)
          api
            .browse(value)
            .then(
              () => setDir(value),
              () =>
                pickFiles
                  ? setPicked(value)
                  : setMissing(`${value} はフォルダではないか、開けません。`),
            )
            .finally(() => setMoving(false))
        }}
      >
        <label className="sr-only" htmlFor="picker-path">
          パス
        </label>
        <input
          ref={pathInput}
          id="picker-path"
          aria-invalid={!!missing}
          aria-describedby={missing ? 'picker-missing' : undefined}
          value={typed}
          onChange={(event) => setTyped(event.target.value)}
          placeholder={listing.data?.path ?? '~/'}
          className="h-8 flex-1 rounded-lg border border-line bg-surface px-2 font-mono text-sm"
        />
        <Button type="submit">移動</Button>
      </form>
      {/* 開けなかった場所 (API のエラー) はパスの欄に結ぶ */}
      {missing && (
        <div className="mb-2">
          <ErrorBox id="picker-missing" live={false} error={missing} />
        </div>
      )}
      {finder.data?.available && kinds.length > 0 && (
        <FinderButtons
          kinds={kinds}
          waiting={waiting}
          error={choose.error ?? stopFinder.error}
          onChoose={(kind) =>
            // 結果は呼び出しの callback で使う (ダイアログを外した後は呼ばれない)
            choose.mutate(kind, {
              onSuccess: (result) => {
                // 選び終えたので, この後に閉じても Finder を止めに行かない
                waitingNow.current = false
                if (result.path) {
                  if (checkPicked) setPicked(result.path)
                  else onPick(result.path)
                }
              },
            })
          }
          onStop={() => stopFinder.mutate()}
        />
      )}
      {/* ボタンは文字を折り返さず縮めない. 狭いときはパスを省き, それでも入らなければ行を折り返す */}
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <Button
          variant="ghost"
          icon={ArrowUp}
          className="shrink-0 whitespace-nowrap"
          disabled={!listing.data?.parent}
          onClick={() => listing.data?.parent && setDir(listing.data.parent)}
        >
          上へ
        </Button>
        <Button
          variant="ghost"
          icon={Home}
          className="shrink-0 whitespace-nowrap"
          onClick={() => setDir('~')}
        >
          ホーム
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono" title={listing.data?.path}>
          {listing.data?.path}
        </span>
        {/* 移った先の一覧が届くまでは前のフォルダの一覧なので選べない (前のフォルダを選ばないため) */}
        {pickDirs && listing.data && (
          <Button
            variant="ghost"
            className="ml-auto shrink-0 whitespace-nowrap"
            disabled={listing.isPlaceholderData || moving}
            onClick={() => setPicked(listing.data.path)}
          >
            このフォルダを選ぶ
          </Button>
        )}
      </div>
      {listing.isPending && <Spinner />}
      {listing.error && <ErrorBox error={listing.error} />}
      <ul
        aria-label="フォルダの中身"
        className="mb-4 max-h-72 relative overflow-auto rounded-lg border border-line"
      >
        {listing.data?.entries.map((entry) => {
          const selectable = entry.is_dir ? pickDirs : pickFiles
          return (
            <li key={entry.path} className="flex items-center">
              <button
                type="button"
                disabled={!selectable && !entry.is_dir}
                onClick={() => (selectable ? setPicked(entry.path) : setDir(entry.path))}
                onDoubleClick={() => entry.is_dir && setDir(entry.path)}
                className={clsx(
                  'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-surface-2 disabled:opacity-50',
                  picked === entry.path && 'bg-accent-soft',
                )}
              >
                {entry.project ? (
                  <Package size={14} className="text-accent" aria-hidden />
                ) : entry.dataset ? (
                  <Database size={14} className="text-accent" aria-hidden />
                ) : entry.is_dir ? (
                  <Folder size={14} className="text-accent" aria-hidden />
                ) : (
                  <File size={14} className="text-ink-3" aria-hidden />
                )}
                <span className="flex-1 truncate font-mono">{entry.name}</span>
                {entry.project && (
                  <span className="text-xs text-accent-text">学習のプロジェクト</span>
                )}
                {entry.dataset && <span className="text-xs text-accent-text">データセット</span>}
                {!entry.is_dir && (
                  <span className="text-xs text-ink-3">{formatBytes(entry.size)}</span>
                )}
              </button>
              {entry.is_dir && (
                <Button
                  variant="ghost"
                  className="mr-1 shrink-0"
                  aria-label={`${entry.name} を開く`}
                  onClick={() => setDir(entry.path)}
                >
                  開く
                </Button>
              )}
            </li>
          )
        })}
        {listing.data?.truncated && (
          <li className="px-3 py-2 text-xs text-ink-3">
            多いので、先頭の 1000 件だけを出しています。
          </li>
        )}
        {listing.data?.entries.length === 0 && (
          <li className="px-3 py-2 text-sm text-ink-3">空のフォルダです。</li>
        )}
      </ul>
      <div className="flex items-center gap-2">
        <span className="flex-1 truncate font-mono text-sm" aria-live="polite">
          {picked ?? (
            <>
              <span aria-hidden="true">-</span>
              <span className="sr-only">選んでいません</span>
            </>
          )}
        </span>
        <Button
          variant="primary"
          disabled={!picked || waiting || checking}
          onClick={() => picked && onPick(picked)}
        >
          選ぶ
        </Button>
      </div>
      {checkPicked && picked && (
        <div className="mt-2 space-y-1 text-xs" aria-live="polite">
          {check.isPending && <p className="text-ink-3">選んだデータを確認しています。</p>}
          {check.error && <ErrorBox error={check.error} live={false} />}
          {check.data?.messages.map((message) => (
            <p
              key={message.text}
              className={clsx(
                'flex items-start gap-1.5',
                message.tone === 'error' && 'text-critical-text',
                message.tone === 'warning' && 'text-warning-text',
                message.tone === 'info' && 'text-ink-2',
              )}
            >
              {message.tone === 'error' ? (
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              ) : message.tone === 'warning' ? (
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              ) : (
                <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              )}
              {message.text}
            </p>
          ))}
        </div>
      )}
    </Dialog>
  )
}

/** パスの欄と, ダイアログで選ぶボタン */
export function PathField({
  id,
  label,
  value,
  onChange,
  pickDirs,
  pickFiles,
  hint,
  inputRef,
}: {
  id: string
  label: string
  value: string
  onChange: (value: string) => void
  pickDirs?: boolean
  pickFiles?: boolean
  hint?: string
  /** パスの欄 (ダイアログの最初の focus に使う) */
  inputRef?: Ref<HTMLInputElement>
}) {
  const [open, setOpen] = useState(false)
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-ink-2">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          ref={inputRef}
          id={id}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 font-mono text-sm"
        />
        <Button onClick={() => setOpen(true)} data-return={id}>
          選ぶ
        </Button>
      </div>
      {hint && <p className="mt-1 text-xs text-ink-3">{hint}</p>}
      {open && (
        <PathPicker
          title={label}
          pickDirs={pickDirs}
          pickFiles={pickFiles}
          onClose={() => setOpen(false)}
          onPick={(path) => {
            onChange(path)
            setOpen(false)
          }}
        />
      )}
    </div>
  )
}
