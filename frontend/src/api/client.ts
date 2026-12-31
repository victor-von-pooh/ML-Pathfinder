import { createContext, useContext } from 'react'

import { errorText, fetchApi } from '../components/common-utils'

import type {
  Advice,
  DataCheck,
  FinderInfo,
  FinderKind,
  FinderResult,
  Info,
  Insight,
  Listing,
  Names,
  Problem,
  ProblemItem,
  ProjectResult,
  RepositoryListing,
  RepositoryProblem,
  RereadResult,
  Sensitivity,
  ShapeResult,
  StageProgress,
} from './types'

/** API がエラーを返したときの例外 */
export class ApiError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** エラーの応答から画面の文を作る (本文が JSON でなければ状態の番号と文. 500 以上は日本語の文) */
async function readError(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => undefined)
  return errorText(response.status, response.statusText, body)
}

/** JSON の API を呼ぶ (サーバーに接続できないときは日本語の文の Error) */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetchApi(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  if (!response.ok) {
    throw new ApiError(response.status, await readError(response))
  }
  // 中身の無い応答 (消した場合の 204) は undefined
  if (response.status === 204) return undefined as T
  return (await response.json()) as T
}

/** 段の番号の検索の引数 (段が 1 つの問題では付けない) */
const partQuery = (part?: number | null) =>
  part === undefined || part === null ? '' : `?part=${part}`

const json = (method: string, body: unknown): RequestInit => ({
  method,
  body: JSON.stringify(body),
})

/**
 * API の頭 (単独では `/api`, ML-Studio に載せたときは `/api/problem` など) の下に送る呼び出す関数のまとまりを作る
 *
 * @param base - API の頭 (末尾の `/` は無し)
 */
export function createApi(base: string) {
  return {
    info: () => request<Info>(`${base}/info`),
    /** 画面に出す名前の表 (前処理の手順の名前は ML-EDA から) */
    names: () => request<Names>(`${base}/names`),
    browse: (path: string) => request<Listing>(`${base}/browse?path=${encodeURIComponent(path)}`),
    finder: () => request<FinderInfo>(`${base}/finder`),
    // Finder のダイアログを開く (選ぶか閉じるまで返らない)
    chooseInFinder: (kind: FinderKind) =>
      request<FinderResult>(`${base}/finder`, json('POST', { kind })),
    // 開いている Finder のダイアログを閉じる (待っている chooseInFinder は null を返す)
    stopFinder: () => request<{ stopped: boolean }>(`${base}/finder`, { method: 'DELETE' }),
    // 手元のデータを入れる前の確認 (コピーも読み込みもしない)
    checkData: (path: string) => request<DataCheck>(`${base}/data/check`, json('POST', { path })),
    problems: () => request<ProblemItem[]>(`${base}/problems`),
    problem: (id: string) => request<Problem>(`${base}/problems/${id}`),
    problemVersion: (id: string) => request<{ version: string }>(`${base}/problems/${id}/version`),
    create: (body: { name?: string; example?: string }) =>
      request<Problem>(`${base}/problems`, json('POST', body)),
    importProblem: (path: string) =>
      request<Problem>(`${base}/problems/import`, json('POST', { path })),
    // リポジトリの ml-studio フォルダに置いた問題のファイルを並べる
    repository: (path: string) =>
      request<RepositoryListing>(`${base}/repository?path=${encodeURIComponent(path)}`),
    // ml-studio フォルダの中のファイルから問題を作る (保存場所へのコピー)
    createFromRepository: (body: { path: string; file: string }) =>
      request<RepositoryProblem>(`${base}/problems/repository`, json('POST', body)),
    answer: (id: string, question: string, value: unknown) =>
      request<Problem>(`${base}/problems/${id}/answers`, json('PUT', { id: question, value })),
    // 迷っている問いに何を入れるとよいかを LLM に質問する (答えは変えない. 返るまで数秒から 30 秒ほど)
    advise: (id: string, question: string, message: string) =>
      request<Advice>(`${base}/problems/${id}/advice`, json('POST', { id: question, message })),
    // 流れで問う任意の問いに「答えない」を選んだことを記録する (答えは変えない)
    decline: (id: string, question: string) =>
      request<Problem>(`${base}/problems/${id}/declined`, json('POST', { id: question })),
    rename: (id: string, name: string) =>
      request<Problem>(`${base}/problems/${id}/name`, json('PUT', { name })),
    // 段に分けた問題では段の番号 (part) を付ける
    // 読み方の設定 (options) は「読み方を決める」で選んだもの (無ければ ML-EDA の推定のまま)
    attachData: (
      id: string,
      path: string,
      part?: number | null,
      options?: Record<string, unknown> | null,
    ) =>
      request<Problem>(
        `${base}/problems/${id}/data`,
        json('POST', { path, part, ...(options ? { options } : {}) }),
      ),
    // 入れたデータを今の答えに合わせて読み直す (変わった項目の文も返す)
    rereadData: (id: string, part?: number | null) =>
      request<RereadResult>(`${base}/problems/${id}/data/reread`, json('POST', { part })),
    // CSV の読み方の案 (場所が無ければ入れたデータから. 今の読み方も返す)
    shape: (id: string, path?: string | null, part?: number | null) =>
      request<ShapeResult>(
        `${base}/problems/${id}/shape`,
        json('POST', { ...(path ? { path } : {}), part }),
      ),
    detachData: (id: string, part?: number | null) =>
      request<Problem>(`${base}/problems/${id}/data${partQuery(part)}`, { method: 'DELETE' }),
    insight: (id: string, part?: number | null) =>
      request<Insight>(`${base}/problems/${id}/insight${partQuery(part)}`),
    // 場所が無ければ入れたデータから読む
    readColumns: (id: string, path?: string, part?: number | null) =>
      request<Problem>(
        `${base}/problems/${id}/columns`,
        json('POST', { ...(path ? { path } : {}), part }),
      ),
    addPart: (id: string, name: string) =>
      request<Problem>(`${base}/problems/${id}/parts`, json('POST', { name })),
    removePart: (id: string, index: number) =>
      request<Problem>(`${base}/problems/${id}/parts/${index}`, { method: 'DELETE' }),
    /** 段の型を選ぶ (null は型を外して 1 つずつ答える形) */
    choosePartType: (id: string, index: number, type: string | null) =>
      request<Problem>(`${base}/problems/${id}/parts/${index}/type`, json('PUT', { type })),
    sensitivity: (id: string, ranges: Record<string, [number, number]>, points: number) =>
      request<Sensitivity>(`${base}/problems/${id}/sensitivity`, json('POST', { ranges, points })),
    writeProject: (
      id: string,
      body: {
        path: string
        name?: string
        overwrite?: boolean
        accept_errors?: boolean
        part?: number | null
      },
    ) => request<ProjectResult>(`${base}/problems/${id}/project`, json('POST', body)),
    // 段階の進捗 (書き出しが済んだか, 古いかを見るため)
    progress: (id: string) =>
      request<StageProgress>(`${base}/progress?problem=${encodeURIComponent(id)}`),
    remove: (id: string) => request<void>(`${base}/problems/${id}`, { method: 'DELETE' }),
    downloadUrl: (id: string) => `${base}/problems/${id}/download`,
  }
}

/** 呼び出す関数のまとまりの型 */
export type Api = ReturnType<typeof createApi>

/** ルートの部品が決めた呼び出す関数のまとまり (部品の外では単独の頭 `/api`) */
export const ApiContext = createContext<Api>(createApi('/api'))

/** ルートの部品が決めた API の頭の下に送る呼び出す関数のまとまりを使う */
export function useApi(): Api {
  return useContext(ApiContext)
}
