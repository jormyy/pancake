export function installPushEmulation(config) {
  const KEY = 'pancake-verify-push-state'
  const base64Url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
  const readState = () => {
    try { return JSON.parse(localStorage.getItem(KEY) || 'null') } catch { return null }
  }
  const writeState = value => {
    try { localStorage.setItem(KEY, JSON.stringify(value)) } catch {}
  }
  const stored = readState() || { permission: config.permission, subscription: null }
  const current = { permission: stored.permission, subscription: stored.subscription }
  const persist = () => writeState(current)

  try { Object.defineProperty(navigator, 'standalone', { configurable: true, get: () => config.standalone }) } catch {}
  const realMatchMedia = window.matchMedia.bind(window)
  window.matchMedia = query => query === '(display-mode: standalone)'
    ? { matches: config.standalone, media: query, onchange: null, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } }
    : realMatchMedia(query)

  const RealNotification = window.Notification
  class FakeNotification {}
  if (RealNotification) Object.setPrototypeOf(FakeNotification, RealNotification)
  Object.defineProperty(FakeNotification, 'permission', { get: () => current.permission })
  FakeNotification.requestPermission = () => {
    current.permission = config.requestPermission
    persist()
    return Promise.resolve(config.requestPermission)
  }
  Object.defineProperty(window, 'Notification', { configurable: true, writable: true, value: FakeNotification })

  const newKeys = async () => {
    const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
    return { p256dh: base64Url(publicKey), auth: base64Url(crypto.getRandomValues(new Uint8Array(16))) }
  }
  class FakePushSubscription {
    constructor(record) {
      this.endpoint = record.endpoint
      this.options = { applicationServerKey: Uint8Array.from(record.applicationServerKey) }
      this.record = record
    }
    toJSON() { return { endpoint: this.endpoint, keys: this.record.keys, expirationTime: null } }
    async unsubscribe() { current.subscription = null; persist(); return true }
  }
  const manager = {
    async getSubscription() {
      return current.subscription ? new FakePushSubscription(current.subscription) : null
    },
    async subscribe(options) {
      if (config.failSubscribe) throw new Error('Registration failed')
      if (!current.subscription) {
        current.subscription = {
          endpoint: `https://web.push.apple.com/verify-${crypto.randomUUID()}`,
          keys: await newKeys(),
          applicationServerKey: Array.from(new Uint8Array(options.applicationServerKey ?? new Uint8Array(65))),
        }
        persist()
      }
      return new FakePushSubscription(current.subscription)
    },
  }
  class FakePushManager {}
  Object.defineProperty(window, 'PushManager', { configurable: true, writable: true, value: FakePushManager })
  try { Object.defineProperty(ServiceWorkerRegistration.prototype, 'pushManager', { configurable: true, get: () => manager }) } catch {}
}
