import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckCircle2, Compass, FileInput, Plus, Sparkles } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { useApi } from '../../api/client'
import type { Problem, ProblemItem } from '../../api/types'
import { PathPicker } from '../../components/PathPicker'
import { Button, Card, EmptyState, ErrorBox, PageHeader, Spinner } from '../../components/common'
import { formatTime } from '../../lib/format'
import { useStage } from '../../lib/stage'

/** 一覧の行の状態 (渡せる, 機械学習を使わないで終えた, 直すところ, 途中) */
function Status({ item }: { item: ProblemItem }) {
  if (item.ready)
    return (
      <span className="inline-flex items-center gap-1 text-good-text">
        <CheckCircle2 size={14} aria-hidden />
        後続の段階に渡せる
      </span>
    )
  if (item.finished) return <span className="text-ink-2">機械学習を使わないで終えた</span>
  return (
    <span className="text-ink-3">
      答えた問い {item.progress.answered} / {item.progress.required}
      {item.errors > 0 && ` (直すところ ${item.errors})`}
    </span>
  )
}

/** 問題の一覧と, 新しく作る欄 */
export function ProblemsPage() {
  const api = useApi()
  const navigate = useNavigate()
  const { embedded, onProjectsChange, onProgressChange, prepareSampleData } = useStage()
  // 作るか取り込んだら, ML-Studio に一覧の変化を知らせて開く (開いた知らせは問題の設定の画面が出す).
  // 見本のデータを入れられなかった理由は, 問題の設定の画面に移動の state で渡す
  const opened = (view: Problem, sampleDataError?: string) => {
    onProjectsChange()
    onProgressChange()
    void navigate(
      `/problems/${view.id}`,
      sampleDataError ? { state: { sampleDataError } } : undefined,
    )
  }
  const items = useQuery({ queryKey: ['problems'], queryFn: api.problems })
  const info = useQuery({ queryKey: ['info'], queryFn: api.info })
  const [name, setName] = useState('')
  const [importing, setImporting] = useState(false)
  const create = useMutation({
    mutationFn: api.create,
    onSuccess: (view) => opened(view),
  })
  // 見本を開く. ML-Studio が見本のデータを用意する関数を渡していれば, 作った後に呼び, 返った場所を
  // 手元のデータとして入れる (失敗しても作った問題は開き, 理由を出す). 開くのは呼び出しの
  // callback (別の画面に移った後は開かない)
  const openExample = useMutation({
    mutationFn: async (example: string) => {
      const view = await api.create({ example })
      if (!prepareSampleData) return { view }
      try {
        const path = await prepareSampleData(example)
        if (path === null) return { view }
        return { view: await api.attachData(view.id, path) }
      } catch (error) {
        return { view, error: error instanceof Error ? error.message : String(error) }
      }
    },
  })
  const importProblem = useMutation({
    mutationFn: api.importProblem,
    onSuccess: (view) => opened(view),
  })
  return (
    <>
      <PageHeader
        title="問題の設定"
        subtitle="課題から始めて, どの部分を機械学習に任せると課題が解けるかを決める"
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card title="問題の一覧" padded={false}>
          {items.isPending && <Spinner />}
          {items.error && <ErrorBox error={items.error} live={false} />}
          {items.data?.length === 0 && (
            <div className="p-4">
              <EmptyState icon={Compass} title="まだ問題がありません" level={3}>
                {embedded ? (
                  <div className="flex flex-col gap-2 text-left">
                    <p>
                      まず「見本を開く」から試してください.{' '}
                      {prepareSampleData
                        ? '見本を開くとデータも入ります.'
                        : '見本のデータは make samples で作れます.'}
                    </p>
                    <ol aria-label="5 つの段階の流れ" className="list-decimal pl-5">
                      <li>
                        問題の設定:{' '}
                        {prepareSampleData
                          ? '見本を開き, 「書き出して次の段階へ」を押す'
                          : '見本を開き, 手元のデータを入れて「書き出して次の段階へ」を押す'}
                      </li>
                      <li>データの分析</li>
                      <li>モデルの作成・選定</li>
                      <li>学習・評価</li>
                      <li>推論</li>
                    </ol>
                    <p>自分の課題なら, 右の欄で名前を書いて作ります.</p>
                  </div>
                ) : (
                  '右の欄で名前を書いて作るか, 見本を開いてください.'
                )}
              </EmptyState>
            </div>
          )}
          {!!items.data?.length && (
            <ul aria-label="問題の一覧" className="divide-y divide-line">
              {items.data.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <Link
                    to={`/problems/${item.id}`}
                    className="min-w-0 flex-1 truncate font-medium text-accent-text hover:underline"
                  >
                    {item.name}
                  </Link>
                  <span className="text-sm">
                    <Status item={item} />
                  </span>
                  <span className="text-xs text-ink-3">{formatTime(item.updated_at)}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <div className="flex flex-col gap-6">
          <Card title="新しく作る">
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (name.trim()) create.mutate({ name: name.trim() })
              }}
              className="flex flex-col gap-2"
            >
              <label htmlFor="new-name" className="text-xs font-medium text-ink-2">
                問題の名前 (課題の言葉で. 例: 総菜を作る量, 計測からの形の再構成, 遊び続ける時間)
              </label>
              <input
                id="new-name"
                value={name}
                maxLength={80}
                onChange={(event) => setName(event.target.value)}
                className="h-8 rounded-lg border border-line bg-surface px-2 text-sm"
              />
              <Button
                type="submit"
                variant="primary"
                icon={Plus}
                disabled={!name.trim() || create.isPending || openExample.isPending}
              >
                作る
              </Button>
            </form>
            {create.error && <ErrorBox error={create.error} />}
          </Card>
          <Card title="見本を開く">
            <p className="mb-3 text-xs text-ink-2">
              架空の課題で答えを埋めた見本. 開くとコピーが一覧に入る (元の見本は変わらない).
              同じ名前が一覧にあれば「名前 (2)」のように番号を付ける.
            </p>
            <div className="flex flex-col gap-2">
              {info.data?.examples.map((example) => (
                <Button
                  key={example}
                  icon={Sparkles}
                  className="h-auto min-h-8 justify-start py-1.5 text-left"
                  disabled={create.isPending || openExample.isPending}
                  onClick={() =>
                    openExample.mutate(example, {
                      onSuccess: ({ view, error }) => opened(view, error),
                    })
                  }
                >
                  {example}
                </Button>
              ))}
            </div>
            <p role="status" className="mt-2 text-xs text-ink-3">
              {openExample.isPending && prepareSampleData ? '見本のデータを用意しています…' : ''}
            </p>
            {openExample.error && (
              <div className="mt-2">
                <ErrorBox error={openExample.error} />
              </div>
            )}
          </Card>
          <Card title="ファイルから取り込む">
            <p className="mb-3 text-xs text-ink-2">
              書き出した problem.yaml (かそれが入ったフォルダ) をコピーして取り込む.
            </p>
            <Button icon={FileInput} onClick={() => setImporting(true)}>
              problem.yaml を選ぶ
            </Button>
            {importProblem.error && <ErrorBox error={importProblem.error} />}
          </Card>
        </div>
      </div>
      {importing && (
        <PathPicker
          title="problem.yaml を選ぶ"
          onClose={() => setImporting(false)}
          onPick={(path) => {
            setImporting(false)
            importProblem.mutate(path)
          }}
        />
      )}
    </>
  )
}
