'use strict'
const path = require('node:path')

// The client constructs the NT session itself. A second create() produces a
// different, uninitialized session. Keep only the active factory's result.
function sessionProvider(sdk) {
  const Startup = sdk.NodeIQQNTStartupSessionWrapper
  const Session = sdk.NodeIQQNTWrapperSession
  let active
  const factory = Object.create(Startup)
  for (const key of ['create', 'createWithModuleList']) {
    if (typeof Startup[key] !== 'function') continue
    Object.defineProperty(factory, key, {
      value(...args) {
        const instance = Reflect.apply(Startup[key], Startup, args)
        active = instance
        return instance
      }
    })
  }
  sdk.NodeIQQNTStartupSessionWrapper = factory
  return () => {
    const id = active?.getSessionIdList()?.get('nt')
    if (!id) return
    return Session.getNTWrapperSession(id)
  }
}

// Development image only. QQ loads this single addon outside CommonJS's cache.
// Observe its successful initialization in this app, then immediately restore
// Node's normal loader. No other addon is adapted, and the original launcher
// keeps ownership of login, session startup and teardown.
function launch(start) {
  const expected = path.join(process.resourcesPath, 'app', 'wrapper.node')
  const original = process.dlopen
  let session
  const restore = () => {
    if (process.dlopen === loadQQ) process.dlopen = original
  }
  function loadQQ(mod, file, ...flags) {
    const value = Reflect.apply(original, this, [mod, file, ...flags])
    if (file === expected) {
      restore()
      try { session = sessionProvider(mod.exports) } catch { /* unsupported version */ }
    }
    return value
  }
  process.dlopen = loadQQ
  try { start() }
  catch (err) { restore(); throw err }
  setTimeout(restore, 15000).unref()
  return () => session?.()
}

module.exports = { sessionProvider, launch }
