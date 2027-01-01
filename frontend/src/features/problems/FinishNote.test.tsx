import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FormSupport, Problem, ProblemPart } from '../../api/types'
import { DEFECT, PARTLY, ROBOT, supportOf } from '../../test/supportSample'
import type { ExportAction } from './exportAndGo'
import { FinishNote } from './FinishNote'

afterEach(cleanup)

/** 機械学習を使い, 全ての問いに答えた問題 (段は 1 つ) */
const PROBLEM = {
  id: 'aaaaaaaaaaaa',
  progress: { answered: 0, required: 0, sections: [{ number: 5, title: '作るもの' }] },
  name: '総菜を作る量',
  uses_ml: true,
  finished: false,
  exportable: true,
  export_error: null,
  parts: [],
} as unknown as Problem

/** ML-Studio の下の主なボタンの動き */
function goOf(state: 'none' | 'done' | 'stale'): ExportAction {
  return {
    label:
      state === 'done'
        ? 'データの分析の段階へ'
        : state === 'stale'
          ? '書き出し直す'
          : '書き出して次の段階へ',
    run: () => undefined,
    busy: false,
    stage: 'data',
    writes: state === 'none',
    path: '/tmp/p',
    choose: state !== 'stale',
    stale: state === 'stale' ? '入力データが変わりました。書き出し直すと使えます。' : null,
  }
}

function show(props: Partial<Parameters<typeof FinishNote>[0]> = {}) {
  const onJump = vi.fn()
  const onSection = vi.fn()
  const onSupport = vi.fn()
  const onExport = vi.fn()
  render(
    <MemoryRouter>
      <FinishNote
        problem={PROBLEM}
        pending={null}
        errorCount={0}
        openErrorCount={0}
        firstError={null}
        go={null}
        onJump={onJump}
        onSection={onSection}
        onSupport={onSupport}
        onExport={onExport}
        {...props}
      />
    </MemoryRouter>,
  )
  return { onJump, onSection, onSupport, onExport }
}

describe('FinishNote', () => {
  it('ML-Studio の下でまだ書き出していなければ, 次の段階の名前を添えて書き出すボタンを出す', () => {
    const { onExport } = show({ go: goOf('none') })
    expect(
      screen.getByText(
        '全ての問いに答えました。これで学習のプロジェクトを書き出せます。書き出した後はデータの分析の段階へ進めます。',
      ),
    ).toBeInTheDocument()
    // 要点の欄のボタンと並ぶので, 緑 (主なボタン) にしない
    expect(screen.getByRole('button', { name: '書き出す' }).className).not.toContain(
      'bg-primary-bg',
    )
    fireEvent.click(screen.getByRole('button', { name: '書き出す' }))
    expect(onExport).toHaveBeenCalledWith(true)
  })

  it('直すところが残っていても書き出せるときは, 書き出すときに一覧を見られると出す', () => {
    show({ openErrorCount: 2, errorCount: 2, firstError: 'issue.pain' })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 2 件残っています。書き出すときに一覧が出るので、直さずに書き出すかを選べます。',
    )
    expect(screen.getByRole('button', { name: '書き出す' })).toBeEnabled()
  })

  it('書き出し済みで新しければ, ボタンを重ねずに主なボタンを案内する', () => {
    show({ go: goOf('done') })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答え、学習のプロジェクトも書き出し済みです。上の「データの分析の段階へ」で次の段階へ進めます。',
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('書き出し済みで直すところが残れば, 数と直すところへ移るボタンを出す', () => {
    const { onJump } = show({ go: goOf('done'), errorCount: 1, firstError: 'issue.pain' })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答え、学習のプロジェクトも書き出し済みです。直すところが 1 件残っています。上の「データの分析の段階へ」で次の段階へ進めます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '直すところへ' }))
    expect(onJump).toHaveBeenCalledWith('issue.pain')
  })

  it('書き出した後に古くなっていれば, 進捗の理由と, 書き出し直せることを出してダイアログを開く', () => {
    const { onExport } = show({ go: goOf('stale') })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えました。入力データが変わりました。書き出し直すと使えます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '書き出し直す' }))
    expect(onExport).toHaveBeenCalledWith(true)
  })

  it('テンプレートを組めず直すところが残れば, 直すところへ移るボタンを出す', () => {
    const { onJump } = show({
      problem: { ...PROBLEM, exportable: false },
      errorCount: 1,
      firstError: 'issue.kpi.name',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えましたが、直すところが 1 件残っています。直すと、学習のプロジェクトを書き出せます。',
    )
    fireEvent.click(screen.getByRole('button', { name: '直すところへ' }))
    expect(onJump).toHaveBeenCalledWith('issue.kpi.name')
  })

  it('直すところが問いに結べなければ, 確認の欄から開くよう案内する', () => {
    show({ problem: { ...PROBLEM, exportable: false }, errorCount: 1, firstError: null })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 1 件残っています。直すと、学習のプロジェクトを書き出せます。直すところは、確認の欄の一覧から開けます。',
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('データの読み直しだけが残れば, 理由だけを出し, 5 の節の答えを見直すように言わない', () => {
    show({
      problem: {
        ...PROBLEM,
        exportable: false,
        export_error: 'データを読み直してから書き出してください。',
        reread: [{ part: null, ids: ['ml.parts.0.time_column'], key: '1' }],
      },
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      /^全ての問いに答えましたが、まだ書き出せません。データを読み直してから書き出してください。$/,
    )
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('テンプレートを組めない理由だけが残れば, 理由の文と, 答えを見直す 5 の節へ移るボタンを出す', () => {
    const { onSection } = show({
      problem: { ...PROBLEM, exportable: false, export_error: 'この型はまだ書き出せません' },
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えましたが、まだ書き出せません。この型はまだ書き出せません。書き出せる形にするには、5 の「作るもの」の節で、テンプレートや作り方などの答えを見直します。',
    )
    fireEvent.click(screen.getByRole('button', { name: '「作るもの」の節へ' }))
    expect(onSection).toHaveBeenCalledWith(5)
  })

  it('段に分けた問題は, 段ごとに書き出すボタンを出す', () => {
    const parts = [
      { index: 0, name: '天気', exportable: true, export_error: null },
      { index: 1, name: '傘', exportable: false, export_error: '答えがそろっていません' },
    ] as unknown as ProblemPart[]
    const { onExport } = show({ problem: { ...PROBLEM, exportable: false, parts } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '学習のプロジェクトは段ごとに書き出します。',
    )
    fireEvent.click(screen.getByRole('button', { name: '「天気」の段を書き出す' }))
    expect(onExport).toHaveBeenCalledWith(0)
    // 押せない段の理由は, ボタンの下に文で出す
    const blocked = screen.getByRole('button', { name: '「傘」の段を書き出す' })
    expect(blocked).toBeDisabled()
    expect(blocked).toHaveAccessibleDescription(
      '「傘」の段は、まだ書き出せません。答えがそろっていません。',
    )
    expect(screen.getByRole('listitem')).toBeVisible()
  })

  it('段に分けた問題で直すところが残れば, 段のボタンの前に数と直すところへ移るボタンを出す', () => {
    const parts = [
      { index: 0, name: '天気', exportable: true, export_error: null },
    ] as unknown as ProblemPart[]
    const { onJump } = show({
      problem: { ...PROBLEM, exportable: false, parts },
      errorCount: 2,
      firstError: 'ml.parts.0.task',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '全ての問いに答えました。直すところが 2 件残っています。学習のプロジェクトは段ごとに書き出します。',
    )
    const buttons = screen.getAllByRole('button')
    expect(buttons.map((b) => b.textContent)).toEqual(['直すところへ', '「天気」の段を書き出す'])
    fireEvent.click(buttons[0]!)
    expect(onJump).toHaveBeenCalledWith('ml.parts.0.task')
  })

  it('機械学習を使わないで終えれば, データで確かめていないことと確かめ方を添えて一覧へのリンクを出す', () => {
    show({ problem: { ...PROBLEM, uses_ml: false, exportable: false, finished: true } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '使わない判断は、データでは確かめていません。今のやり方で足りるかを確かめるなら、5 の「機械学習を使いますか」を「はい」に戻し、「機械学習を使わない比べる相手は何ですか」に今のやり方を書いてください。配分やルートを最適にしたいときや、方程式を解きたいときは、5 の「機械学習を使いますか」で「はい」に変えて、使うものと式を書くと、解くためのコードを書き出せます。',
    )
    expect(screen.getByRole('link', { name: '問題の一覧へ' })).toBeInTheDocument()
  })

  it('機械学習を使わないで直すところが残れば, 直すと終えられると出す', () => {
    show({
      problem: { ...PROBLEM, uses_ml: false, exportable: false },
      errorCount: 1,
      firstError: 'issue.pain',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '問いは全て済みましたが、直すところが 1 件残っています。直すと、問題の設定を終えられます。',
    )
    expect(screen.getByRole('button', { name: '直すところへ' })).toBeInTheDocument()
  })

  /** 合うテンプレートの無い課題を書き終えた問題 (近いテンプレートの有無は役割の問いの選択肢で決まる. 「式で組み立てる」はいつも選べる) */
  const ownOf = (near: boolean): Problem =>
    ({
      ...PROBLEM,
      exportable: false,
      own: true,
      written: true,
      summary: ['作りたいもの: 3D を出すモデル。', '手がかり: 数式や観測の仕組み。'],
      questions: [
        {
          id: 'ml.parts.0.role',
          title: 'どのテンプレートから始めますか',
          value: 'own',
          choices: [
            ...(near ? [{ value: 'predict', label: '予測する' }] : []),
            { value: 'compose', label: '式で組み立てる (使うものと式を書く)' },
            { value: 'own', label: '合うテンプレートは無い' },
          ],
        },
      ],
    }) as unknown as Problem

  /** 「式で組み立てる」に選び直すと, 学習のコードまで進めることを伝える文 */
  const COMPOSE =
    '良し悪しを数の式で書けるなら、「どのテンプレートから始めますか」で「式で組み立てる」に選び直すと、使うものと式を書くだけで学習のコードを書き出せます。'
  /** 選び直さずに終えるときの文 */
  const ENDING =
    '「合うテンプレートは無い」のままなら、学習のコードは書き出さず、問題の設定はこれで終わりです。'

  it('合うテンプレートの無い課題を書き終えたら, 式で組み立てる道を終わりより先に伝え, 書いた形を読ませる', () => {
    const { onJump } = show({ problem: ownOf(true) })
    const note = screen.getByRole('group')
    expect(note).toHaveTextContent(
      `課題の形を書き終えました。${COMPOSE}近いテンプレートから始めるときも、同じ問いで選び直せます。`,
    )
    expect(note.textContent?.indexOf(COMPOSE)).toBeLessThan(note.textContent!.indexOf(ENDING))
    expect(screen.queryByRole('button', { name: /書き出す/ })).toBeNull()
    const written = screen.getByRole('list', { name: '書いた課題の形' })
    expect(within(written).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'コピーする' })).toBeInTheDocument()
    // 初めのボタンで, 役割の問いへ移って選び直せる
    expect(within(note).getAllByRole('button')[0]).toHaveAccessibleName('テンプレートを選び直す')
    fireEvent.click(screen.getByRole('button', { name: 'テンプレートを選び直す' }))
    expect(onJump).toHaveBeenCalledWith('ml.parts.0.role')
  })

  it('近いテンプレートが無ければ, 式で組み立てる道だけを伝え, 近いテンプレートがあるとは言わない', () => {
    const { onJump } = show({ problem: { ...ownOf(false), support: ROBOT } })
    expect(screen.getByRole('group')).toHaveTextContent(`課題の形を書き終えました。${COMPOSE}`)
    expect(screen.getByRole('group')).not.toHaveTextContent('テンプレートから始めるとき')
    fireEvent.click(screen.getByRole('button', { name: 'テンプレートを選び直す' }))
    expect(onJump).toHaveBeenCalledWith('ml.parts.0.role')
  })

  it('学ばない課題では, 学習でなく, 式を解くためのコードを書き出せると伝える', () => {
    show({ problem: { ...ownOf(false), support: supportOf('untrained') } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '良さや条件を式で書けるなら、「どのテンプレートから始めますか」で「式で組み立てる」に選び直すと、使うものと式を書くだけで解くためのコードを書き出せます。',
    )
  })

  it('「合うテンプレートは無い」しか選べなければ, 選び直す案内を出さずに終わりだけを伝える', () => {
    const problem = ownOf(false)
    const questions = problem.questions.map((question) => ({
      ...question,
      choices: question.choices.filter((choice) => choice.value === 'own'),
    }))
    show({ problem: { ...problem, questions } })
    expect(screen.getByRole('group')).toHaveTextContent(
      '課題の形を書き終えました。学習のコードは書き出さず、問題の設定はこれで終わりです。',
    )
    expect(screen.getByRole('group')).not.toHaveTextContent('選び直')
    expect(screen.queryByRole('button', { name: 'テンプレートを選び直す' })).toBeNull()
  })

  it('足りないものがある課題だけで, テンプレートの状況の行を指す', () => {
    const POINT = '詳しくは、下の「テンプレートの状況」の行に書いてあります。'
    for (const support of [ROBOT, supportOf('partial'), DEFECT, PARTLY]) {
      show({ problem: { ...ownOf(true), support } })
      expect(screen.getByRole('group')).toHaveTextContent(`${ENDING}${POINT}`)
      cleanup()
    }
    // 要約にテンプレートの状況の行が無い課題
    for (const support of [supportOf('ready'), supportOf('untrained'), null, undefined]) {
      show({ problem: { ...ownOf(true), support } })
      expect(screen.getByRole('group')).toHaveTextContent(ENDING)
      expect(screen.getByRole('group')).not.toHaveTextContent('テンプレートの状況')
      cleanup()
    }
  })

  it('段に分けた課題では, 段の書き出せるかの答えを見て, その段の分け方へ移れる', () => {
    const own = ownOf(true)
    const partsOf = (...supports: FormSupport[]) =>
      supports.map((support, index) => ({ index, name: '', own: true, support }))
    const { onSupport } = show({
      problem: {
        ...own,
        questions: own.questions.map((question) => ({ ...question, id: 'ml.parts.1.role' })),
        support: null,
        parts: partsOf(ROBOT, DEFECT) as unknown as ProblemPart[],
      },
    })
    expect(screen.getByRole('group')).toHaveTextContent('下の「テンプレートの状況」の行')
    expect(screen.getByRole('group')).toHaveTextContent('近いテンプレートから始めるときも')
    fireEvent.click(screen.getByRole('button', { name: '段の分け方を見る' }))
    expect(onSupport).toHaveBeenCalledWith(1)
    // 選び直せる段に合うテンプレートがあれば, 近いテンプレートと言わない
    cleanup()
    show({
      problem: {
        ...own,
        support: null,
        parts: partsOf(supportOf('ready'), ROBOT) as unknown as ProblemPart[],
      },
    })
    expect(screen.getByRole('group')).toHaveTextContent('合うテンプレートから始めるときも')
    expect(screen.queryByRole('button', { name: '段の分け方を見る' })).toBeNull()
  })

  it('足りないものは書いた課題の形に任せ, 案内の文では繰り返さない', () => {
    // 要約は, 上の行と重なる 1 文目を省く
    const reason = `テンプレートの状況: ${ROBOT.text.replace(/^.*?。/, '')}`
    const problem = { ...ownOf(false), support: ROBOT }
    show({ problem: { ...problem, summary: [...problem.summary, reason] } })
    expect(screen.getByRole('list', { name: '書いた課題の形' })).toHaveTextContent(reason)
    expect(screen.getByRole('group').textContent?.split('人の実演や好み')).toHaveLength(2)
    expect(screen.queryByRole('button', { name: '段の分け方を見る' })).toBeNull()
  })

  it('段に分ければ学べる課題では, 段の分け方へ移れる', () => {
    for (const support of [DEFECT, PARTLY]) {
      const { onSupport } = show({ problem: { ...ownOf(true), support } })
      fireEvent.click(screen.getByRole('button', { name: '段の分け方を見る' }))
      expect(onSupport).toHaveBeenCalledWith(0)
      cleanup()
    }
  })

  it('合うテンプレートがあるのに選ばなかった課題では, 近いテンプレートと言わない', () => {
    show({ problem: { ...ownOf(true), support: supportOf('ready') } })
    expect(screen.getByRole('group')).toHaveTextContent('合うテンプレートから始めるときも')
  })

  it('合うテンプレートの無い課題に直すところが残れば, 直すと終えられると出す', () => {
    show({
      problem: { ...ownOf(true), written: false },
      errorCount: 1,
      firstError: 'ml.parts.0.keeps',
    })
    expect(screen.getByRole('group')).toHaveTextContent(
      '直すところが 1 件残っています。直すと、問題の設定を終えられます。',
    )
    expect(screen.queryByRole('list', { name: '書いた課題の形' })).toBeNull()
  })

  it('段の中に合うテンプレートの無い段があれば, その段の書き出すボタンを出さず, 理由だけを書く', () => {
    const parts = [
      { index: 0, name: '潜在空間', exportable: false, export_error: '出さない理由', own: true },
      { index: 1, name: '分類', exportable: true, export_error: null },
    ] as unknown as ProblemPart[]
    show({ problem: { ...PROBLEM, exportable: false, parts } })
    expect(screen.queryByRole('button', { name: '「潜在空間」の段を書き出す' })).toBeNull()
    expect(screen.getByRole('button', { name: '「分類」の段を書き出す' })).toBeEnabled()
    expect(screen.getByRole('listitem')).toHaveTextContent(
      '「潜在空間」の段は、合うテンプレートが無いので、書き出しません。',
    )
  })

  it('確認の一覧を作れないときは, 確認の欄を見直すようには案内しない', () => {
    show({
      problem: {
        ...PROBLEM,
        uses_ml: false,
        exportable: false,
        failed: [{ key: 'findings', name: '確認の一覧', reason: '理由。' }],
      },
    })

    expect(screen.getByText(/直すところを確認できないので/)).toBeInTheDocument()
    expect(screen.queryByText(/確認の欄に残っている項目/)).not.toBeInTheDocument()
  })
})
