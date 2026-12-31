import assert from "node:assert/strict"
import test from "node:test"
import { desktopSnapshot, readSources } from "../forecast.mjs"

const now = Date.parse("2026-12-29T14:00:00Z")
const updated = new Date(now).toISOString()
const url = "https://x.com/thsottiaux/status/2137714741552595054"

function snapshot(text, timestamp = "2026-12-31T04:13:28Z") {
  const at = Date.parse(timestamp)
  return desktopSnapshot([{ primary: true, posts: [{ id: "1", text, at, url }] }], at)
}

test("December posts use the Pacific publication day, including follow-up sentences", () => {
  for (const text of [
    "At the time of announcing the last reset of the year, I had already scheduled another one. See you tomorrow.",
    "@Cowsep Tomorrow = Reset",
    "Tomorrow, we reset again. Will just say that it will by by EOD.",
  ]) {
    const { window } = snapshot(text)
    assert.equal(window.calendarDate, "2026-12-31")
    assert.equal(window.end, Date.parse("2027-01-01T08:00Z"))
  }
  const plus = snapshot("Plus reset got a bit stuck, but done now. Tomorrow there is another one to celebrate the holidays. Lands by 4pm PST.", "2026-12-27T01:21Z")
  assert.equal(plus.window.end, Date.parse("2026-12-28T00:00Z"))
  assert.equal(plus.window.clockMode, "by")
  const propagation = snapshot("OK. We're going, will be propagated by 6pm PST.", "2026-12-30T01:37Z")
  assert.equal(propagation.window.end, Date.parse("2026-12-30T02:00Z"))
})

test("calendar dates, weekdays, UTC, relative times and Pacific daylight saving", () => {
  for (const date of ["Jan 1st", "1 January 2027", "2027-01-01", "Friday", "the day after tomorrow"]) {
    assert.equal(snapshot(`Reset scheduled for ${date} at 16:30 PT`).window.end, Date.parse("2027-01-02T00:30Z"), date)
  }
  assert.equal(snapshot("Reset lands today at 15:30 UTC").window.end, Date.parse("2026-12-31T15:30Z"))
  assert.equal(snapshot("We will reset in 90 minutes").window.end, Date.parse("2026-12-31T05:43:28Z"))
  const spring = snapshot("Reset tomorrow", "2027-03-13T18:00Z").window
  assert.equal(spring.end - spring.start, 23 * 3600000)
  for (const text of ["Reset scheduled for February 30 at 4pm PT", "Maybe a reset tomorrow?", "Banked reset tomorrow", "No reset on Friday", "Reset landed. See you tomorrow."]) {
    assert.equal(snapshot(text).window, null, text)
  }
})

test("only current forecasts matching the post can supply missing timing; range beats deadline", async () => {
  const end = "2026-12-30T08:00Z"
  const sources = await read([], {
    "codex-reset.com": { profile: { handle: "thsottiaux" }, tweets: [{ url, text: "We will reset again" }] },
    "codex-resets.site": { snapshot: { watch: { tweetUrl: url }, forecast: { source: "watch", deadline: end }, generatedAt: updated } },
    "codex.gussuriworks.com": { schemaVersion: "public-v1", checkedAt: updated, viewModel: { activeWindow: {
      active: true, kind: "official", source: url, expectedPrecision: "range", expectedAt: "2026-12-29T08:00Z", expectedEndAt: end,
    } } },
  })
  assert.equal(desktopSnapshot(sources, now).window.tracker, "Codex Reset Observatory")
  sources.find(s => s.id === "observatory").prediction.promiseID = "other"
  assert.equal(desktopSnapshot(sources, now).window.clockMode, "by")
  assert.equal(desktopSnapshot(sources, now, now + 3 * 3600000).window, null)
  sources.find(s => s.id === "codex-resets").prediction.stale = true
  assert.equal(desktopSnapshot(sources, now).window, null)
})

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

test("a new post repeating the same day keeps forecasts tied to the first announcement", async () => {
  const sources = await read()
  const feed = sources.find(s => s.id === "codex-reset")
  const at = feed.posts[0].at + 1000
  feed.posts.push({ at, text: "Tomorrow = Reset", id: "second" })
  const result = desktopSnapshot(sources, now)
  assert.equal(result.announcement.id, "second")
  assert.equal(result.estimates[0].count, 3)
  feed.posts[1].text = "Reset scheduled for January 1"
  assert.equal(desktopSnapshot(sources, now).estimates[0].count, 2)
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
