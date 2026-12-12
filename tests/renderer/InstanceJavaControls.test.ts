// @vitest-environment jsdom
import { createElement } from 'react'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { InstanceJavaControls } from '../../src/renderer/src/components/InstanceJavaControls'
import type { InstanceSummary } from '../../src/shared/dto'

function instance(path?: string): InstanceSummary {
  return {
    schemaVersion: 3,
    id: '0f0f0f0f-1111-4222-8333-444444444444',
    name: '测试实例',
    directory: '0f0f0f0f-1111-4222-8333-444444444444',
    rootId: '00000000-0000-4000-8000-000000000001',
    revision: 1,
    minecraftVersion: '1.20.1',
    loader: { type: 'fabric', version: '0.16.9', versionId: 'fabric-loader-0.16.9-1.20.1' },
    java: path ? { mode: 'manual', path } : { mode: 'auto' },
    runtimeJavaMajor: 17,
    source: { kind: 'manual' },
    installedAt: '2026-01-02T03:04:05.000Z',
    installTaskId: 'task-1',
    modCount: 0,
    playable: true,
    rootState: 'ready'
  }
}

afterEach(() => {
  cleanup()
})

describe('InstanceJavaControls', () => {
  it('keeps an unsaved manual path across refreshes and resets it when the source path changes', () => {
    const props = {
      disabled: false,
      onChanged: vi.fn(),
      onTasksChanged: vi.fn()
    }
    const view = render(
      createElement(InstanceJavaControls, { ...props, instance: instance('/opt/java/17/bin/java') })
    )
    const input = view.getByLabelText(/手动 Java 路径/) as HTMLInputElement
    expect(input.value).toBe('/opt/java/17/bin/java')

    fireEvent.change(input, { target: { value: '/custom/java' } })
    expect(input.value).toBe('/custom/java')

    view.rerender(
      createElement(InstanceJavaControls, {
        ...props,
        instance: { ...instance('/opt/java/17/bin/java'), name: '刷新后的名称' }
      })
    )
    expect(input.value).toBe('/custom/java')

    view.rerender(
      createElement(InstanceJavaControls, { ...props, instance: instance('/opt/java/21/bin/java') })
    )
    expect(input.value).toBe('/opt/java/21/bin/java')
  })
})
