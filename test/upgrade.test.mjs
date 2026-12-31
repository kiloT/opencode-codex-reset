import assert from "node:assert/strict"
import test from "node:test"
import plugin from "../server.js"
import pkg from "../package.json" with { type: "json" }

test("live upgrades isolate old parser closures while projects share the new feed", async (t) => {
  const legacy = Symbol.for("opencode-codex-reset.feeds.v2")
  const current = Symbol.for(`opencode-codex-reset.feeds.${pkg.version}`)
  globalThis[legacy] = new Map([["[30,[]]", { subscribe() { assert.fail("old parser reused") } }]])
  t.after(() => { delete globalThis[legacy] })
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }))
  const published = Promise.withResolvers()
  const ctx = {
    rpc: { register: async () => ({ events: { emit: published.resolve } }) },
    command: { transform() {} }, session: { hook() {} },
  }
  const first = await plugin.setup(ctx)
  const second = await plugin.setup(ctx)
  assert.equal(await published.promise, "snapshot")
  assert.equal(globalThis[current].size, 1)
  first()
  assert.equal(globalThis[current].size, 1)
  second()
  assert.equal(globalThis[current].size, 0)
})
