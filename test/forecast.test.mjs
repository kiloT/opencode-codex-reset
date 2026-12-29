import assert from "node:assert/strict"
import test from "node:test"
import { desktopSnapshot, readSources } from "../forecast.mjs"

const now = Date.parse("2026-12-29T14:00:00Z")
const updated = new Date(now).toISOString()
const url = "https://x.com/thsottiaux/status/2137714741552595054"

async function read(disabled, overrides = {}) {
  const fixtures = {
    "codex-reset.com": { profile: { handle: "thsottiaux" }, tweets: [{ url, text: "We will reset again tomorrow" }] },
    "tiboreset.com": { prob_24: 99, prob_48: 99, promise_active: true, promise_url: url, forecast_updated_at: updated },
    "codex-resets.site": { snapshot: { forecast: { chance: 83, chance48: 83 }, generatedAt: updated } },
    "codex.gussuriworks.com": {
      schemaVersion: "public-v1", viewModel: { probability24h: 0.871, probability48h: 0.938 }, checkedAt: updated,
    },
    ...overrides,
  }
  return readSources(async (target) => {
    const { hostname, pathname } = new URL(target)
    const data = fixtures[hostname]
    return data && pathname !== "/X-posts" ? Response.json(data) : new Response(null, { status: 503 })
  }, disabled)
}

test("a day-only announcement keeps its calendar boundaries; each model counts once per window", async () => {
  const sources = await read()
  const mirror = sources.find((source) => source.id === "tibo-forecast")
  const result = desktopSnapshot([...sources, mirror], now)
  assert.equal(result.status, "Reset announced")
  assert.equal(result.window.start, Date.parse("2026-12-29T08:00Z"))
  assert.equal(result.window.end, Date.parse("2026-12-30T08:00Z"))
  assert.deepEqual(result.estimates, [
    { hours: 24, percent: 90, count: 3 },
    { hours: 48, percent: 92, count: 3 },
  ])
  assert.deepEqual(desktopSnapshot(sources, now, now + 3 * 3600000).estimates, [])
})

test("missing and disabled forecasts do not dilute valid zero and 100 percent estimates", async () => {
  const sources = await read(["observatory"], {
    "tiboreset.com": { prob_24: 0, prob_48: null, forecast_updated_at: updated },
    "codex-resets.site": { snapshot: { forecast: { chance: 100, chance48: 100 }, generatedAt: updated } },
  })
  assert.deepEqual(desktopSnapshot(sources, now).estimates, [
    { hours: 24, percent: 50, count: 2 },
    { hours: 48, percent: 100, count: 1 },
  ])
})

test("discard malformed odds and forecasts tied to a different announcement", async () => {
  const sources = await read(["codex-resets"], {
    "tiboreset.com": { prob_24: 99, promise_active: true, promise_url: url.slice(0, -1) + "5", forecast_updated_at: updated },
    "codex.gussuriworks.com": {
      schemaVersion: "public-v1", viewModel: { probability24h: -1, probability48h: 2 }, checkedAt: updated,
    },
  })
  assert.deepEqual(desktopSnapshot(sources, now).estimates, [])
})
