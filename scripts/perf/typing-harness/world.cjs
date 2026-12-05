/**
 * Main-world half of the mock: wraps the (possibly contextBridge-exposed)
 * overrides in a Proxy so every other preload method resolves harmlessly.
 * Loaded as a classic script by harness.html before the app's module script,
 * or required directly by the preload when the bridge is off.
 */
(function (root) {
  'use strict'
  function universal(name, real) {
    const target = function () {}
    return new Proxy(target, {
      get(_t, key) {
        if (typeof key === 'symbol') return undefined
        if (key === 'then') return undefined
        if (real && key in real) {
          const v = real[key]
          return v && typeof v === 'object' && !Array.isArray(v) ? universal(key, v) : v
        }
        return universal(key, null)
      },
      apply() {
        if (/^on[A-Z]/.test(name)) return () => {}
        if (/^list/.test(name)) return Promise.resolve([])
        return Promise.resolve(undefined)
      },
    })
  }
  function install(win, overrides) {
    try { win.localStorage.setItem('workspace.onboarded.v2', 'true') } catch {}
    win.workspace = universal('workspace', overrides)
  }
  if (typeof module !== 'undefined') module.exports = { install }
  else install(root, root.__ws)
})(typeof window !== 'undefined' ? window : globalThis)
