import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { Finding, Problem, Question } from '../../api/types'
import { StageContext, type StageValue } from '../../lib/stage'
import { defaultProjectPath, hasReplacedSymbols, projectFolderName } from '../../lib/projectFolder'
import { ProjectDialog } from './ProjectDialog'

/** 正解の種類の問い (受け渡しの値が無くても答えから読む) */
const KIND: Question = {
  id: 'ml.parts.0.target.kind',
  section: 5,
  kind: 'choice',
  title: '正解の種類は',
  help: '',
  required: true,
  choices: [],
  value: 'mask',
  answered: true,
  applies: true,
  multiline: false,
}

/** 課題の持ち主の問い (確認の項目の場所の題) */
const OWNER: Question = { ...KIND, id: 'issue.owner', section: 1, title: '誰の課題ですか' }

/** 直すところが残る (受け渡せないが組める) 問題の設定 */
function problemWith(errors: Finding[]): Problem {
  return {
    id: '0123456789ab',
    name: '試し',
    created_at: null,
    updated_at: null,
    uses_ml: true,
    questions: [KIND, OWNER],
    progress: { answered: 0, required: 0, sections: [] },
    findings: errors,
    summary: [],
    handoff: null,
    handoff_error: '直すところが残っています',
    requires: [],
    ready: false,
    exportable: true,
    export_error: null,
    skeleton_type: 'items',
    data_table: false,
    open_errors: errors,
    finished: false,
    file_version: 2,
    version: 'x',
    through: 0,
    left: 0,
    parts: [],
  }
}

/** 書き出しの API に送った内容 (/api/names と /api/info への呼び出しは除く. まだ呼ばれていなければエラーを投げる) */
function exportInit(fetchMock: ReturnType<typeof vi.fn>): RequestInit {
  const calls = fetchMock.mock.calls as unknown as [string, RequestInit][]
  const call = calls.find(([url]) => !url.endsWith('/names') && !url.endsWith('/info'))
  if (!call) throw new Error('書き出しをまだ呼んでいません')
  return call[1]
}

/** ダイアログを描く (問い合わせの部品で包む) */
function renderDialog(problem: Problem, reviews?: Finding[]) {
  const client = new QueryClient()
  return render(
    <QueryClientProvider client={client}>
      <ProjectDialog problem={problem} onClose={() => undefined} reviews={reviews} />
    </QueryClientProvider>,
  )
}

beforeAll(() => {
  // jsdom の dialog は showModal を持たない
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) {
    this.setAttribute('open', '')
  }
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ProjectDialog', () => {
  it('手順が届く課題では, その手順と実験の名前をそのまま出し, 段階の名前を押すと移る', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/project')
          ? Response.json({
              path: '/work/a',
              files: ['train.py'],
              project: { path: '/work/a' },
            })
          : Response.json({ steps: {} }),
      ),
    )
    const onStageChange = vi.fn()
    const problem: Problem = {
      ...problemWith([]),
      skeleton_type: 'compose',
      default_name: 'compose',
      next_steps: [{ stage: 'train', text: '学習のコードを実行します。', optional: false }],
    }
    render(
      <StageContext.Provider
        value={{ onStageChange, onProgressChange: vi.fn() } as unknown as StageValue}
      >
        <QueryClientProvider client={new QueryClient()}>
          <ProjectDialog problem={problem} onClose={() => undefined} />
        </QueryClientProvider>
      </StageContext.Provider>,
    )
    expect(screen.getByLabelText('実験の名前 (任意。省略すると compose)')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/work/a' } })
    fireEvent.click(screen.getByRole('button', { name: /^書き出す$/ }))

    expect(await screen.findByText(/学習のコードを実行します/)).toBeInTheDocument()
    expect(screen.queryByText(/models\/model.yaml/)).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '学習・評価', hidden: true }))
    expect(onStageChange).toHaveBeenCalledWith('train')
  })

  it('式で組み立てる課題は, 手順が届かないときに列の予測の手順を出さない', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/project')
          ? Response.json({ path: '/work/a', files: ['train.py'], project: { path: '/work/a' } })
          : Response.json({ steps: {} }),
      ),
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectDialog
          problem={{ ...problemWith([]), skeleton_type: 'compose', next_steps: null }}
          onClose={() => undefined}
        />
      </QueryClientProvider>,
    )
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/work/a' } })
    fireEvent.click(screen.getByRole('button', { name: /^書き出す$/ }))

    expect(
      await screen.findByText('手順は、書き出した README.md を見てください。'),
    ).toBeInTheDocument()
    expect(screen.queryByText(/models\/model.yaml/)).not.toBeInTheDocument()
  })

  it('書き出す場所の既定は /api/info の projects_dir の下にし, 読むまでは書き出せない', async () => {
    // 環境変数で変えた書き出し先 (ホームの下とホームの外)
    let resolveInfo: (value: Response) => void = () => undefined
    const fetchMock = vi.fn((url: string) =>
      url.endsWith('/info')
        ? new Promise<Response>((resolve) => {
            resolveInfo = resolve
          })
        : Promise.resolve(Response.json({ steps: {} })),
    )
    vi.stubGlobal('fetch', fetchMock)
    const problem = { ...problemWith([]), name: '解約' }
    const { unmount } = renderDialog(problem)
    const path = screen.getByLabelText(/書き出すフォルダ/) as HTMLInputElement
    const submit = screen.getByRole('button', { name: /^書き出す$/ })
    // 読んでいる間は押せない (ホームの下の既定に書き出さないため)
    expect(submit).toBeDisabled()
    resolveInfo(Response.json({ home: '/home/me', projects_dir: '/home/me/work/projects' }))
    await waitFor(() => expect(path.value).toBe('~/work/projects/解約'))
    expect(submit).toBeEnabled()
    unmount()

    // ホームの外はそのままのパス
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/info')
          ? Response.json({ home: '/home/me', projects_dir: '/data/projects' })
          : Response.json({ steps: {} }),
      ),
    )
    renderDialog(problem)
    const other = screen.getByLabelText(/書き出すフォルダ/) as HTMLInputElement
    await waitFor(() => expect(other.value).toBe('/data/projects/解約'))
  })

  it('書き出すディレクトリの既定の場所と, その意味の一文を出す', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectDialog problem={problemWith([])} onClose={() => undefined} />
      </QueryClientProvider>,
    )
    const path = screen.getByLabelText(/書き出すフォルダ/) as HTMLInputElement
    expect(path.value).toMatch(/^~\/ml-projects\/[^/]+$/)
    expect(
      screen.getByText(/後続の段階は問題の記録から場所を読むので、入力し直す必要はありません/),
    ).toBeInTheDocument()
    expect(screen.getByLabelText(/実験の名前/)).toBeInTheDocument()
    // 名前に記号が無ければ, 替えた理由は出さない
    expect(screen.queryByText(/フォルダ名に使えないもの/)).toBeNull()
  })

  it('名前の記号をフォルダ名で替えたときは, その理由を欄の下に出す', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectDialog
          problem={{ ...problemWith([]), name: '解約の引き止め (2)' }}
          onClose={() => undefined}
        />
      </QueryClientProvider>,
    )
    const path = screen.getByLabelText(/書き出すフォルダ/) as HTMLInputElement
    expect(path.value).toBe('~/ml-projects/解約の引き止め 2')
    const note = /名前の記号のうち、フォルダ名に使えないものは「-」に替えるか取り除いています。/
    expect(screen.getByText(note)).toBeInTheDocument()
    // 自分で場所を変えたら出さない
    fireEvent.change(path, { target: { value: '/x' } })
    expect(screen.queryByText(note)).toBeNull()
  })

  it('書き出し済みの問題は記録の場所を既定にする', () => {
    const problem = {
      ...problemWith([]),
      project: { path: '/data/out', dataset: null, model_spec: null },
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProjectDialog problem={problem} onClose={() => undefined} />
      </QueryClientProvider>,
    )
    expect(screen.getByLabelText(/書き出すフォルダ/)).toHaveValue('/data/out')
  })

  it('前に書き出した場所では, 書き出し直すには上書きの印が要ると出す', () => {
    const problem = {
      ...problemWith([]),
      project: { path: '/data/out', dataset: null, model_spec: null },
    }
    renderDialog(problem)
    const note = /前に書き出したファイルがあります。書き出し直すには「上書きする」に印を付けて/
    const overwrite = screen.getByRole('checkbox', { name: /を上書きする/ })
    expect(screen.getByText(note)).toBeInTheDocument()
    expect(overwrite).toHaveAccessibleDescription(note)

    // 印を付けるか, 別の場所にすると消える
    fireEvent.click(overwrite)
    expect(screen.queryByText(note)).toBeNull()
    fireEvent.click(overwrite)
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/data/new' } })
    expect(screen.queryByText(note)).toBeNull()
  })

  it('既にあるファイルで断られたら, 上書きの印を付けるよう案内する', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ detail: 'train.py が既にあります。' }, { status: 400 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    renderDialog(problemWith([]))
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/x' } })
    fireEvent.click(screen.getByRole('button', { name: /書き出す/ }))
    const note = /同じ名前のファイルがあるので書き出せませんでした。上書きしてよければ/
    expect(await screen.findByText(note)).toBeInTheDocument()

    // 印を付けると案内は消える
    fireEvent.click(screen.getByRole('checkbox', { name: /を上書きする/ }))
    expect(screen.queryByText(note)).toBeNull()
  })

  it('フォルダ名は安全な文字だけにし, 長さを抑える', () => {
    expect(projectFolderName('あ'.repeat(100))).toHaveLength(60)
    expect(projectFolderName('解約の引き止め (2)')).toBe('解約の引き止め 2')
    // 空白は残す (段の名前を足した既定の場所も読める形に)
    expect(projectFolderName('3 日後に折り畳み傘を持っていくか 1 段目')).toBe(
      '3 日後に折り畳み傘を持っていくか 1 段目',
    )
    expect(projectFolderName(' a\t\tb / c. ')).toBe('a b c')
    // 記号があるか (全角の英数字と空白は NFKC で直るので, 替えたと見せない)
    expect(hasReplacedSymbols('解約の引き止め (2)')).toBe(true)
    expect(hasReplacedSymbols('ｖ１　住宅_価格-予測')).toBe(false)
    expect(projectFolderName('a-b_c')).toBe('a-b_c')
    expect(projectFolderName('../a/b')).toBe('a-b')
    expect(projectFolderName('  ')).toBe('problem')
    // 書き出し済みなら記録の場所. 記録が空か相対パス (壊れている) なら名前から作った場所
    expect(defaultProjectPath({ name: 'a', project: { path: '/p/x' } })).toBe('/p/x')
    expect(defaultProjectPath({ name: 'a', project: { path: '' } })).toBe('~/ml-projects/a')
    expect(defaultProjectPath({ name: 'a', project: { path: 'rel/x' } })).toBe('~/ml-projects/a')
    expect(defaultProjectPath({ name: 'a', project: null })).toBe('~/ml-projects/a')
    expect(defaultProjectPath({ name: 'a', project: null }, '/data/p')).toBe('/data/p/a')
    expect(defaultProjectPath({ name: 'a', project: { path: '/x' } }, '/data/p')).toBe('/x')
  })

  it('開くと書き出すディレクトリの欄に focus を置き, 書き出す途中は閉じない', async () => {
    let finish: (response: Response) => void = () => undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (finish = resolve))),
    )
    const client = new QueryClient()
    const onClose = vi.fn()
    render(
      <QueryClientProvider client={client}>
        <ProjectDialog problem={problemWith([])} onClose={onClose} />
      </QueryClientProvider>,
    )
    const dialog = screen.getByRole('dialog', { name: '学習のプロジェクトを書き出す' })
    const path = screen.getByLabelText(/書き出すフォルダ/)
    expect(path).toHaveFocus()

    // 書き出す途中は閉じるのボタンを押せず, Esc でも閉じない
    fireEvent.change(path, { target: { value: '/x' } })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    const closes = screen.getAllByRole('button', { name: '閉じる' })
    await waitFor(() => closes.forEach((close) => expect(close).toBeDisabled()))
    // Esc の通知 (cancel) はブラウザに閉じさせない (既定の動きを止める)
    const cancel = new Event('cancel', { cancelable: true })
    fireEvent(dialog, cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(onClose).not.toHaveBeenCalled()

    // 終わると閉じられる
    finish(Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }))
    await waitFor(() => closes.forEach((close) => expect(close).toBeEnabled()))
    fireEvent.click(closes[0]!)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('直すところが残れば一覧を出し, 確かめたときだけ accept_errors を送る', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    renderDialog(problemWith([{ level: 'error', id: 'issue.owner', message: '答えてください' }]))

    // 一覧と, 答えから読んだ正解の種類 (画像の領域) の説明
    const list = screen.getByRole('list', { name: '残っている直すところ' })
    expect(list).toHaveTextContent('1. 誰の課題ですか: 答えてください')
    expect(screen.getByLabelText(/実験の名前/)).toBeInTheDocument()
    expect(screen.getByText(/正解の種類と役割から/)).toBeInTheDocument()

    // 確かめるまで押せない
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    const submit = screen.getByRole('button', { name: '書き出す' })
    expect(submit).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    const accepted = screen.getByRole('button', { name: '直すところが残ったまま書き出す' })
    expect(accepted).toBeEnabled()
    fireEvent.click(accepted)
    const init = await waitFor(() => exportInit(fetchMock))
    expect(JSON.parse(String(init.body))).toMatchObject({ path: '/x', accept_errors: true })

    // 書き出した後は, 場所などを変えるまで押せない. 領域の推論パッケージも確かめて書き出したと添える
    expect(await screen.findByRole('button', { name: '書き出し済み' })).toBeDisabled()
    expect(screen.getByText(/inference\/ に推論パッケージを作るので/)).toHaveTextContent(
      'README.md の最後の一覧を直すまで問題にはつながりません',
    )
  })

  it('まだ答えていない問いは直すところと呼ばず, 問いの題だけを別の一覧に出す', () => {
    // 答えの無い必須の問いに付いた催促は, まだ答えていない問い
    const empty: Question = { ...OWNER, value: null, answered: false }
    const problem = {
      ...problemWith([{ level: 'error', id: 'issue.owner', message: '答えてください' }]),
      questions: [KIND, empty],
    }
    const { unmount } = renderDialog(problem)
    expect(
      screen.getByRole('heading', { name: 'まだ答えていない問いが 1 問あります' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'まだ答えていない問い' })).toHaveTextContent(
      '1. 誰の課題ですか',
    )
    expect(screen.queryByRole('list', { name: '残っている直すところ' })).toBeNull()
    expect(screen.queryByText(/直すところ/)).toBeNull()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    expect(
      screen.getByRole('button', { name: '答えていない問いが残ったまま書き出す' }),
    ).toBeEnabled()
    unmount()

    // 食い違いの確認が一緒に残れば, 両方の数を見出しに出す
    renderDialog({
      ...problem,
      open_errors: [
        ...problem.open_errors,
        { level: 'error', id: 'data', message: '項目の形が合いません。' },
      ],
    })
    expect(
      screen.getByRole('heading', {
        name: '直すところが 1 件、まだ答えていない問いが 1 問あります',
      }),
    ).toBeInTheDocument()
    expect(screen.getByRole('list', { name: '残っている直すところ' })).toHaveTextContent(
      'data: 項目の形が合いません。',
    )
  })

  it('ファイルの組では損得と制約の注意を出さない', () => {
    renderDialog(
      problemWith([{ level: 'error', id: 'action.decision.value', message: '数を答えてください' }]),
    )
    expect(screen.getByText(/渡す値を作れず/)).toBeInTheDocument()
    expect(screen.queryByText(/既定値を付けずに/)).toBeNull()
  })

  it('作るで画像は, 画像の生成の次にすることを出し, 損得と制約の注意を出さない', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'generate' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.value', message: '数を答えてください' },
    ])
    renderDialog({
      ...problem,
      skeleton_type: 'generate',
      data_table: false,
      questions: [{ ...KIND, value: 'image' }, role, OWNER],
    })
    expect(screen.getByText(/正解の種類と役割から/)).toBeInTheDocument()
    expect(screen.queryByText(/既定値を付けずに/)).toBeNull()

    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(await screen.findByText(/目的変数の無いレシピ/)).toBeInTheDocument()
    expect(screen.getByText(/件数と種で画像を作る/)).toHaveTextContent(
      'README.md の最後の一覧を直すまで問題にはつながりません',
    )
    expect(screen.queryByText(/意思決定の既定値は付かない/)).toBeNull()
  })

  it('部品の組の型は, 文, 時間の区間, 雑音を除いた音声, 数値の配列を出す課題の次にすることを出し, 損得と制約の注意も出す', async () => {
    // 手順の名前はバックエンド (/api/names) から読む
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/names')
        ? Response.json({
            steps: {
              segment_frames: '区間を刻みごとのクラスに変換',
              align_audio: '正解の音声を入力にそろえる',
              align_array: '正解の配列をそろえる',
            },
          })
        : Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const problem = problemWith([
      { level: 'error', id: 'action.decision.value', message: '数を答えてください' },
    ])
    renderDialog({ ...problem, skeleton_type: 'assembly', data_table: false })
    expect(screen.getByText(/正解の種類と役割から/)).toBeInTheDocument()
    expect(screen.getByText(/既定値を付けずに/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(await screen.findByText(/tokenizer で番号にする手順/)).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByText(/tokenizer で番号にする手順/)).toHaveTextContent(
        '正解の区間に「区間を刻みごとのクラスに変換」の手順をかけ',
      ),
    )
    expect(screen.getByText(/tokenizer で番号にする手順/)).toHaveTextContent(
      '音声の長さに合わせて変えてください',
    )
    expect(screen.getByText(/tokenizer で番号にする手順/)).toHaveTextContent(
      '正解の音声に「正解の音声を入力にそろえる」の手順をかけ',
    )
    expect(screen.getByText(/tokenizer で番号にする手順/)).toHaveTextContent(
      '正解の配列に「正解の配列をそろえる」の手順をかけ、入力をチャンネルごとに標準化する',
    )
    expect(screen.getByText(/手を加える前の学習済みのモデルとも比べます/)).toHaveTextContent(
      '入力をそのまま返すモデルと比べます',
    )
    expect(screen.getByText(/手を加える前の学習済みのモデルとも比べます/)).toHaveTextContent(
      '数値の配列を出す課題では、位置ごとの平均を返すモデルなどと比べます',
    )
    expect(screen.getByText(/意思決定の既定値は付きません/)).toBeInTheDocument()
  })

  it('作るで表は, 表の生成の次にすることを出し, 損得と制約の注意を出さない', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'generate' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.value', message: '数を答えてください' },
    ])
    renderDialog({
      ...problem,
      skeleton_type: 'table',
      data_table: false,
      questions: [{ ...KIND, value: 'table' }, role, OWNER],
    })
    expect(screen.getByText(/正解の種類と役割から/)).toBeInTheDocument()
    expect(screen.queryByText(/既定値を付けずに/)).toBeNull()

    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(await screen.findByText(/データの分析の段階で表を読み/)).toBeInTheDocument()
    expect(screen.getByText(/diffusion_denoiser/)).toBeInTheDocument()
    expect(screen.getByText(/列ごとの分布の近さ/)).toHaveTextContent('小さいほど良い')
    expect(screen.getByText(/行の数と種で表を作る/)).toHaveTextContent(
      'README.md の最後の一覧を直すまで問題にはつながりません',
    )
    // 列の予測の手順と画像の生成の手順は出さない
    expect(screen.queryByText(/右の「データの分析」の値/)).toBeNull()
    expect(screen.queryByText(/画像を作る/)).toBeNull()
    expect(screen.queryByText(/意思決定の既定値は付かない/)).toBeNull()
  })

  it('並べるは, 並べるの次にすることと品物の列の実験の名前を出し, 損得と制約の注意を出さない', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'rank' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.value', message: '数を答えてください' },
    ])
    // 並べるは正解の種類の問いが要らない (型が並べるならランキングの説明)
    renderDialog({
      ...problem,
      skeleton_type: 'rank',
      data_table: false,
      questions: [{ ...KIND, applies: false }, role, method, OWNER],
    })
    expect(screen.getByText(/アイテムの列と役割から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(await screen.findByText(/反応の表 \(1 行が 1 つの反応/)).toBeInTheDocument()
    expect(screen.getByText(/two_tower_retrieval/)).toBeInTheDocument()
    expect(screen.getByText(/Recall@K と NDCG/)).toHaveTextContent('人気順と比べます')
    expect(screen.getByText(/推論パッケージを実験の inference\/ に作る/)).toHaveTextContent(
      'README.md の最後の一覧を直すまで問題にはつながりません',
    )
    // 列の予測の手順と, 他の型の inference/ の登録は出さない
    expect(screen.queryByText(/右の「データの分析」の値/)).toBeNull()
    expect(screen.queryByText(/inference\/ は登録できる/)).toBeNull()
    expect(screen.queryByText(/意思決定の既定値は付かない/)).toBeNull()
  })

  it('まとめるは, まとめるの次にすることと群の数の実験の名前を出し, 損得と制約の注意を出さない', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'group' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.value', message: '数を答えてください' },
    ])
    renderDialog({
      ...problem,
      skeleton_type: 'group',
      data_table: false,
      questions: [{ ...KIND, applies: false }, role, method, OWNER],
    })
    expect(screen.getByText(/役割とグループの数から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(await screen.findByText(/グループ分けする表 \(1 行が 1 つの対象/)).toBeInTheDocument()
    expect(screen.getByText(/contrastive_encoder/)).toBeInTheDocument()
    expect(screen.getByText(/シルエット係数 \(大きいほど良い\)/)).toHaveTextContent(
      'グループの要約',
    )
    expect(screen.getByText(/推論パッケージは作りません/)).toHaveTextContent(
      'README.md の最後の一覧を直すまで問題にはつながりません',
    )
    // 列の予測の手順と, 他の型の inference/ の登録は出さない
    expect(screen.queryByText(/右の「データの分析」の値/)).toBeNull()
    expect(screen.queryByText(/inference\/ は登録できる/)).toBeNull()
    expect(screen.queryByText(/意思決定の既定値は付かない/)).toBeNull()
  })

  it('異常の検知は, 正解の有る無しと度合いの決め方に合う次にすることと実験の名前を出す', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'predict' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const kind: Question = { ...KIND, value: 'anomaly' }
    const source: Question = { ...KIND, id: 'ml.parts.0.target.source', value: 'few' }
    const score: Question = { ...KIND, id: 'ml.parts.0.anomaly.score', value: 'autoencoder' }
    const problem = problemWith([])
    const { unmount } = renderDialog({
      ...problem,
      skeleton_type: 'anomaly',
      data_table: false,
      questions: [kind, role, method, source, score, OWNER],
    })
    expect(screen.getByText(/役割と異常スコアの決め方から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(await screen.findByText(/異常の検知の表をデータセットの書き出し先/)).toHaveTextContent(
      '学習用は正常の行だけ',
    )
    expect(screen.getByText(/tabular_autoencoder/)).toBeInTheDocument()
    expect(screen.getByText(/Precision@K と PR-AUC/)).toBeInTheDocument()
    expect(screen.getByText(/異常スコアを出す推論パッケージ/)).toHaveTextContent(
      '仮のモデルでは作りません',
    )
    expect(screen.getByText(/異常スコアを出す推論パッケージ/)).toHaveTextContent(
      '件数の上限まで行を確認に回します',
    )
    expect(screen.queryByText(/右の「データの分析」の値/)).toBeNull()
    unmount()

    // 正解が無く距離なら, 学習せず, 度合いの分布と上位の行の要約で見る
    const last = renderDialog({
      ...problem,
      skeleton_type: 'anomaly',
      data_table: false,
      questions: [
        kind,
        role,
        method,
        { ...source, value: 'none' },
        { ...score, value: 'distance' },
        OWNER,
      ],
    })
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(await screen.findByText(/モデルの定義は必要ありません/)).toBeInTheDocument()
    expect(screen.getByText(/異常スコアの分布と上位 K 行の要約/)).toBeInTheDocument()
    expect(screen.queryByText(/tabular_autoencoder/)).toBeNull()
    expect(screen.getByText(/異常スコアを出す推論パッケージ/)).not.toHaveTextContent('仮のモデル')
    last.unmount()

    // 知る課題では, 件数を人の確認の上限と書かない
    renderDialog({
      ...problem,
      skeleton_type: 'anomaly',
      data_table: false,
      questions: [
        kind,
        role,
        method,
        source,
        score,
        OWNER,
        { ...KIND, id: 'issue.kind', value: 'learn' },
      ],
    })
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    const pick = await screen.findByText(/異常スコアを出す推論パッケージ/)
    expect(pick).toHaveTextContent('異常スコアの高い順に、答えた件数の行を取り出します。')
    expect(pick).not.toHaveTextContent('確認')
  })

  it('効果の見積もりは, 介入の記録の表の次にすることと実験の名前と, 配る数の上限の注意を出す', async () => {
    // 手順の名前はバックエンド (/api/names) から読む
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith('/names')
        ? Response.json({ steps: { one_hot: 'ワンホットエンコード' } })
        : Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'effect' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const autonomous: Question = {
      ...KIND,
      id: 'ml.parts.0.autonomous',
      kind: 'boolean',
      value: false,
    }
    const collect: Question = { ...KIND, id: 'ml.parts.0.collect', value: 'log' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.budget', message: '1 以上の整数で答えてください' },
    ])
    const { unmount } = renderDialog({
      ...problem,
      skeleton_type: 'uplift',
      data_table: false,
      questions: [{ ...KIND, value: null }, role, method, autonomous, collect, OWNER],
    })
    expect(screen.getByText(/結果の列と役割から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
    expect(screen.getByText(/配る数の上限を付けずに/)).toBeInTheDocument()
    expect(screen.queryByText(/意思決定の既定値を付けずに/)).toBeNull()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(await screen.findByText(/介入の記録の表をデータセットの書き出し先/)).toHaveTextContent(
      '無作為に配った記録を前提にする',
    )
    expect(screen.getByText(/tabular_uplift/)).toBeInTheDocument()
    expect(screen.getByText(/Qini 曲線/)).toHaveTextContent('上位 K 割の効果の差')
    expect(screen.getByText(/Qini 曲線/)).toHaveTextContent('でたらめに配るよりどれだけ良いか')
    await waitFor(() =>
      expect(screen.getByText(/介入の記録の表をデータセットの書き出し先/)).toHaveTextContent(
        '種類の列は「ワンホットエンコード」の手順で数の列にします',
      ),
    )
    expect(screen.getByText(/uplift_estimator\.json/)).toHaveTextContent(
      '効果の高い順に上限の数まで',
    )
    expect(screen.getByText(/uplift_estimator\.json/)).toHaveTextContent(
      '効果の推論パッケージを実験の inference/ に作ります (仮のモデルでは作りません)',
    )
    expect(screen.getByText(/uplift_estimator\.json/)).toHaveTextContent(
      '配る数の上限は空 (config の uplift.budget) のまま',
    )
    expect(screen.queryByText(/右の「データの分析」の値/)).toBeNull()
    expect(screen.queryByText(/意思決定の既定値は付かない/)).toBeNull()
    expect(screen.queryByText(/tabular_uplift_s/)).toBeNull()
    unmount()

    // S-learner は, 処置の列を足した入力のテンプレートと, 処置の列を入力の終わりに足した 1 つの予測の推論パッケージを出す
    const learner: Question = { ...KIND, id: 'ml.parts.0.uplift.learner', value: 's_learner' }
    const second = renderDialog({
      ...problemWith([]),
      skeleton_type: 'uplift',
      data_table: false,
      questions: [{ ...KIND, value: null }, role, method, autonomous, collect, learner, OWNER],
    })
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(await screen.findByText(/tabular_uplift_s/)).toHaveTextContent(
      '処置の列 (1 か 0) を足した x から結果の予測 outcome',
    )
    expect(screen.getByText(/tabular_uplift_s/)).toHaveTextContent('列の数 + 1')
    expect(screen.getByText(/uplift_estimator\.json/)).toHaveTextContent(
      '効果の推論パッケージを実験の inference/ に作ります (処置の列を入力の終わりに足した 1 つの予測の推論パッケージ。仮のモデルでは作りません)',
    )
    expect(screen.getByText(/uplift_estimator\.json/)).toHaveTextContent(
      '配る相手を無作為に分けて試して確認します',
    )
    second.unmount()

    // 損得を聞かない課題では上限を付けないので, 推論のときに書けることを伝える
    const decision: Question = {
      ...KIND,
      id: 'action.decision',
      kind: 'decision',
      value: null,
      applies: false,
    }
    const third = renderDialog({
      ...problemWith([]),
      skeleton_type: 'uplift',
      data_table: false,
      questions: [{ ...KIND, value: null }, role, method, autonomous, collect, decision, OWNER],
    })
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(await screen.findByText(/uplift_estimator\.json/)).toHaveTextContent(
      '推論のときに配る数の上限を書くと、効果の高い順にその数まで、配る相手を選びます',
    )
    expect(screen.getByText(/uplift_estimator\.json/)).not.toHaveTextContent('上限の数まで配ります')
    third.unmount()

    // 方策と答えると, 効果の見積もりの説明にしない
    renderDialog({
      ...problemWith([]),
      skeleton_type: 'policy',
      data_table: false,
      questions: [
        { ...KIND, value: null },
        role,
        method,
        { ...autonomous, value: true },
        { ...collect, value: 'simulator' },
        OWNER,
      ],
    })
    expect(screen.queryByText(/介入の記録の表/)).toBeNull()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
  })

  it('価格の最適化は, 値段を変えた記録の表の次にすることと実験の名前と, 候補と上限の注意を出す', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'effect' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const autonomous: Question = {
      ...KIND,
      id: 'ml.parts.0.autonomous',
      kind: 'boolean',
      value: false,
    }
    const collect: Question = { ...KIND, id: 'ml.parts.0.collect', value: 'log' }
    const varied: Question = { ...KIND, id: 'ml.parts.0.varied', value: 'price' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.candidates', message: '0 を含めてください' },
    ])
    const { unmount } = renderDialog({
      ...problem,
      skeleton_type: 'price',
      data_table: false,
      questions: [{ ...KIND, value: null }, role, method, autonomous, collect, varied, OWNER],
    })
    expect(screen.getByText(/販売数の列と役割から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
    expect(screen.getByText(/値段の候補と変える幅の上限を付けずに/)).toHaveTextContent(
      '空のままでは学習の前に止まります',
    )
    expect(screen.queryByText(/配る数の上限を付けずに/)).toBeNull()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(
      await screen.findByText(/値段を変えた記録の表をデータセットの書き出し先/),
    ).toHaveTextContent('試しに変えた記録 (無作為に近い) を前提にする')
    expect(screen.getByText(/値段を変えた記録の表をデータセットの書き出し先/)).toHaveTextContent(
      '値段と他の列の偏りを、データの分析の段階で確認します',
    )
    expect(screen.getByText(/tabular_price/)).toHaveTextContent('販売数の予測 units')
    expect(screen.getByText(/price_choices\.csv/)).toHaveTextContent(
      '弾力性 (値段を 1 % 上げたとき',
    )
    expect(screen.getByText(/price_estimator\.json/)).toHaveTextContent('値段を試して確認します')
    expect(screen.getByText(/price_estimator\.json/)).toHaveTextContent(
      '値段の候補と変える幅の上限は空 (config の price) のまま',
    )
    expect(screen.getByText(/price_estimator\.json/)).toHaveTextContent(
      '値段の推論パッケージを実験の inference/ に作ります',
    )
    expect(screen.queryByText(/まだ作らない/)).toBeNull()
    expect(screen.queryByText(/uplift_estimator/)).toBeNull()
    unmount()

    // 配ったかと答えると, 効果の見積もりの説明にする
    renderDialog({
      ...problemWith([]),
      skeleton_type: 'uplift',
      data_table: false,
      questions: [
        { ...KIND, value: null },
        role,
        method,
        autonomous,
        collect,
        { ...varied, value: 'treat' },
        OWNER,
      ],
    })
    expect(screen.queryByText(/値段を変えた記録の表/)).toBeNull()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
  })

  it('需要の予測と発注は, 需要の記録の表の次にすることと実験の名前と, 損と上限の注意を出す', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'predict' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const problem = problemWith([
      { level: 'error', id: 'action.decision.holding_cost', message: '正の数で答えてください' },
    ])
    renderDialog({
      ...problem,
      skeleton_type: 'demand',
      data_table: false,
      questions: [{ ...KIND, value: 'demand' }, role, method, OWNER],
    })
    expect(screen.getByText(/日ごとの販売数の列と役割から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
    expect(screen.getByText(/発注の判断の損と上限を付けずに/)).toHaveTextContent(
      '空のままでは学習の前に止まります',
    )
    expect(screen.queryByText(/推論パッケージは意思決定の既定値を付けずに/)).toBeNull()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    expect(
      await screen.findByText(/需要の記録の表 \(1 行が商品と発注を決める日/),
    ).toHaveTextContent('在庫が 0 の日を、データの分析の段階で確認します')
    expect(screen.getByText(/tabular_demand/)).toHaveTextContent('分位点 quantiles')
    expect(screen.getByText(/demand_orders\.csv/)).toHaveTextContent('前の期間と同じ数の発注の損')
    expect(screen.getByText(/demand_estimator\.json/)).toHaveTextContent(
      '需要の推論パッケージを実験の inference/ に作ります',
    )
    expect(screen.getByText(/demand_estimator\.json/)).toHaveTextContent(
      '発注の判断の損と上限は空 (config の order) のまま',
    )
    expect(screen.queryByText(/目的変数/)).toBeNull()
  })

  it('異常の検知の距離の型は, 書き出す前の頭の説明で学習しないことを出す', () => {
    const kind: Question = { ...KIND, value: 'anomaly' }
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'predict' }
    const method: Question = { ...KIND, id: 'ml.parts.0.method', value: 'scratch' }
    const source: Question = { ...KIND, id: 'ml.parts.0.target.source', value: 'none' }
    const score: Question = { ...KIND, id: 'ml.parts.0.anomaly.score', value: 'distance' }
    const { unmount } = renderDialog({
      ...problemWith([]),
      skeleton_type: 'anomaly',
      data_table: false,
      questions: [kind, role, method, source, score, OWNER],
    })
    expect(
      screen.getByText(
        '正常の行の中心と散らばりから異常スコアを数えるテンプレートを書き出します。学習はしません。次の段階へは、書き出した後に ML-Studio でこの問題を開いて進みます。',
      ),
    ).toBeInTheDocument()
    unmount()
    // オートエンコーダーは学習するので, 学習のプロジェクトの説明のまま
    renderDialog({
      ...problemWith([]),
      skeleton_type: 'anomaly',
      data_table: false,
      questions: [kind, role, method, source, { ...score, value: 'autoencoder' }, OWNER],
    })
    expect(
      screen.getByText(/^学習のプロジェクトのテンプレートを書き出します。/),
    ).toBeInTheDocument()
    expect(screen.queryByText(/学習はしません/)).toBeNull()
  })

  it('説明は骨組みの型だけで出し分け, 問いの答えからは決めない', () => {
    const kind: Question = { ...KIND, value: 'anomaly' }
    const score: Question = { ...KIND, id: 'ml.parts.0.anomaly.score', value: 'distance' }
    // 答えが距離に基づく異常スコアでも, 型が領域なら学習しない案内にしない
    const { unmount } = renderDialog({
      ...problemWith([]),
      questions: [kind, score, OWNER],
    })
    expect(screen.queryByText(/学習はしません/)).toBeNull()
    unmount()
    // 知らない型 (ML-Quest が型を足した後の古い画面) は列の予測の説明
    renderDialog({
      ...problemWith([]),
      skeleton_type: 'unknown' as Problem['skeleton_type'],
      data_table: false,
    })
    expect(screen.getByText(/目的変数とタスクから/)).toBeInTheDocument()
  })

  it('方策は, 環境と守りと学習の次にすることを出し, 損得と制約の注意を出さない', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const role: Question = { ...KIND, id: 'ml.parts.0.role', value: 'effect' }
    const autonomous: Question = {
      ...KIND,
      id: 'ml.parts.0.autonomous',
      kind: 'boolean',
      value: true,
    }
    const env = (value: string | null): Question => ({
      ...KIND,
      id: 'ml.parts.0.env_id',
      kind: 'text',
      required: false,
      value,
    })
    const problem = problemWith([
      { level: 'error', id: 'action.decision.value', message: '数を答えてください' },
    ])
    const write = async () => {
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
        target: { value: '/x' },
      })
      fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
      fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
      await screen.findByRole('button', { name: '書き出し済み' })
    }

    // 環境の登録名を答えていれば, その環境を使う
    const { unmount } = renderDialog({
      ...problem,
      skeleton_type: 'policy',
      data_table: false,
      questions: [role, autonomous, env('CartPole-v1'), OWNER],
    })
    expect(screen.getByText(/環境の登録名か env から/)).toBeInTheDocument()
    expect(screen.getByText(/ML-Studio でこの問題を開いて進みます/)).toBeInTheDocument()
    // 書き出すファイルの一覧に, 方策のモデルと自作の環境を出す
    expect(screen.getByText('model.py')).toBeInTheDocument()
    expect(screen.getByText('env.py (登録名が無いとき)')).toBeInTheDocument()
    expect(screen.getByText(/を上書きする/)).toHaveTextContent(
      'train.py、model.py、env.py、入れたデータをコピーした data/)',
    )
    expect(screen.queryByText(/既定値を付けずに/)).toBeNull()
    await write()
    expect(screen.getByText(/Gymnasium の CartPole-v1 \(config の env\.id\)/)).toBeInTheDocument()
    expect(screen.getByText(/config の guards に/)).toBeInTheDocument()
    // 方策の骨組みはデータセットとモデルの定義の保存場所を持たない (空の場所を出さない)
    expect(screen.getByText(/この場所を問題に記録しました/)).toHaveTextContent(
      'この場所を問題に記録しました。後続の段階は、この記録から場所を読みます。',
    )
    expect(screen.queryByText(/データセットは/)).toBeNull()
    expect(screen.getByText(/policy\/ に安全上の制約と一緒に/)).toHaveTextContent(
      'README.md の最後の一覧を直すまで問題にはつながりません',
    )
    expect(screen.queryByText(/意思決定の既定値は付かない/)).toBeNull()
    unmount()

    // 答えていなければ, 自作の環境のテンプレートを書き換える
    const own = renderDialog({
      ...problem,
      skeleton_type: 'policy',
      data_table: false,
      questions: [role, autonomous, env(null), OWNER],
    })
    await write()
    expect(screen.getByText(/自作の環境のテンプレート env\.py \(ProjectEnv\)/)).toBeInTheDocument()
    own.unmount()

    // 前の問題の env.py を引き継いでいれば, 上書きするファイルに挙げず, 書き出す前と後に知らせる
    renderDialog({
      ...problem,
      skeleton_type: 'policy',
      data_table: false,
      environment: { trained: true, others: 1, left: [] },
      questions: [role, autonomous, env(null), OWNER],
    })
    expect(screen.getByText(/を上書きする/)).toHaveTextContent(
      'train.py、model.py、入れたデータをコピーした data/)',
    )
    expect(screen.getByText(/ほかのファイル 1 個が入ります/)).toBeInTheDocument()
    await write()
    expect(screen.getByText(/ほかのファイル 1 個を引き継いでいます/)).toBeInTheDocument()
    expect(screen.getByText(/前の問題から引き継いだ env\.py \(ProjectEnv\)/)).toBeInTheDocument()
    expect(screen.queryByText(/自作の環境のテンプレート env\.py/)).toBeNull()
  })

  it('入れたデータの確認だけなら渡す値は作れると書き, 損得と制約が残れば既定値を付けないと添える', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const problem = problemWith([
      { level: 'error', id: 'action.decision', message: '目的変数の値が 2 種類でありません' },
    ])
    renderDialog({
      ...problem,
      skeleton_type: 'column',
      data_table: false,
      questions: [{ ...KIND, value: 'column' }, OWNER],
      handoff: {} as Problem['handoff'],
      ready: true,
    })
    expect(screen.getByText(/渡す値は作れます/)).toBeInTheDocument()
    expect(screen.getByText(/既定値を付けずに作ります/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    fireEvent.click(screen.getByRole('button', { name: '直すところが残ったまま書き出す' }))
    const next = await screen.findByText(/inference\/ を推論の段階で登録して推論します/)
    expect(next).toHaveTextContent('README.md の最後の一覧を直すまで問題にはつながりません')
    expect(next).toHaveTextContent('推論パッケージに意思決定の既定値は付かない')
  })

  it('直すところが無ければ確認を出さず, accept_errors を送らない', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    renderDialog(problemWith([]))
    expect(screen.queryByRole('checkbox', { name: /それでも書き出す/ })).toBeNull()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    const init = await waitFor(() => exportInit(fetchMock))
    expect(JSON.parse(String(init.body))).not.toHaveProperty('accept_errors')
    // 見直すところも無ければ, その並びも出さない
    expect(screen.queryByRole('list', { name: /見直すところ/ })).toBeNull()
  })

  /** 6 の節のまだ答えていない任意の問い (問題の画面では, たどり着くまで「見直す」を出さない) */
  const STOP: Question = {
    ...KIND,
    id: 'ml.parts.0.stop',
    section: 6,
    title: '止める条件',
    required: false,
    value: null,
    answered: false,
  }
  const REVIEW: Finding = {
    level: 'warning',
    id: 'ml.parts.0.stop',
    message: '止める条件が空です。',
  }

  it('先の節の見直すところも一覧に出し, それだけなら確認の印なしで書き出せる', async () => {
    const fetchMock = vi.fn(async () =>
      Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    renderDialog({ ...problemWith([]), questions: [KIND, OWNER, STOP], findings: [REVIEW] })
    expect(screen.getByRole('heading', { name: '見直すところが 1 件あります' })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: /見直すところ/ })).toHaveTextContent(
      '6. 止める条件: 止める条件が空です。',
    )
    expect(screen.queryByRole('checkbox', { name: /それでも書き出す/ })).toBeNull()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    const submit = screen.getByRole('button', { name: '書き出す' })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    const init = await waitFor(() => exportInit(fetchMock))
    expect(JSON.parse(String(init.body))).not.toHaveProperty('accept_errors')
  })

  it('直すところと見直すところが両方あれば, 確認の印は直すところのためだけに要る', () => {
    const error: Finding = { level: 'error', id: 'issue.owner', message: '答えてください' }
    renderDialog({
      ...problemWith([error]),
      questions: [KIND, OWNER, STOP],
      findings: [error, REVIEW],
    })
    expect(screen.getByRole('list', { name: '残っている直すところ' })).toHaveTextContent(
      '1. 誰の課題ですか: 答えてください',
    )
    // 見直すところは直すところの一覧に混ぜず, 別の並びに出す
    expect(screen.getByRole('list', { name: '残っている直すところ' })).not.toHaveTextContent(
      '止める条件',
    )
    expect(screen.getByRole('list', { name: /見直すところ/ })).toHaveTextContent(
      '6. 止める条件: 止める条件が空です。',
    )
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    expect(screen.getByRole('button', { name: '書き出す' })).toBeDisabled()
    fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
    expect(screen.getByRole('button', { name: '直すところが残ったまま書き出す' })).toBeEnabled()
  })

  it('まだ答えていない問いだけのときも, 見直すところを薄い色の枠の中の確認の印の前に出す', () => {
    const empty: Question = { ...OWNER, value: null, answered: false }
    const todo: Finding = { level: 'error', id: 'issue.owner', message: '答えてください' }
    renderDialog({
      ...problemWith([todo]),
      questions: [KIND, empty, STOP],
      findings: [todo, REVIEW],
    })
    const section = screen.getByRole('region', { name: 'まだ答えていない問いが 1 問あります' })
    // 直すところが無いので, 枠は失敗の色にしない
    expect(section).not.toHaveClass('bg-critical/5')
    expect(screen.queryByRole('list', { name: '残っている直すところ' })).toBeNull()
    const reviews = screen.getByRole('list', { name: /見直すところ/ })
    expect(reviews).toHaveTextContent('6. 止める条件: 止める条件が空です。')
    expect(section).toContainElement(reviews)
    // 見直すところは確認の印の前に並ぶ
    const checkbox = screen.getByRole('checkbox', { name: /それでも書き出す/ })
    expect(
      reviews.compareDocumentPosition(checkbox) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), {
      target: { value: '/x' },
    })
    expect(screen.getByRole('button', { name: '書き出す' })).toBeDisabled()
    fireEvent.click(checkbox)
    expect(
      screen.getByRole('button', { name: '答えていない問いが残ったまま書き出す' }),
    ).toBeEnabled()
  })

  it('問題の画面から渡された見直すところを, 要点と同じ数で出し, 先の節の分は別の見出しに分ける', () => {
    const SOURCE: Question = { ...KIND, id: 'data.source', title: '手元のデータはどこにありますか' }
    const UNIT: Question = { ...KIND, id: 'action.terms.unit', section: 3, title: '数え方' }
    // データからの確認と, 推論の結論の文に使う問いの見直すところ (要点と確認の欄の 2 件)
    const small: Finding = { level: 'warning', id: 'data', message: 'データが 80 行と少ないです。' }
    const unit: Finding = { level: 'warning', id: 'action.terms.unit', message: '数え方が空です。' }
    renderDialog(
      {
        ...problemWith([]),
        questions: [KIND, OWNER, SOURCE, UNIT, STOP],
        findings: [unit, REVIEW],
      },
      [small, unit],
    )
    expect(screen.getByRole('heading', { name: '見直すところが 2 件あります' })).toBeInTheDocument()
    const list = screen.getByRole('list', { name: '見直すところが 2 件あります' })
    // データからの確認は 5 の節のデータの場所の問いの題で出す
    expect(list).toHaveTextContent(
      '5. 手元のデータはどこにありますか: データが 80 行と少ないです。',
    )
    expect(list).toHaveTextContent('3. 数え方: 数え方が空です。')
    expect(list).toHaveTextContent('「80 件のうち 20 件」の「件」が、この数え方になります。')
    expect(
      screen.getByText(
        'このうち 1 件は、推論の段階で結論の文に使います。使い道は項目の下に書いてあります。',
      ),
    ).toBeInTheDocument()
    expect(list).not.toHaveTextContent('止める条件')
    // 問題の画面にまだ出していない先の節の見直すところは, 数を混ぜずに別の一覧に出す
    expect(
      screen.getByRole('list', { name: 'まだ開いていない先の節の見直すところが 1 件あります' }),
    ).toHaveTextContent('6. 止める条件: 止める条件が空です。')
    expect(screen.getByRole('region', { name: '見直すところが 2 件あります' })).toBeInTheDocument()
  })

  it('先の節の見直すところだけなら, その見出しで枠に名前を付ける', () => {
    renderDialog({ ...problemWith([]), questions: [KIND, OWNER, STOP], findings: [REVIEW] }, [])
    expect(screen.queryByRole('heading', { name: /^見直すところが/ })).toBeNull()
    expect(
      screen.getByRole('region', { name: 'まだ開いていない先の節の見直すところが 1 件あります' }),
    ).toBeInTheDocument()
  })

  it('見直すところだけの枠は見出しで名前を付ける', () => {
    renderDialog({ ...problemWith([]), questions: [KIND, OWNER, STOP], findings: [REVIEW] })
    expect(screen.getByRole('region', { name: '見直すところが 1 件あります' })).toBeInTheDocument()
  })

  describe('書き出した後の段階へのボタン', () => {
    /** ML-Studio とのやり取りを渡して描き, 書き出す */
    async function exportWith(value: Partial<StageValue>) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () =>
          Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } }),
        ),
      )
      const stage: StageValue = {
        project: null,
        onProjectChange: () => undefined,
        onProjectsChange: () => undefined,
        embedded: true,
        onProgressChange: vi.fn(),
        ...value,
      }
      render(
        <QueryClientProvider client={new QueryClient()}>
          <StageContext.Provider value={stage}>
            <ProjectDialog problem={problemWith([])} onClose={() => undefined} />
          </StageContext.Provider>
        </QueryClientProvider>,
      )
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/x' } })
      // ML-Studio の下で次の段階があれば, ボタンの名前は「書き出して次の段階へ」
      const go = value.onStageChange && value.nextStage
      fireEvent.click(
        screen.getByRole('button', { name: go ? '書き出して次の段階へ' : '書き出す' }),
      )
      await screen.findByRole('button', { name: '書き出し済み' })
      return stage
    }

    it('書き出せたらそのまま nextStage へ移り, 段階の名前のボタンでも移れる', async () => {
      const onStageChange = vi.fn()
      const stage = await exportWith({ onStageChange, nextStage: 'model' })
      // ボタンの名前のとおり, 書き出した後に押し直さずに次の段階へ移る
      expect(onStageChange).toHaveBeenCalledTimes(1)
      expect(onStageChange).toHaveBeenCalledWith('model')
      expect(stage.onProgressChange).toHaveBeenCalledTimes(1)
      // 自動で移れなかったときのため, 段階の名前のボタンも残す
      fireEvent.click(screen.getByRole('button', { name: 'モデルの作成・選定の段階へ' }))
      expect(onStageChange).toHaveBeenCalledTimes(2)
      // 場所, ファイル, 手順は「詳しく」の中で閉じておく
      const details = screen.getByText(/^詳しく/).closest('details')
      expect(details).not.toHaveAttribute('open')
      expect(details).toHaveTextContent('train.py')
    })

    it('ML-Studio の中では README でなく次の段階を案内する', async () => {
      await exportWith({ onStageChange: vi.fn(), nextStage: 'data' })
      expect(
        screen.getByText(
          '学習のプロジェクトのテンプレートを書き出します。書き出すと、データの分析の段階へ移ります。',
        ),
      ).toBeInTheDocument()
      expect(screen.queryByText(/README の手順で/)).toBeNull()
    })

    it('単独でも README の手順でなく, ML-Studio で次の段階に進めることを案内する', async () => {
      await exportWith({ embedded: false })
      expect(
        screen.getByText(
          '学習のプロジェクトのテンプレートを書き出します。次の段階へは、書き出した後に ML-Studio でこの問題を開いて進みます。',
        ),
      ).toBeInTheDocument()
      expect(screen.queryByText(/README の手順で/)).toBeNull()
      // 手順は慣れた人向けなので, 単独でも「詳しく」の中で閉じておく
      expect(screen.getByText(/^詳しく/).closest('details')).not.toHaveAttribute('open')
    })

    it('書き出した直後は, 前に書き出したファイルがあるという注意を出さない', async () => {
      // 書き出すと記録の場所が今の場所と同じになる (読み直した問題の設定)
      const fetchMock = vi.fn(async (input: RequestInfo | URL) =>
        String(input).includes('/project')
          ? Response.json({ path: '/x', files: ['train.py'], project: { path: '/x' } })
          : Response.json({}),
      )
      vi.stubGlobal('fetch', fetchMock)
      const problem = problemWith([])
      const client = new QueryClient()
      const { rerender } = render(
        <QueryClientProvider client={client}>
          <ProjectDialog problem={problem} onClose={() => undefined} />
        </QueryClientProvider>,
      )
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/x' } })
      fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
      await screen.findByRole('button', { name: '書き出し済み' })
      rerender(
        <QueryClientProvider client={client}>
          <ProjectDialog
            problem={{ ...problem, project: { path: '/x', dataset: null, model_spec: null } }}
            onClose={() => undefined}
          />
        </QueryClientProvider>,
      )
      const note = /前に書き出したファイルがあります/
      expect(
        screen.getByText('書き出しました。次の段階は、この場所を自動で読みます。'),
      ).toBeInTheDocument()
      expect(screen.queryByText(note)).toBeNull()
      // 場所を変えて戻すと, 書き出し直しの注意が出る
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/y' } })
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/x' } })
      expect(screen.getByText(note)).toBeInTheDocument()
    })

    it('nextStage が null ならボタンを出さない', async () => {
      await exportWith({ onStageChange: vi.fn(), nextStage: null })
      expect(screen.queryByRole('button', { name: /の段階へ$/ })).toBeNull()
      // ML-Studio の中では, 次の段階が無くても README の手順を案内しない
      expect(
        screen.getByText('学習のプロジェクトのテンプレートを書き出します。'),
      ).toBeInTheDocument()
      expect(screen.queryByText(/README の手順で/)).toBeNull()
    })

    it('nextStage が null なら書き出しても段階を移らない', async () => {
      const onStageChange = vi.fn()
      await exportWith({ onStageChange, nextStage: null })
      expect(onStageChange).not.toHaveBeenCalled()
    })

    it('onStageChange があっても nextStage が undefined ならボタンを出さない', async () => {
      await exportWith({ onStageChange: vi.fn() })
      expect(screen.queryByRole('button', { name: /の段階へ$/ })).toBeNull()
    })

    it('直すところを確かめた後のボタンも, 次の段階へ移ることを名前に入れる', () => {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <StageContext.Provider
            value={{
              project: null,
              onProjectChange: () => undefined,
              onProjectsChange: () => undefined,
              embedded: true,
              onProgressChange: vi.fn(),
              onStageChange: vi.fn(),
              nextStage: 'data',
            }}
          >
            <ProjectDialog
              problem={problemWith([
                { level: 'error', id: 'issue.owner', message: '答えてください' },
              ])}
              onClose={() => undefined}
            />
          </StageContext.Provider>
        </QueryClientProvider>,
      )
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/x' } })
      expect(screen.getByRole('button', { name: '書き出して次の段階へ' })).toBeDisabled()
      fireEvent.click(screen.getByRole('checkbox', { name: /それでも書き出す/ }))
      expect(
        screen.getByRole('button', { name: '直すところが残ったまま書き出して次の段階へ' }),
      ).toBeEnabled()
    })

    it('書き出せなければ次の段階へ移らない', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => Response.json({ detail: '書き出せませんでした' }, { status: 400 })),
      )
      const onStageChange = vi.fn()
      render(
        <QueryClientProvider client={new QueryClient()}>
          <StageContext.Provider
            value={{
              project: null,
              onProjectChange: () => undefined,
              onProjectsChange: () => undefined,
              embedded: true,
              onProgressChange: vi.fn(),
              onStageChange,
              nextStage: 'data',
            }}
          >
            <ProjectDialog problem={problemWith([])} onClose={() => undefined} />
          </StageContext.Provider>
        </QueryClientProvider>,
      )
      fireEvent.change(screen.getByLabelText(/書き出すフォルダ/), { target: { value: '/x' } })
      fireEvent.click(screen.getByRole('button', { name: '書き出して次の段階へ' }))
      expect(await screen.findByText(/書き出せませんでした/)).toBeInTheDocument()
      expect(onStageChange).not.toHaveBeenCalled()
    })

    it('単独 (onStageChange と nextStage が無い) ではボタンを出さず文だけを出す', async () => {
      await exportWith({})
      expect(screen.queryByRole('button', { name: /の段階へ$/ })).toBeNull()
      expect(screen.getByText(/^次にすること \(書き出した/)).toBeInTheDocument()
    })
  })
})
