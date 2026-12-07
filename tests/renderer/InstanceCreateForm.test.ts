// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InstanceCreateForm } from '../../src/renderer/src/components/InstanceCreateForm'
import type { GameVersionInfo, LoaderCatalog } from '../../src/shared/dto'

const GAMES: GameVersionInfo[] = [
  { id: '1.21.5', type: 'release' },
  { id: '24w14a', type: 'snapshot' }
]

const SNAPSHOT_CATALOG: LoaderCatalog = {
  game: GAMES[1],
  loader: 'fabric',
  versions: [{ version: '0.16.9', stable: true }]
}

const catalogGames = vi.fn()
const catalogLoaders = vi.fn()
const create = vi.fn()

beforeEach(() => {
  catalogGames.mockReset().mockResolvedValue({ ok: true, value: GAMES })
  catalogLoaders.mockReset().mockResolvedValue({ ok: true, value: SNAPSHOT_CATALOG })
  create.mockReset().mockResolvedValue({ ok: true, value: { id: 'task-1' } })
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: { instances: { catalogGames, catalogLoaders, create } }
  })
})

afterEach(() => {
  cleanup()
})

function selectValue(element: HTMLElement): string {
  return (element as HTMLSelectElement).value
}

describe('InstanceCreateForm', () => {
  it('resets a hidden snapshot selection when release-only filtering is enabled', async () => {
    const view = render(createElement(InstanceCreateForm, { onCreated: vi.fn() }))
    fireEvent.click(view.getByText('加载游戏版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('1.21.5'))

    fireEvent.click(view.getByLabelText(/仅正式版/))
    fireEvent.change(view.getByLabelText(/^游戏版本$/), { target: { value: '24w14a' } })
    await waitFor(() => expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('24w14a'))

    fireEvent.click(view.getByText('查询加载器版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^加载器版本$/))).toBe('0.16.9'))
    expect(catalogLoaders).toHaveBeenCalledWith('24w14a', 'fabric')

    fireEvent.click(view.getByLabelText(/仅正式版/))

    await waitFor(() => {
      expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('1.21.5')
      expect(selectValue(view.getByLabelText(/^加载器版本$/))).toBe('')
    })
    expect(create).not.toHaveBeenCalled()
  })

  it('offers every registered loader including Forge and NeoForge', async () => {
    const view = render(createElement(InstanceCreateForm, { onCreated: vi.fn() }))
    const loaderSelect = view.getByLabelText(/^加载器$/)
    const options = within(loaderSelect).getAllByRole('option') as HTMLOptionElement[]

    for (const loader of ['fabric', 'quilt', 'forge', 'neoforge', 'liteloader']) {
      expect(options.find((option) => option.value === loader)?.disabled).toBe(false)
    }

    fireEvent.change(loaderSelect, { target: { value: 'forge' } })
    expect(selectValue(loaderSelect)).toBe('forge')
  })

  it('does not submit twice while the first create request is pending', async () => {
    const onCreated = vi.fn()
    const view = render(createElement(InstanceCreateForm, { onCreated }))
    fireEvent.click(view.getByText('加载游戏版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('1.21.5'))
    fireEvent.click(view.getByText('查询加载器版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^加载器版本$/))).toBe('0.16.9'))

    let resolveCreate!: (value: { ok: true; value: { id: string } }) => void
    const pendingCreate = new Promise<{ ok: true; value: { id: string } }>((resolve) => {
      resolveCreate = resolve
    })
    create.mockReturnValue(pendingCreate)
    const form = view.container.querySelector('form')
    if (!form) throw new Error('form is missing')

    fireEvent.submit(form)
    fireEvent.submit(form)
    expect(create).toHaveBeenCalledTimes(1)

    resolveCreate({ ok: true, value: { id: 'task-2' } })
    await waitFor(() => expect(onCreated).toHaveBeenCalledTimes(1))
  })

  it('drops a loader response for a game version that is no longer selected', async () => {
    const games = [
      { id: '1.21.5', type: 'release' as const },
      { id: '1.20.1', type: 'release' as const }
    ]
    catalogGames.mockResolvedValue({ ok: true, value: games })
    let resolveLoaders!: (value: { ok: true; value: LoaderCatalog }) => void
    const pendingLoaders = new Promise<{ ok: true; value: LoaderCatalog }>((resolve) => {
      resolveLoaders = resolve
    })
    catalogLoaders.mockReturnValue(pendingLoaders)
    const view = render(createElement(InstanceCreateForm, { onCreated: vi.fn() }))
    fireEvent.click(view.getByText('加载游戏版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('1.21.5'))

    fireEvent.click(view.getByText('查询加载器版本'))
    expect(catalogLoaders).toHaveBeenCalledWith('1.21.5', 'fabric')
    fireEvent.change(view.getByLabelText(/^游戏版本$/), { target: { value: '1.20.1' } })
    expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('1.20.1')

    await act(async () => {
      resolveLoaders({ ok: true, value: SNAPSHOT_CATALOG })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    // The resolved stale response must have been flushed through React before
    // asserting it was discarded; otherwise a deleted guard could still pass.
    expect(selectValue(view.getByLabelText(/^加载器版本$/))).toBe('')
    expect(view.queryByText(/已加载 Fabric/)).toBeNull()
  })

  it('disables editing and ignores submits while disabled or pending', async () => {
    const view = render(createElement(InstanceCreateForm, { disabled: true, onCreated: vi.fn() }))
    expect((view.getByLabelText(/实例名称/) as HTMLInputElement).disabled).toBe(true)
    expect((view.getByText('加载游戏版本') as HTMLButtonElement).disabled).toBe(true)

    view.rerender(createElement(InstanceCreateForm, { disabled: false, onCreated: vi.fn() }))
    fireEvent.click(view.getByText('加载游戏版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^游戏版本$/))).toBe('1.21.5'))
    fireEvent.click(view.getByText('查询加载器版本'))
    await waitFor(() => expect(selectValue(view.getByLabelText(/^加载器版本$/))).toBe('0.16.9'))

    let resolveCreate!: (value: { ok: true; value: { id: string } }) => void
    create.mockReturnValue(
      new Promise<{ ok: true; value: { id: string } }>((resolve) => {
        resolveCreate = resolve
      })
    )
    const form = view.container.querySelector('form')
    if (!form) throw new Error('form is missing')

    fireEvent.submit(form)
    await waitFor(() =>
      expect((view.getByLabelText(/实例名称/) as HTMLInputElement).disabled).toBe(true)
    )
    expect((view.getByLabelText(/仅正式版/) as HTMLInputElement).disabled).toBe(true)
    fireEvent.submit(form)
    expect(create).toHaveBeenCalledTimes(1)

    await act(async () => {
      resolveCreate({ ok: true, value: { id: 'task-3' } })
    })

    view.rerender(createElement(InstanceCreateForm, { disabled: true, onCreated: vi.fn() }))
    fireEvent.submit(form)
    expect(create).toHaveBeenCalledTimes(1)
  })
})
