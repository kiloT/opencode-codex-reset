import { Plugin } from "@opencode/plugin"
import pkg from "./package.json" with { type: "json" }
import { Rpc } from "@opencode/plugin/rpc"
import { readFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { desktopSnapshot, forecast, format, readSources } from "./forecast.mjs"

const intervals = [2, 5, 10, 15, 30, 60, 120, 360, 720, 1440, 0]
// Desktop writes this one preference inside its own App.PluginDataDir().
const desktopData = process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
  : process.platform === "win32" ? process.env.APPDATA ?? join(homedir(), "AppData", "Roaming")
    : process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share")
const intervalFile = join(desktopData, "rune-opencode.stable", "plugin-data", "opencode-codex-reset", "interval.txt")

async function checkInterval(fallback) {
  const value = await readFile(intervalFile, "utf8").catch(() => "")
  return intervals.find((minutes) => String(minutes) === value.trim()) ?? fallback
}

const marker = "**Codex reset update**"
const isReport = (text) => text.startsWith(marker) || text.startsWith("**Codex: внеплановый сброс**")
const reset = Rpc.define({
  id: "opencode-codex-reset",
  methods: {},
  events: {
    snapshot: { schema: { type: "object" } },
  },
})

function createFeed(defaultMinutes, disabled) {
  const subscribers = new Set()
  let last
  let pending
  let timer
  let publishing = false

  async function load(intervalMinutes) {
    if (pending) return pending
    if (intervalMinutes === 0) return last ?? { sources: [], checkedAt: 0 }
    if (last && intervalMinutes && Date.now() - last.checkedAt < intervalMinutes * 60_000) return last
    pending = readSources(fetch, disabled, last?.sources).then((sources) => last = { sources, checkedAt: Date.now() })
    try {
      return await pending
    } finally {
      pending = undefined
    }
  }

  async function publish() {
    if (publishing || subscribers.size === 0) return
    publishing = true
    try {
      const intervalMinutes = await checkInterval(defaultMinutes)
      const { sources, checkedAt } = await load(intervalMinutes)
      const emit = subscribers.values().next().value
      if (emit) await emit({ ...desktopSnapshot(sources, checkedAt, Date.now()), intervalMinutes, intervals })
    } finally {
      publishing = false
    }
  }

  return {
    load,
    publish,
    subscribe(emit, onEmpty) {
      subscribers.add(emit)
      // Replay the last reading for newly opened windows without repeating the web requests.
      if (!timer) {
        timer = setInterval(() => void publish().catch(console.error), 12_000)
        void publish().catch(console.error)
      }
      return () => {
        subscribers.delete(emit)
        if (subscribers.size !== 0) return
        clearInterval(timer)
        timer = undefined
        onEmpty()
      }
    },
  }
}

// Local plugins are imported separately for each project in the same server.
// An older feed retains its own parser and timer across a live plugin update.
const sharedFeeds = Symbol.for(`opencode-codex-reset.feeds.${pkg.version}`)
const feeds = globalThis[sharedFeeds] ??= new Map()

export default Plugin.define({
  id: "opencode-codex-reset",
  async setup(ctx) {
    const options = ctx.options ?? {}
    const intervalMinutes = intervals.find((minutes) => String(minutes) === String(options.intervalMinutes)) ?? 30
    const disabled = Array.isArray(options.disabledSources)
      ? [...new Set(options.disabledSources.filter((value) => typeof value === "string"))].sort()
      : []
    const key = JSON.stringify([intervalMinutes, disabled])
    const registration = await ctx.rpc.register(reset, {})
    const feed = feeds.get(key) ?? createFeed(intervalMinutes, disabled)
    feeds.set(key, feed)

    await ctx.command.transform((editor) => {
      editor.add({
        name: "codex-reset",
        description: "Check for Codex reset announcements and forecasts",
        async execute({ sessionID }) {
          const { sources, checkedAt } = await feed.load()
          void feed.publish().catch(console.error)
          const report = format(sources, forecast(sources, checkedAt))
          await ctx.session.wait({ sessionID })
          await ctx.session.prompt({
            sessionID,
            text: `${marker}\n\n${report}`,
            delivery: "steer",
            resume: false,
          })
        },
      })
    })
    for (const hook of ["context", "compaction", "generate"]) {
      await ctx.session.hook(hook, (event) => {
        event.messages = event.messages.filter((message) =>
          !message.content.some((part) => part.type === "text" && isReport(part.text)),
        )
      })
    }
    await ctx.session.hook("title", (event) => {
      const messages = event.messages.filter((message) =>
        !message.content.some((part) => part.type === "text" && isReport(part.text)),
      )
      if (messages.length === 0 && event.messages.length > 0) event.result = ""
      event.messages = messages
    })
    return feed.subscribe(
      (snapshot) => registration.events.emit("snapshot", snapshot),
      () => feeds.delete(key),
    )
  },
})
