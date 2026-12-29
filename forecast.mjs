const hour = 3_600_000
const day = 24 * hour
const pacific = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
})
const offset = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles", timeZoneName: "longOffset",
})
const postLink = /^https:\/\/(?:x|twitter)\.com\/thsottiaux\/status\/(\d{15,20})\/?$/i
const entity = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" }

function plain(value) {
  return value.replace(/<[^>]*>/g, " ").replace(/&([a-z]+|#39);/gi, (match, key) => entity[key] ?? match).trim()
}

function post(url, body, timestamp) {
  const id = typeof url === "string" && url.match(postLink)?.[1]
  if (!id || typeof body !== "string" || !body.trim()) return
  // X post IDs encode the publication time; mirror event dates can describe a different moment.
  const at = Number((BigInt(id) >> 22n) + 1288834974657n)
  const text = body.slice(0, 1500).replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim()
  const reportedAt = Date.parse(timestamp)
  return { id, at, text, url: `https://x.com/thsottiaux/status/${id}`, reportedAt }
}

function codexFeed(json) {
  if (!Array.isArray(json.tweets) || json.profile?.handle?.toLowerCase() !== "thsottiaux") throw Error("Unexpected feed format")
  return json.tweets.map((row) => post(row?.url, row?.text, row?.at))
}

function tiboPosts(html) {
  const rows = [...html.matchAll(/<article class="log-item xp-row"[^>]*>([\s\S]*?)<\/article>/g)]
  if (!rows.length) throw Error("Unexpected post markup")
  return rows.map(([, block]) => post(
    block.match(/class="log-item-link" href="([^"]+)"/)?.[1],
    plain(block.match(/<p class="log-item-text[^"]*"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""),
    block.match(/<time[^>]*datetime="([^"]+)"/)?.[1],
  ))
}

function resetTracker(html) {
  if (!html.includes('id="codex-checked-at"')) throw Error("Unexpected tracker markup")
  const quote = html.match(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>\s*<a class="announcement-link" href="([^"]+)"/)
  return quote ? [post(quote[2], plain(quote[1]))] : []
}

function tiboForecast(data) {
  const promiseID = data.promise_active ? data.promise_url?.match(postLink)?.[1] : null
  if (data.promise_active && !promiseID) throw Error("Unknown announcement")
  return {
    odds: { 24: data.prob_24, 48: data.prob_48 },
    updatedAt: Date.parse(data.forecast_updated_at), stale: data.delayed, promiseID,
  }
}

function codexResetsForecast({ snapshot }) {
  const { forecast, generatedAt, watch } = snapshot
  return {
    odds: { 24: forecast.chance, 48: forecast.chance48 },
    updatedAt: Date.parse(generatedAt),
    expiresAt: Date.parse(forecast.deadline ?? watch?.expiresAt),
    promiseID: forecast.source === "watch" ? watch?.tweetUrl?.match(postLink)?.[1] : null,
  }
}

function observatoryForecast({ schemaVersion, checkedAt, dataHealth, viewModel }) {
  if (schemaVersion !== "public-v1") throw Error("Unknown forecast schema")
  const { probability24h, probability48h, activeWindow } = viewModel
  // The public API uses fractions; the site publishes whole percentages.
  const percent = (p) => Number.isFinite(p) && p >= 0 && p <= 1 ? Math.round(p * 100) : undefined
  const notice = activeWindow?.active && activeWindow.kind === "official" ? activeWindow : null
  return {
    odds: { 24: percent(probability24h), 48: percent(probability48h) },
    updatedAt: Date.parse(checkedAt), stale: dataHealth?.stale,
    expiresAt: Date.parse(notice?.expectedEndAt), promiseID: notice?.source?.match(postLink)?.[1],
  }
}

function whenReset(json) {
  if (!Array.isArray(json.posts)) throw Error("Unexpected archive format")
  return json.posts.filter((row) => row?.provider === "codex").map((row) => post(row.url, row.text, row.announcedAt))
}

const sources = [
  { id: "codex-reset", name: "codex-reset.com", url: "https://codex-reset.com/", api: "https://codex-reset.com/api/feed", parse: codexFeed, family: "codex-reset", primary: true, minMinutes: 1 },
  { id: "tibo-posts", name: "Tibo Reset Tracker", url: "https://tiboreset.com/X-posts", parse: tiboPosts, family: "codex-reset", primary: true },
  { id: "reset-tracker", name: "Reset Tracker", url: "https://reset-tracker.com/codex/", parse: resetTracker, family: "reset-tracker", primary: true },
  { id: "whenreset", name: "whenreset.dev", url: "https://whenreset.dev/", api: "https://whenreset.dev/api/archive", parse: whenReset, family: "whenreset" },
  { id: "tibo-forecast", name: "Tibo Reset Forecast", url: "https://tiboreset.com/forecast", family: "codex-reset",
    api: "https://tiboreset.com/wp-content/uploads/tiboreset/v1/notify.json", parse: tiboForecast },
  { id: "codex-resets", name: "codex-resets.site", url: "https://codex-resets.site/", family: "codex-resets",
    api: "https://codex-resets.site/api/status", parse: codexResetsForecast },
  { id: "observatory", name: "Codex Reset Observatory", url: "https://codex.gussuriworks.com/en", family: "observatory",
    api: "https://codex.gussuriworks.com/api/current", parse: observatoryForecast, minMinutes: 10 },
]

async function download(source, request) {
  const response = await request(source.api ?? source.url, {
    signal: AbortSignal.timeout(7000),
    redirect: "error",
    headers: {
      accept: source.api ? "application/json" : "text/html",
      "user-agent": "opencode-codex-reset/0.1.1 (+https://github.com/kiloT/opencode-codex-reset)",
    },
  })
  if (!response.ok) throw Error(`HTTP ${response.status}`)
  const decoder = new TextDecoder()
  let result = ""
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    if (bytes > 2 * 1024 * 1024) throw Error("Response exceeds 2 MB")
    result += decoder.decode(chunk, { stream: true })
  }
  return result + decoder.decode()
}

export async function readSources(request = fetch, disabled = [], previous = []) {
  return Promise.all(sources.map(async ({ parse, ...source }) => {
    if (disabled.includes(source.id)) return { ...source, disabled: true, posts: [] }
    const cached = previous.find((item) => item.id === source.id)
    if (source.minMinutes && cached && Date.now() - cached.readAt < source.minMinutes * 60_000) return cached
    try {
      const body = await download(source, request)
      const parsed = parse(source.api ? JSON.parse(body) : body)
      source.readAt = Date.now()
      return Array.isArray(parsed)
        ? { ...source, posts: parsed.filter(Boolean) }
        : { ...source, posts: [], prediction: parsed }
    } catch {
      return { ...source, error: true, posts: [] }
    }
  }))
}

function localTime(date, hours = 0, minutes = 0) {
  const utc = Date.parse(date + "T00:00:00Z") + hours * hour + minutes * 60_000
  let resolved = utc
  for (let i = 0; i < 2; i++) {
    const zone = offset.formatToParts(resolved).find(({ type }) => type === "timeZoneName").value
    const [, sign, hh, mm] = zone.match(/GMT([+-])(\d\d):(\d\d)/)
    resolved = utc - (sign === "-" ? -1 : 1) * (Number(hh) * hour + Number(mm) * 60_000)
  }
  return resolved
}

function shiftDate(date, days) {
  return new Date(Date.parse(date) + days * day).toISOString().slice(0, 10)
}

function windowFor(text, at) {
  const date = pacific.format(at)
  const target = /\btomorrow\b/i.test(text) ? shiftDate(date, 1) : date
  const clock = text.match(/\b(1[0-2]|[1-9])(?::([0-5]\d))?\s*([ap])\.?m\.?\s*(PT|PST|PDT)\b/i)
  if (clock) {
    const hours = Number(clock[1]) % 12 + (clock[3].toLowerCase() === "p" ? 12 : 0)
    const relation = text.slice(0, clock.index).match(/\b(by|before|around|about|at)\s*$/i)?.[1].toLowerCase()
    const clockMode = relation === "by" || relation === "before" ? "by"
      : relation === "around" || relation === "about" ? "around" : "at"
    return { end: localTime(target, hours, Number(clock[2] ?? 0)), timing: "clock", clockMode }
  }
  if (/\b(?:today|tonight|tomorrow|eod)\b/i.test(text)) {
    return { start: localTime(target), end: localTime(shiftDate(target, 1)), timing: "day", calendarDate: target }
  }
  return { end: at + day, timing: "unknown" }
}

function signals(post) {
  const body = post.text.replace(/https?:\/\/\S+/g, "").replace(/[‘’]/g, "'")
  if (!/\breset(?:s|ting)?\b/i.test(body)) return []
  const events = []
  const sentences = body.split(/(?<=[.!?])\s+(?=[A-Z@])/)
  for (const [index, text] of sentences.entries()) {
    if (/\b(?:password|banked|reset credits?|reset cards?)\b/i.test(text)) continue
    if (/\b(?:no reset|(?:won't|will not|not going to)\s+reset)\b.*\b(?:today|tonight|tomorrow)\b/i.test(text)) {
      events.push({ kind: "negative", ...windowFor(text, post.at) })
    } else if (/\b(?:maybe|might|could|how about|should (?:we|i)|if we)\b/i.test(text) || text.endsWith("?")) {
      if (/\breset\b/i.test(text)) events.push({ kind: "hint", ...windowFor(text, post.at) })
    } else if (/\b(?:we(?:'ll| will)|i(?:'ll| will)|going to)\s+(?:(?:also|ship a|do another|do a)\s+)?reset\b|\bship a reset by\b|\breset\b.{0,45}\b(?:will (?:land|go live)|lands?|landing|scheduled)\b|\b(?:another (?:one|reset)|it)\b.{0,30}\b(?:tomorrow|lands? by)\b/i.test(text)) {
      const next = sentences[index + 1] ?? ""
      const timing = /^lands?\s+by\b/i.test(next) ? `${text} ${next}` : text
      events.push({ kind: "planned", ...windowFor(timing, post.at) })
    } else if (!/\b(?:not|never|won't|hasn't|haven't|waiting)\b/i.test(text)
      && /\breset\b.{0,35}\b(?:done(?: now)?|completed|propagated|landed|has been reset)\b|\b(?:we|i)(?:'ve| have)\s+reset\b/i.test(text)) {
      events.push({ kind: "complete" })
    }
  }
  return events
}

const normalized = (text) => text.toLowerCase().replace(/^@\w+\s+/, "").replace(/https?:\/\/\S+/g, "").replace(/[\s.!]+$/g, "").trim()

export function forecast(results, now = Date.now()) {
  const posts = new Map()
  for (const source of results) {
    for (const post of source.posts) {
      if (post.at > now + 5 * 60_000 || post.at < now - 4 * day) continue
      const entries = posts.get(post.id) ?? []
      entries.push({ ...post, source })
      posts.set(post.id, entries)
    }
  }
  const events = []
  const conflicts = []
  for (const entries of posts.values()) {
    const canonical = entries.find(({ source }) => source.primary)
    if (!canonical) continue
    const variants = entries.filter((row) => normalized(row.text) !== normalized(canonical.text)
      || (Number.isFinite(row.reportedAt) && Math.abs(row.reportedAt - row.at) > 5 * 60_000))
    if (variants.length) conflicts.push({ at: canonical.at, url: canonical.url, names: [...new Set(variants.map(({ source }) => source.name))] })
    const matching = entries.filter((row) => normalized(row.text) === normalized(canonical.text))
    const families = new Set(matching.map(({ source }) => source.family)).size
    for (const signal of signals(canonical)) {
      events.push({ ...canonical, ...signal, families, names: [...new Set(matching.map(({ source }) => source.name))] })
    }
  }
  events.sort((a, b) => b.at - a.at)
  const planned = events.find((event) => event.kind === "planned" || event.kind === "negative")
  const complete = events.find((event) => event.kind === "complete")
  const hint = events.find((event) => event.kind === "hint" && now < event.end && (!complete || complete.at < event.at))
  const coverage = new Set(results.filter((source) => source.primary && source.posts.some(
    (post) => post.at <= now + 5 * 60_000 && post.at >= now - 2 * day,
  )).map((source) => source.family)).size
  const recentPlan = planned && (!complete || planned.at >= complete.at) && now - planned.end < day
  return {
    event: recentPlan ? planned : hint, complete, coverage, now,
    conflicts: conflicts.sort((a, b) => b.at - a.at).slice(0, 2),
  }
}

const localClock = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
})
const quote = (text) => text.replace(/[\\`]/g, "").slice(0, 230)

function resetStatus(results, { event, complete, coverage, now }) {
  if (event?.kind === "planned") {
    return event.timing === "unknown" || now < event.end ? "Reset announced" : "Reset window passed"
  }
  if (event?.kind === "negative" && now < event.end) return "No reset planned for this period"
  if (event?.kind === "hint") return "Possible reset · No announcement yet"
  if (complete && now - complete.at < day) return "Reset reported"
  if (coverage >= 2) return "No reset announced"
  const feeds = results.filter((source) => source.primary && !source.disabled)
  if (!feeds.length) return "Announcement checks are off"
  if (feeds.every((source) => source.error)) return "Reset trackers unavailable"
  return "Not enough recent data"
}

export function format(results, state) {
  const { event, complete, conflicts } = state
  const lines = [`**${resetStatus(results, state)}**`]
  if (event) {
    lines.push(`[Tibo on X](${event.url}) · ${localClock.format(event.at)} · \`${quote(event.text)}\``)
    if (event.timing === "clock") {
      const prefix = event.clockMode === "by" ? "by " : event.clockMode === "around" ? "around " : ""
      lines.push(`Time: **${prefix}${localClock.format(event.end)}** (local time).`)
    }
    if (event.timing === "day") {
      lines.push(`Window (local time): **${localClock.format(event.start)} – ${localClock.format(event.end)}**. Only the day was specified.`)
    }
    if (event.timing === "unknown") lines.push("**Date unknown · XX:XX**")
    if (event.kind === "planned") lines.push("No confirmation yet.")
    lines.push(`Same post tracked by: ${event.names.join(", ")}.`)
  }
  if (complete) lines.push(`[Latest post reporting a reset](${complete.url}) · ${localClock.format(complete.at)}.`)
  for (const conflict of conflicts) {
    lines.push(`[Post mismatch](${conflict.url}): the text or timestamp differs on ${conflict.names.join(", ")}.`)
  }
  const { estimates, sources } = trackerForecasts(results, state)
  for (const { hours, percent, count } of estimates) {
    const basis = count === 1 ? "1 source" : `average across ${count} sources`
    lines.push(`Next ${hours} hours: **${percent}%** · ${basis}.`)
  }
  lines.push(`Sources: ${sources.map(({ name, url, status }) =>
    `[${name}](${url}) — ${status.toLowerCase()}`,
  ).join("; ")}.`)
  return lines.join("\n\n")
}

function trackerForecasts(results, { event, complete, now }) {
  // A model gets one vote per horizon, even when multiple sites mirror it.
  const votes = { 24: new Map(), 48: new Map() }
  const sources = results.map(({ id, name, url, family, disabled, error, posts, prediction }) => {
    const source = { id, name, url }
    if (disabled || error || !prediction) {
      return { ...source, postCount: posts.length, status: disabled ? "Off" : error ? "Unavailable"
        : posts.length ? `${posts.length} ${posts.length === 1 ? "post" : "posts"}` : "No recent posts" }
    }
    const { updatedAt, stale, expiresAt, promiseID } = prediction
    if (stale || !Number.isFinite(updatedAt) || updatedAt > now + 5 * 60_000 || now - updatedAt > 2 * hour
      || updatedAt < complete?.at || now >= expiresAt) {
      return { ...source, status: "Outdated forecast" }
    }
    if (promiseID && (event?.id !== promiseID || now >= event.end)) {
      return { ...source, status: "No matching announcement" }
    }
    const odds = {}
    const key = family ?? id ?? url
    for (const hours of [24, 48]) {
      const percent = prediction.odds[hours]
      if (!Number.isFinite(percent) || percent < 0 || percent > 100 || votes[hours].has(key)) continue
      votes[hours].set(key, percent)
      odds[hours] = percent
    }
    const status = Object.entries(odds).map(([hours, percent]) => `${hours}h: ${percent}%`).join(" · ")
    return status ? { ...source, status, odds } : { ...source, status: "No forecast" }
  })
  const estimates = [24, 48].flatMap((hours) => {
    const values = [...votes[hours].values()]
    if (!values.length) return []
    const sum = values.reduce((total, value) => total + value, 0)
    return [{ hours, percent: Math.round(sum / values.length), count: values.length }]
  })
  return { estimates, sources }
}

export function desktopSnapshot(results, checkedAt, now = checkedAt) {
  const state = forecast(results, now)
  const { event, complete, conflicts } = state
  const { estimates, sources } = trackerForecasts(results, state)
  const status = checkedAt ? resetStatus(results, state) : "Manual checks only"
  let window = null
  if (event?.kind === "planned" && event.timing === "day") {
    window = { kind: "day", start: event.start, end: event.end, calendarDate: event.calendarDate }
  }
  if (event?.kind === "planned" && event.timing === "clock") {
    window = { kind: "clock", end: event.end, clockMode: event.clockMode }
  }
  return {
    version: 2, checkedAt, status, estimates, conflicts, window, sources,
    announcement: event ? { id: event.id, kind: event.kind, url: event.url, at: event.at, text: quote(event.text) } : null,
    confirmed: complete ? { url: complete.url, at: complete.at } : null,
  }
}
