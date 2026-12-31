const plugin = require("@opencode/plugin");
const ui = require("@opencode/ui");

module.exports = plugin.defineWindow((ctx) => {
	const app = ctx.GetService("App");
	const server = ctx.GetService("Server");
	const dialog = ctx.GetService("Dialog");
	const system = ctx.GetService("System");
	const theme = ctx.GetService("Theme");
	const toast = ctx.GetService("Toast");
	const store = ctx.GetService("Store");
	const preferences = store.Value("codex-reset.settings", {
		zone: "local", notify: true, showPercent: false
	});
	const lastAnnouncement = store.Value("codex-reset.last-announcement", { ready: false, at: 0 });
	const savedForecast = store.Value("codex-reset.last-forecast", null);
	const muted = { size: 13, color: "text-weak" };
	const heading = { size: 14, bold: true, color: "text-base" };
	const cardStyle = { w: "full", pad: 16, gap: 10, radius: 12, fill: "surface-1", border: "border-weak", borderWidth: 1 };
	const stripStyles = {
		"status-info":    { mark: "◷", color: "status-info" },
		"status-success": { mark: "✓", color: "status-success" },
		"status-warning": { mark: "!", color: "status-warning" },
		"status-danger":  { mark: "×", color: "status-danger-strong" },
		"icon-weaker":    { mark: "○", color: "text-weak" },
		forecast:         { mark: "≈", color: "text-interactive" }
	};
	const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
	let snapshot = savedForecast.Get();
	if (snapshot?.version !== 2) snapshot = null;
	let error = false;
	let streamDeadline = Date.now() + 30_000;
	let pendingMinutes = null;
	let intervalDeadline = 0;
	let tab = "overview";
	let postsExpanded = false;

	function localDate(at) {
		const utc = preferences.Get().zone === "utc";
		return new Date(at + (utc ? 0 : system.UtcOffset(at) * 1000));
	}

	function time(at, showZone = true) {
		const local = localDate(at);
		const clock = local.toISOString().slice(11, 16);
		const suffix = showZone && preferences.Get().zone === "utc" ? " UTC" : "";
		return `${local.getUTCDate()} ${months[local.getUTCMonth()]} ${clock}${suffix}`;
	}

	function zoneLabel(window) {
		if (preferences.Get().zone === "utc") return "UTC";
		const offset = (at) => {
			const minutes = Math.round(system.UtcOffset(at) / 60);
			const hours = String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0");
			const remainder = String(Math.abs(minutes) % 60).padStart(2, "0");
			return `UTC${minutes < 0 ? "-" : "+"}${hours}:${remainder}`;
		};
		const end = offset(window?.end ?? (snapshot.checkedAt || Date.now()));
		const start = window?.kind === "day" ? offset(window.start) : end;
		return `Local time · ${start === end ? end : `${start} → ${end}`}`;
	}

	function windowText(window, showZone = true) {
		if (window?.kind === "day") return `${time(window.start, false)} – ${time(window.end, showZone)}`;
		if (window?.kind !== "clock") return "Date unknown · XX:XX";
		const prefix = window.clockMode === "by" ? "By " : window.clockMode === "around" ? "Around " : "";
		return `${prefix}${time(window.end, showZone)}`;
	}

	function statusText(data) {
		if (error) return data?.checkedAt ? `Updates paused · Last checked ${time(data.checkedAt)}` : "Waiting for OpenCode";
		if (!data) return "Checking for resets…";
		if (data.status === "Reset announced") return `${data.status} · ${windowText(data.window)}`;
		if (data.status === "Reset window passed") return "Reset window passed · No confirmation yet";
		return data.status;
	}

	function compactStatus(estimate) {
		if (error) return ["Codex", "Updates paused"];
		if (!snapshot) return ["Codex", "Checking…"];
		if (snapshot.status === "Reset announced") {
			return ["Codex reset", windowText(snapshot.window)];
		}
		if (estimate) return ["Codex reset", `${estimate.percent}% within ${estimate.hours}h`];
		const short = {
			"Possible reset · No announcement yet": "Possible reset",
			"No reset planned for this period": "Reset ruled out",
			"Not enough recent data": "Limited data",
			"Reset trackers unavailable": "Trackers unavailable",
			"Announcement checks are off": "Checks off",
			"Manual checks only": "Manual mode"
		};
		return ["Codex", short[snapshot.status] ?? snapshot.status];
	}

	function repaint() {
		bottom.Refresh();
		if (dialog.IsOpen("codex-reset")) modal.Refresh();
	}

	function receive({ data }) {
		if (data?.version !== 2 || !Number.isFinite(data.checkedAt) || !Array.isArray(data.sources) || !Array.isArray(data.estimates)) return;
		streamDeadline = Date.now() + 30_000;
		const wasOffline = error;
		error = false;
		if (data.checkedAt && snapshot?.checkedAt > data.checkedAt) return;
		const applied = pendingMinutes === data.intervalMinutes;
		if (applied) pendingMinutes = null;
		if (!applied && snapshot?.checkedAt === data.checkedAt && JSON.stringify(snapshot) === JSON.stringify(data)) {
			if (wasOffline) repaint();
			return;
		}
		snapshot = data;
		savedForecast.Set(data);
		const previous = lastAnnouncement.Get();
		const next = snapshot.announcement;
		if (next?.kind === "planned" && snapshot.status === "Reset announced" && next.at > previous.at) {
			lastAnnouncement.Set({ ready: true, at: next.at });
			if (preferences.Get().notify && previous.ready) {
				toast.Show({
					title: "Codex reset announced",
					description: windowText(snapshot.window),
					persistent: true
				});
			}
		} else if (!previous.ready && snapshot.sources.some(({ postCount }) => postCount > 0)) {
			lastAnnouncement.Set({ ready: true, at: 0 });
		}
		repaint();
	}

	function set(patch) {
		preferences.Set({ ...preferences.Get(), ...patch });
	}

	async function changeInterval({ value }) {
		const minutes = Number(value);
		if (!snapshot?.intervals?.includes(minutes)) return;
		pendingMinutes = minutes;
		intervalDeadline = Date.now() + 35_000;
		modal.Refresh();
		try {
			const result = await app.WriteDataFileAsync("interval.txt", String(minutes));
			if (!result.ok) throw Error("Write failed");
		} catch {
			pendingMinutes = null;
			toast.Error("Couldn’t save the check interval", "Your previous schedule is still active.");
			repaint();
		}
	}

	function intervalLabel(minutes) {
		if (!minutes) return "Manual only";
		if (minutes < 60) return `${minutes} minutes`;
		return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
	}

	const button = (view, text, run, options = {}) => ui.button({
		text, size: "small", onPress: view.Handler(run), ...options
	});
	const link = (view, label, url) => button(view, label, () => {
		if (typeof url === "string" && /^https:\/\/(?:x\.com\/thsottiaux(?:\/status\/\d+)?|tiboreset\.com\/forecast|codex-reset\.com|codex-resets\.site|codex\.gussuriworks\.com\/en)\/?$/i.test(url)) {
			system.OpenExternal(url);
		}
	}, { variant: "ghost" });
	const card = (children, style = {}) => ui.frame({ ...cardStyle, ...style }, children);
	const dot = (fill) => ui.frame({ w: 8, h: 8, radius: 4, fill }, []);
	const profile = (view) => ui.row({}, [
		link(view, "Tibo on X ↗", "https://x.com/thsottiaux")
	]);

	function publications(view) {
		if (!snapshot?.announcement && !snapshot?.confirmed) return null;
		return ui.collapsible({
			key: "posts", title: "Reset posts", open: postsExpanded, ghost: true,
			onToggle: view.Handler(({ open }) => {
				postsExpanded = open;
				modal.Refresh();
			})
		}, postsExpanded ? [ui.col({ w: "full", gap: 8, pt: 8 }, [
			...(snapshot.announcement ? [
				ui.text("Tibo Sottiaux · OpenAI", heading),
				ui.text(snapshot.announcement.text, { ...muted, wrap: true, selectable: true }),
				ui.row({}, [link(view, `Original post · ${time(snapshot.announcement.at)} ↗`, snapshot.announcement.url)])
			] : []),
			...(snapshot.confirmed ? [
				ui.row({}, [link(view, `Reset reported · ${time(snapshot.confirmed.at)} ↗`, snapshot.confirmed.url)])
			] : [])
		])] : []);
	}

	function indicator(status) {
		if (status === "Reset announced") return "status-info";
		if (status === "Reset reported") return "status-success";
		if (status === "Reset trackers unavailable") return "status-danger";
		if (["Possible reset · No announcement yet", "Reset window passed", "Not enough recent data"].includes(status)) return "status-warning";
		return "icon-weaker";
	}

	function overview(view) {
		if (!snapshot) return [card([
			ui.text(statusText(snapshot), heading),
			ui.text(error ? "No updates from OpenCode yet. Run /codex-reset to check now."
				: "The forecast will appear after the first check.", muted)
		]), profile(view)];
		const window = snapshot.window;
		const summary = [
			ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
				dot(indicator(snapshot.status)),
				ui.text(snapshot.status, { size: 21, bold: true, wrap: true, minW: 0, shrink: true, grow: 1 }),
				ui.badge({ text: zoneLabel(window), variant: "subtle" })
			])
		];
		if (window || snapshot.status === "Reset announced") {
			summary.push(ui.text(windowText(window, false), { size: 17, bold: true, wrap: true }));
		}
		if (window?.tracker) {
			summary.push(ui.text(`Estimated by ${window.tracker}.`, { ...muted, wrap: true }));
		} else if (window?.kind === "day") {
			summary.push(ui.text("Only the day was announced. The exact time is unknown.", { ...muted, wrap: true }));
		}
		if (snapshot.status === "Reset announced" || snapshot.status === "Reset window passed") {
			summary.push(ui.text("No confirmation yet.", muted));
		} else if (snapshot.status === "Not enough recent data") {
			summary.push(ui.text("We need recent posts from at least two sources to rule out a missed announcement.", { ...muted, wrap: true }));
		} else if (snapshot.status === "Reset trackers unavailable") {
			summary.push(ui.text("None of the announcement feeds responded. Check the source list in Settings.", { ...muted, wrap: true }));
		}
		const nodes = [];
		if (!snapshot.checkedAt) summary.push(ui.text("Run /codex-reset to check now.", muted));
		if (error) nodes.push(ui.text("Updates paused. Showing the last result from OpenCode.", {
			color: "status-danger-strong", wrap: true
		}));
		const statusColor = indicator(snapshot.status);
		nodes.push(card(summary, { fill: statusColor.startsWith("status-") ? `${statusColor}-bg` : "surface-1" }));
		if (snapshot.estimates.length) {
			const forecasts = snapshot.sources.filter(({ odds }) => odds);
			nodes.push(card([
				ui.text("Reset forecast", heading),
				ui.row({ w: "full", gap: 10, cols: Math.min(2, snapshot.estimates.length) },
					snapshot.estimates.map(({ hours, percent, count }) => ui.col({
						gap: 3, pad: 12, radius: 8, fill: "surface-2", minW: 0
					}, [
						ui.text(`Next ${hours} hours`, muted),
						ui.text(`${percent}%`, { size: 26, bold: true, tabular: true, color: "text-strong" }),
						ui.text(count === 1 ? "1 source" : `Average across ${count} sources`, muted)
					]))),
				...forecasts.map(({ id, name, url, status }) => ui.row({
					key: id, w: "full", align: "center", justify: "between", wrap: true, gap: 4
				}, [
					link(view, `${name} ↗`, url),
					ui.text(status, { ...muted, tabular: true })
				])),
				...(forecasts.some(({ id }) => id === "tibo-forecast") ? [
					ui.row({}, [link(view, "Tibo Reset data: codex-reset.com ↗", "https://codex-reset.com/")])
				] : []),
				...(forecasts.length > 1 && snapshot.announcement?.kind === "planned" ? [
					ui.text("Several forecasts may use the same announcement.", muted)
				] : [])
			]));
		}
		nodes.push(profile(view));
		const posts = publications(view);
		if (posts) nodes.push(posts);
		nodes.push(ui.text("This plugin tracks global resets. It doesn’t check your account limits.", { ...muted, wrap: true }));
		return nodes;
	}

	function settings(view) {
		const prefs = preferences.Get();
		const minutes = pendingMinutes ?? snapshot?.intervalMinutes;
		const intervals = snapshot?.intervals ?? [];
		const nextCheck = minutes && snapshot?.checkedAt ? snapshot.checkedAt + minutes * 60_000 : null;
		const toggle = (label, description, checked, onChange) => ui.row({
			w: "full", gap: 12, justify: "between", align: "center"
		}, [
			ui.col({ minW: 0, shrink: true, grow: 1, gap: 3 }, [
				ui.text(label, heading), ui.text(description, muted)
			]),
			ui.switch({ label, checked, onChange: view.Handler(({ checked }) => onChange(checked)) })
		]);
		const choice = (label, items, value, onChange) => ui.row({
			w: "full", gap: 6, wrap: true, justify: "between", align: "center"
		}, [
			ui.text(label),
			ui.segmented({
				label, items, value, showLabels: true,
				onChange: view.Handler(({ value }) => onChange(value))
			})
		]);
		const sourceRows = snapshot ? snapshot.sources.map(({ id, name, status }) =>
			ui.row({ key: id, w: "full", gap: 10, align: "center" }, [
				ui.text(name, { grow: 1, shrink: true, minW: 0 }),
				ui.badge({
					text: status,
					variant: status === "Off" ? "subtle" : status === "Unavailable" ? "warning" : "neutral"
				})
			])) : [ui.text("Source status will appear after the first check.", muted)];
		return [
			card([
				ui.text("Notifications and display", { size: 16, bold: true }),
				toggle("Reset notifications", "Keep new reset announcements on screen until dismissed.", prefs.notify, (notify) => set({ notify })),
				ui.divider({}),
				toggle("Show forecast in the status bar", "Show the forecast when there’s no reset announcement.", prefs.showPercent,
					(showPercent) => set({ showPercent }))
			]),
			card([
				ui.text("Updates and time", { size: 16, bold: true }),
				ui.row({ w: "full", gap: 8, align: "center", justify: "between", wrap: true }, [
					ui.text("Check interval"),
					ui.select({
						label: "Check interval", w: 160, value: String(minutes), placeholder: "Waiting for server",
						options: intervals.map((n) => ({ value: String(n), label: intervalLabel(n) })),
						disabled: !intervals.length || error,
						onChange: view.Handler(changeInterval)
					})
				]),
				ui.text(error || !intervals.length ? "Waiting for OpenCode" : pendingMinutes !== null ? "Applying schedule…"
					: !minutes ? "Run /codex-reset to check manually."
						: nextCheck > Date.now() ? `Next check: ${time(nextCheck)}` : "Checking…", muted),
				ui.divider({}),
				choice("Time zone", [{ id: "local", label: "Local time" }, { id: "utc", label: "UTC" }],
					prefs.zone, (zone) => set({ zone }))
			]),
			card([
				ui.text("Sources", { size: 16, bold: true }),
				ui.text("Choose which sources to use in your OpenCode config.", muted),
				...sourceRows,
				...(snapshot?.conflicts ?? []).map((conflict) =>
					ui.row({}, [link(view, `Post mismatch: ${conflict.names.join(", ")} ↗`, conflict.url)]))
			]),
			ui.text("Changes are saved automatically.", muted)
		];
	}

	const modal = ctx.AddDialog({
		id: "codex-reset",
		title: "Codex limit resets",
		size: "large",
		render(view) {
			return ui.frame({ w: "full", h: "full", focusReturn: "codex-reset-bottom" }, [
				ui.col({ w: "full", h: "full", gap: 12, pad: 20, shrink: true, minH: 0 }, [
					ui.row({ w: "full", align: "center", justify: "between" }, [
						ui.text("Codex limit resets", { size: 20, bold: true, color: "text-strong" }),
						button(view, "×", () => dialog.Close(), { label: "Close", variant: "ghost" })
					]),
					ui.tabs({
						items: [{ id: "overview", label: "Overview" }, { id: "settings", label: "Settings" }],
						value: tab, variant: "underline",
						onChange: view.Handler(({ value }) => { tab = value; modal.Refresh(); })
					}),
					ui.col({ key: `body-${tab}`, w: "full", gap: 12, scrollY: true, grow: 1, shrink: true, minH: 0 },
						tab === "overview" ? overview(view) : settings(view)),
					...(tab === "overview" ? [
						ui.divider({}),
						ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
							ui.text(snapshot?.checkedAt ? `Last checked: ${time(snapshot.checkedAt)}` : "", muted),
							ui.text("Check now: /codex-reset", muted)
						])
					] : [])
				])
			]);
		}
	});
	function open() {
		tab = "overview";
		postsExpanded = false;
		dialog.Open("codex-reset");
	}

	const bottom = ctx.AddSlot({
		id: "status",
		at: "window.bottom",
		render(view, { width }) {
			const available = width ?? 800;
			const forecastOnly = snapshot?.status === "No reset announced" || snapshot?.announcement?.kind === "hint";
			const estimate = forecastOnly && preferences.Get().showPercent && !error ? snapshot.estimates[0] : null;
			const [title, label] = compactStatus(estimate);
			const tone = stripStyles[error ? "status-warning" : estimate ? "forecast" : indicator(snapshot?.status)];
			const mark = !error && !estimate && snapshot?.announcement?.kind === "hint" ? "?" : tone.mark;
			let details = statusText(snapshot);
			if (estimate) {
				details += `\n${estimate.percent}% within ${estimate.hours}h · ${estimate.count} ${estimate.count === 1 ? "source" : "sources"}`;
			}
			return ui.row({ w: "full", h: 26, px: 12, justify: "end", align: "center" }, [
				ui.row({
					key: "codex-reset-bottom", label: `Codex: ${details}. Open details`, help: details, helpSide: "top",
					maxW: Math.max(1, available - 24), h: 26, px: 2, gap: 5,
					align: "center", cursor: "pointer", onPress: view.Handler(open)
				}, [
					ui.text(mark, { size: 14, color: tone.color }),
					ui.text(title, { size: 12, color: "text-weak", noWrap: true }),
					ui.text("·", { size: 12, color: "text-weak" }),
					ui.text(label, { size: 12, tabular: true, color: tone.color, noWrap: true, truncate: true, minW: 0, shrink: true })
				])
			]);
		}
	});
	const command = ctx.AddCommand({ id: "open", title: "Codex Reset", run: open });
	const change = preferences.Changed.Connect(repaint);
	const themeChange = theme.Changed.Connect(repaint);
	const events = server.OnEvent("rpc.opencode-codex-reset.snapshot", { server: "local" }).Connect(receive);
	const timer = setInterval(() => {
		if (pendingMinutes !== null && Date.now() > intervalDeadline) {
			pendingMinutes = null;
			toast.Error("Schedule not confirmed", "OpenCode hasn’t confirmed the new check interval.");
			repaint();
		}
		if (!error && Date.now() > streamDeadline) {
			error = true;
			repaint();
		}
	}, 5_000);
	ctx.Disposing.Connect(() => {
		clearInterval(timer);
		change.Disconnect();
		themeChange.Disconnect();
		events.Disconnect();
		command.Withdraw();
		bottom.Withdraw();
		modal.Withdraw();
	});
});
