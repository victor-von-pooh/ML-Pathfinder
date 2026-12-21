import { useMutation, useQuery } from '@tanstack/react-query'
import { Compass, FileInput, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { useApi } from '../../api/client'
import type { Problem, ProblemItem } from '../../api/types'
import { PathPicker } from '../../components/PathPicker'
import {
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorBox,
  PageHeader,
  Spinner,
} from '../../components/common'
import { formatTime, nextSectionText } from '../../lib/format'
import { STAGE_NAMES, useStage } from '../../lib/stage'
import { RepositoryImport } from './RepositoryImport'

/** ML-Studio のチュートリアル (初めて触る人が問題を作って 5 つの段階を通す手順) */
const TUTORIAL_URL = 'https://github.com/victor-von-pooh/ML-Studio/blob/main/docs/TUTORIAL.md'

/** 一覧の行の状態 (渡せる, 機械学習を使わないで終えた, 直すところ, 途中) */
function Status({ item }: { item: ProblemItem }) {
  if (item.ready) return <Badge tone="done">後続の段階に渡せる</Badge>
  if (item.finished) return <Badge tone="todo">機械学習を使わないで終えた</Badge>
  return (
    <span className="inline-flex flex-wrap items-center gap-2 text-ink-3">
      {/* 止まる節と, 書き出しに要る問いの残りの数で出す (要点の進み具合と同じ) */}
      {nextSectionText(
        item.through,
        item.left,
        item.progress.sections.length,
        item.progress.answered > 0,
      )}
      {item.errors > 0 && <Badge tone="fail">直すところ {item.errors}</Badge>}
    </span>
  )
}

/** 問題の一覧と, 新しく作る欄 */
export function ProblemsPage() {
  const api = useApi()
  const navigate = useNavigate()
  const { embedded, onProjectsChange, onProgressChange } = useStage()
  // 作るか取り込んだら, ML-Studio に一覧の変化を通知して開く (開いた通知は問題の設定の画面が出す)
  const notify = () => {
    onProjectsChange()
    onProgressChange()
  }
  const open = (view: Problem) => void navigate(`/problems/${view.id}`)
  const opened = (view: Problem) => {
    notify()
    open(view)
  }
  const items = useQuery({ queryKey: ['problems'], queryFn: api.problems })
  const [name, setName] = useState('')
  const [importing, setImporting] = useState(false)
  const create = useMutation({
    mutationFn: api.create,
    onSuccess: (view) => opened(view),
  })
  const importProblem = useMutation({
    mutationFn: api.importProblem,
    onSuccess: (view) => opened(view),
  })
  return (
    <>
      <PageHeader
        title={STAGE_NAMES.problem}
        subtitle="課題から始めて、機械学習に任せる所を決める。"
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
                      初めてなら{' '}
                      <a
                        href={TUTORIAL_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent-text underline"
                      >
                        ML-Studio のチュートリアル
                      </a>{' '}
                      の順に、傘を持っていくかを決める問題を作って試してください。
                    </p>
                    <ol aria-label="5 つの段階の流れ" className="list-decimal pl-5">
                      <li>
                        {STAGE_NAMES.problem}:
                        問題を作り、手元のデータを入れて問いに答える。答えがそろったら「書き出す」を押す。
                      </li>
                      <li>{STAGE_NAMES.data}</li>
                      <li>{STAGE_NAMES.model}</li>
                      <li>{STAGE_NAMES.train}</li>
                      <li>{STAGE_NAMES.infer}</li>
                    </ol>
                    <p>自分の課題なら、右の欄で名前を書いて作ります。</p>
                  </div>
                ) : (
                  '右の欄で名前を書いて作るか、書き出した problem.yaml を取り込むか、リポジトリの ml-studio フォルダから作ってください。'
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
                問題の名前 (課題の言葉で。例: 総菜を作る量、計測からの形の再構成、遊び続ける時間)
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
                disabled={!name.trim() || create.isPending}
              >
                作る
              </Button>
            </form>
            {create.error && <ErrorBox error={create.error} />}
          </Card>
          <Card title="ファイルから取り込む">
            <p className="mb-3 text-xs text-ink-2">
              書き出した problem.yaml (かそれが入ったフォルダ) を、コピーして取り込みます。
            </p>
            <Button icon={FileInput} onClick={() => setImporting(true)}>
              problem.yaml を選ぶ
            </Button>
            {importProblem.error && <ErrorBox error={importProblem.error} />}
          </Card>
          <Card title="リポジトリから作る">
            <RepositoryImport onCreated={notify} onOpen={open} />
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
