import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'

import { FailedNote } from './FailedNote'

test('同じ理由で作れなかったものは 1 つにまとめる', () => {
  render(
    <FailedNote
      failed={[
        { key: 'summary', name: '要約', reason: '想定していないエラーです。' },
        { key: 'findings', name: '確認の一覧', reason: '想定していないエラーです。' },
      ]}
    />,
  )

  expect(screen.getByRole('alert').textContent).toContain('これまでに保存した答えは残っています。')
  expect(screen.getByText('作れなかったもの: 要約、確認の一覧')).toBeTruthy()
  expect(screen.getAllByText('想定していないエラーです。')).toHaveLength(1)
})

test('全て作れたら何も出さない', () => {
  const { container } = render(<FailedNote failed={[]} />)

  expect(container.textContent).toBe('')
})
