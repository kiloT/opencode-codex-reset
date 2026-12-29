import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { runInNewContext } from "node:vm"

function desktop(notify = true) {
  let receive, slot, dialog, changeTheme, refreshes = 0
  const notifications = []
  const signal = { Connect() {} }
  const services = {
    Toast: { Show(spec) { notifications.push({ ...spec }) } },
    Theme: { Changed: { Connect(fn) { changeTheme = fn } } },
    Dialog: { IsOpen: () => false },
    System: { UtcOffset: () => 10800 },
    Server: { OnEvent: () => ({ Connect(fn) { receive = fn } }) },
    Store: { Value(key, value) {
      if (key === "codex-reset.settings") value = { ...value, showPercent: true, notify }
      return { Get: () => value, Set(next) { value = next }, Changed: signal }
    } },
  }
  const module = {}
  const ui = new Proxy({ text: (text, props) => ({ text, props }) }, {
    get: (target, key) => target[key] ?? ((props, children) => ({ props, children })),
  })
  runInNewContext(readFileSync(new URL("../gui/init.js", import.meta.url), "utf8"), {
    module, require: (id) => id === "@opencode/plugin" ? { defineWindow: (fn) => fn } : ui, setInterval() {},
  })
  module.exports({
    GetService: (id) => services[id], Disposing: signal, AddCommand() {}, AddDialog(spec) { dialog = spec },
    AddSlot(spec) { slot = spec; return { Refresh() { refreshes++ } } },
  })
  return { receive, slot, dialog, changeTheme, services, notifications, refreshes: () => refreshes }
}

test("new reset announcements stay until dismissed and never repeat on refresh", () => {
  const start = Date.parse("2026-12-29T08:00Z")
  for (const notify of [true, false]) {
    const { receive, notifications } = desktop(notify)
    function announce(at, checkedAt) {
      receive({ data: {
        version: 2, sources: [], estimates: [], checkedAt, status: "Reset announced",
        announcement: { kind: "planned", at },
        window: { kind: "day", start, end: start + 86400000 },
      } })
    }
    announce(start - 1, start)
    assert.equal(notifications.length, 0)
    announce(start, start + 1)
    announce(start, start + 2)
    assert.deepEqual(notifications, notify ? [{
      title: "Codex reset announced",
      description: "29 Dec 11:00 – 30 Dec 11:00",
      persistent: true,
    }] : [])
  }
})

test("the status bar uses OpenCode theme colors and keeps announced dates separate from odds", () => {
  const { receive, slot, dialog, changeTheme, services, refreshes } = desktop()
  function label() {
    const row = slot.render({ Handler: (fn) => fn }, { width: 600 }).children[0]
    assert.equal(row.props.fill, undefined)
    assert.equal(row.props.border, undefined)
    const [mark, title, separator, text] = row.children
    assert.equal(title.props.color, "text-weak")
    assert.equal(separator.props.color, "text-weak")
    assert.equal(mark.props.color, text.props.color)
    assert.ok(row.children.every((item) => !item.props.bold))
    return { text: `${title.text} ${separator.text} ${text.text}`, color: text.props.color }
  }
  const data = { version: 2, sources: [], estimates: [{ hours: 24, percent: 90, count: 3 }] }
  const start = Date.parse("2026-12-29T08:00Z")
  receive({ data: { ...data, checkedAt: start, status: "Reset announced", window: { kind: "day", start, end: start + 86400000 } } })
  assert.equal(label().text, "Codex reset · 29 Dec 11:00 – 30 Dec 11:00")
  assert.equal(label().color, "status-info")
  const overview = () => JSON.stringify(dialog.render({ Handler: (fn) => fn }))
  assert.match(overview(), /Local time · UTC\+03:00/)
  services.System.UtcOffset = (at) => at === start ? -12600 : -9000
  assert.match(overview(), /UTC-03:30 → UTC-02:30/)
  services.System.UtcOffset = () => 10800
  receive({ data: { ...data, checkedAt: start, status: "Reset announced", window: { kind: "clock", end: start, clockMode: "by" } } })
  assert.equal(label().text, "Codex reset · By 29 Dec 11:00")
  receive({ data: { ...data, checkedAt: start, status: "Reset announced", window: null } })
  assert.equal(label().text, "Codex reset · Date unknown · XX:XX")
  receive({ data: { ...data, checkedAt: start + 1, status: "No reset announced" } })
  assert.equal(label().text, "Codex reset · 90% within 24h")
  assert.equal(label().color, "text-interactive")
  const before = refreshes()
  changeTheme()
  assert.equal(refreshes(), before + 1)
  for (const [status, color] of [
    ["Reset reported", "status-success"],
    ["Reset window passed", "status-warning"],
    ["Reset trackers unavailable", "status-danger-strong"],
    ["No reset planned for this period", "text-weak"],
  ]) {
    receive({ data: { ...data, checkedAt: start + 2, status } })
    assert.equal(label().color, color)
  }
})
