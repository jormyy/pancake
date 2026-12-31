// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm'
import { afterEach, expect, it, vi } from 'vitest'
import { configureBrowserDriver } from './browser-agent.mjs'
import { installRuntimeOverrides } from './browser-runtime-overrides.mjs'
import { confirmTradeAcceptance } from './confirm-trade-acceptance.mjs'
import { runWithScenarioResourceOwner } from './scenario-resource-owner.mjs'
import { browser, clickTestId } from './trade-browser-harness.mjs'

afterEach(() => {
  configureBrowserDriver()
  vi.useRealTimers()
  document.body.replaceChildren()
})

function inPage(page: object, command: (args: string[]) => void | Promise<void>, act: () => Promise<unknown>) {
  configureBrowserDriver({
    list: async () => '',
    async run({ args }) {
      if (args[0] === 'eval') return JSON.stringify(runInNewContext(args[1], { window: page, document, Event }))
      if (args[0] !== 'close') await command(args)
      return ''
    },
  })
  return runWithScenarioResourceOwner('browser interaction', act)
}

it('reopens the app and persists overrides when the first navigation still exposes about:blank', async () => {
  const env = {
    frontendUrl: 'http://127.0.0.1:8082/sign-in', apiBaseUrl: 'http://127.0.0.1:54321/functions/v1/api',
    supabaseUrl: 'http://127.0.0.1:54321', anonKey: 'fixture-public',
  }
  const opens: string[] = []
  const page = {
    get localStorage() {
      if (opens.length < 2) throw new DOMException('Storage unavailable on about:blank', 'SecurityError')
      return window.localStorage
    },
  }
  await inPage(page, ([, url]) => { opens.push(url) }, () => installRuntimeOverrides(browser, 'app', env))
  expect(opens).toEqual([opens[0], opens[0], env.frontendUrl])
  expect(new URL(opens[1]).searchParams.get('pancake_api_url')).toBe(env.apiBaseUrl)
  expect(localStorage.getItem('PANCAKE_API_URL')).toBe(env.apiBaseUrl)
  expect(localStorage.getItem('PANCAKE_SUPABASE_URL')).toBe(env.supabaseUrl)
  expect(localStorage.getItem('PANCAKE_SUPABASE_PUBLIC_KEY')).toBe(env.anonKey)
})

it('delivers the emulated width to both resize listeners when the browser emits no events', async () => {
  const visualViewport = Object.assign(new EventTarget(), { width: 1280 })
  const page = Object.assign(new EventTarget(), { innerWidth: 1280, visualViewport })
  const widths: Record<string, number> = {}
  page.addEventListener('resize', () => { widths.window = page.innerWidth })
  visualViewport.addEventListener('resize', () => { widths.visual = visualViewport.width })
  await inPage(page, ([, , width]) => {
    page.innerWidth = visualViewport.width = Number(width)
  }, () => browser('app', ['set', 'viewport', '390', '844']))
  expect(widths).toEqual({ window: 390, visual: 390 })
})

it.each(['trade-edit-saved', 'trade-confirm-accept'])('waits for the read to enable %s and clicks once', async id => {
  vi.useFakeTimers({ now: 0 })
  const button = document.createElement('button')
  button.dataset.testid = id
  button.getBoundingClientRect = () => new DOMRect(0, 0, 100, 44)
  button.disabled = true
  document.body.append(button)
  const delivered = vi.fn()
  button.addEventListener('click', delivered)
  const click = vi.spyOn(button, 'click')
  const action = inPage(window, async ([command, value]) => {
    if (command === 'wait') await new Promise(resolve => setTimeout(resolve, Number(value)))
    if (command === 'click') document.querySelector<HTMLElement>(value)?.click()
  }, () => id === 'trade-confirm-accept' ? confirmTradeAcceptance({ session: 'trades' }) : clickTestId('trades', id, 'Edit'))
  await vi.advanceTimersByTimeAsync(1000)
  expect(click).not.toHaveBeenCalled()
  button.disabled = false
  await Promise.all([action, vi.runAllTimersAsync()])
  expect(delivered).toHaveBeenCalledOnce()
})
