/* global Zotero, Services, window, document, IOUtils, setTimeout, clearTimeout */
// The report-and-fill window. All work is done by Zotero.FillMissingMetadata (../zotero.js).
var api, report, results, shownScope, listed, scans = 0, busy = false;
const SHOWN = 400; // rows drawn in the list; all rows are written and saved

const $ = id => document.getElementById(id);
const el = (tag, text, parent) => {
	const e = document.createElementNS("http://www.w3.org/1999/xhtml", tag);
	if (text !== undefined) e.textContent = text;
	if (parent) parent.append(e);
	return e;
};
const say = (text, part) => {
	$("status").textContent = text;
	if (part !== undefined) $("bar").value = part;
};

function setBusy(on) {
	busy = on;
	api.hold(on);
	for (const id of ["find", "fulltext", "scope", "all-rows", "tag-suspects", "nopdf", "undo", "report-csv"]) $(id).disabled = on;
	if (!on) $("fulltext").disabled = !report || !api.withoutFile(report).length;
	$("stop").disabled = !on;
	$("write").disabled = $("preview-csv").disabled = on || !results?.rows.length;
}

// every button goes through this, so a failure is shown instead of leaving the window stuck
function on(id, event, action) {
	$(id).addEventListener(event, async happened => {
		try { await action(happened); }
		catch (e) {
			Zotero.logError(e);
			setBusy(false);
			say("Stopped with an error: " + (e.message || e));
		}
	});
}

const chosenScope = () => document.querySelector("input[name=scope]:checked").value;

async function refresh() {
	results = null;
	$("rows").textContent = $("notes").textContent = "";
	say("Counting…", 0);
	const mine = ++scans;
	shownScope = chosenScope();
	const counted = await api.scan(shownScope);
	if (mine !== scans) return; // another choice was made meanwhile; a slow count must not overwrite it
	report = counted;
	const body = $("counts");
	const ticked = new Set([...body.querySelectorAll("input:checked")].map(i => i.value));
	const first = !body.children.length;
	body.textContent = "";
	for (const field of api.FIELDS) {
		const tr = el("tr", undefined, body), label = el("label", undefined, el("td", undefined, tr));
		const box = el("input", undefined, label);
		box.type = "checkbox";
		box.value = field;
		box.checked = first ? report.counts[field] > 0 : ticked.has(field);
		label.append(" " + api.LABELS[field]);
		el("td", report.counts[field].toLocaleString(), tr).className = "n";
		el("td", report.reachable[field].toLocaleString(), tr).className = "n";
	}
	$("summary").textContent = `${report.total.toLocaleString()} items, ${report.incomplete.toLocaleString()} with something missing`
		+ (report.neither ? `, ${report.neither} with no title and no DOI` : "");
	const suspects = [...report.suspects.values()].flat().length;
	$("suspect-row").hidden = !suspects;
	$("suspect-text").textContent = `Warning: ${suspects} items share an abstract with other, different titles, so it is probably wrong.`;
	$("nopdf-row").hidden = !report.noPDF.length;
	$("nopdf-text").textContent = `${report.noPDF.length.toLocaleString()} items with no abstract have no PDF. After Find full text, search here again to read abstracts from the new PDFs.`;
	setBusy(false);
	say(report.total ? "Tick the fields you want, then find." : "No items here.", 0);
}

function draw(rows, running) {
	const body = $("rows");
	body.textContent = "";
	for (const row of rows.slice(0, SHOWN)) {
		const tr = el("tr", undefined, body);
		const first = el("td", undefined, tr);
		if (row.done) first.textContent = "✓"; // added in the background: nothing left to tick
		else {
			const box = el("input", undefined, first);
			box.type = "checkbox";
			box.checked = !row.skip;
			box.disabled = !!running; // ticking starts when the search ends
			box.addEventListener("change", () => { row.skip = !box.checked; });
		}
		el("td", row.item.slice(0, 90), tr);
		el("td", api.LABELS[row.field] || row.field, tr);
		el("td", row.text.slice(0, 160) + (row.text.length > 160 ? "…" : ""), tr).title = row.text;
		el("td", row.source, tr);
	}
}

async function find() {
	const fields = [...$("counts").querySelectorAll("input:checked")].map(i => i.value);
	if (!fields.length) return say("Tick at least one field first.");
	results = null;
	$("rows").textContent = $("notes").textContent = "";
	setBusy(true);
	const started = Date.now();
	// values appear while the search runs, newest first, redrawn at most twice a second
	const live = new Map();
	let waiting = null;
	const showLive = () => {
		waiting = null;
		const rows = [...live.values()].reverse(), where = {};
		for (const r of rows) where[r.source] = (where[r.source] || 0) + 1;
		draw(rows, true);
		$("notes").textContent = `Found so far: ${rows.length}  (` + Object.entries(where).map(([s, n]) => `${s} ${n}`).join("  ·  ") + ")";
	};
	const onFound = row => {
		const id = `${row.libraryID}/${row.key}|${row.field}`;
		live.delete(id); // a better source's value moves back to the top
		live.set(id, row);
		if (!waiting) waiting = setTimeout(showLive, 500);
	};
	try {
		results = await api.find(report, fields, { say, onFound, again: $("again").checked, web: $("web").checked });
	}
	finally {
		clearTimeout(waiting);
	}
	draw(results.rows);
	setBusy(false);
	const items = new Set(results.rows.map(r => r.key)).size;
	say(`${results.stopped ? "Stopped. " : ""}Found ${results.rows.length} values for ${items} items in ${Math.round((Date.now() - started) / 1000)} s.`, 1);
	const notes = Object.entries(results.status).map(([name, s]) => `${name}: found ${s.found} (requests: ${s.requests})`
		+ (s.problem ? ` - ${s.problem}` : s.lastError ? ` - some requests failed (${s.lastError})` : ""));
	const pages = results.status["Web page"];
	if (pages?.refused) notes.push(`${pages.refused} web pages stopped at a bot check${pages.skippedPages ? `, so ${pages.skippedPages} more from those sites were not opened` : ""}. Open them in your own browser if you need them.`);
	if (results.fromPDF) notes.push(`Your PDFs: ${results.fromPDF} abstracts`);
	if (results.blocked) notes.push(`${results.blocked} abstracts were rejected: the same text turned up for different papers.`);
	if (results.unreadable) notes.push(`${results.unreadable} PDFs could not be read.`);
	if (results.skipped) notes.push(`${results.skipped.toLocaleString()} values were looked for in the last 30 days and not found, so they were not asked again.`);
	if (!results.rows.length && !results.stopped) notes.push("Nothing new: the sources asked do not have what is still missing.");
	if (results.rows.length > SHOWN) notes.push(`The list shows the first ${SHOWN}; "Save list" has all of them.`);
	const cfg = api.config();
	if (!cfg.s2key || !cfg.springerKey) notes.push("More abstracts may be available with free Semantic Scholar and Springer Nature keys (Settings).");
	$("notes").textContent = notes.join("\n");
}

async function save(name, rows) {
	const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs");
	const picker = new FilePicker();
	picker.init(window, "Save as CSV", picker.modeSave);
	picker.appendFilter("CSV", "*.csv");
	picker.defaultString = name;
	const answer = await picker.show();
	if (answer === picker.returnOK || answer === picker.returnReplace) {
		await IOUtils.writeUTF8(picker.file, "﻿" + api.csv(rows));
		say("Saved.");
	}
}

window.addEventListener("load", () => {
	api = Zotero.FillMissingMetadata;
	document.querySelector(`input[name=scope][value="${window.arguments?.[0] || "library"}"]`).checked = true;
	// clicking the chosen one again recounts (after selecting something else in Zotero), unless values are waiting
	on("scope", "click", async ({ target }) => {
		if (target.name !== "scope") return; // a click on the words is followed by one on the button itself
		if (!busy && (chosenScope() !== shownScope || !results?.rows.length)) await refresh();
	});
	on("find", "click", find);
	on("stop", "click", () => { api.stop(); say("Stopping…"); });
	on("fulltext", "click", async () => {
		const items = api.withoutFile(report);
		if (!Services.prompt.confirm(window, "Find full text", `Look for the full text of ${items.length.toLocaleString()} items that have no file?\n\n`
			+ "Zotero looks for open-access copies and opens each item's DOI or web page, pausing between requests to the same site, and attaches the PDFs it can get.\n\n"
			+ "Publishers may block a library that downloads very many at once. For a large number, select a few hundred items first.")) return;
		setBusy(true);
		$("stop").disabled = true; // Zotero's own progress window has the Cancel button
		say(`Zotero is looking for ${items.length} files. Its progress window has the Cancel button.`, 0);
		const got = await api.fullText(items);
		await refresh();
		say(`Full text added to ${got} of ${items.length} items.`, 1);
	});
	on("settings", "click", () => Zotero.Utilities.Internal.openPreferences("fill-missing-metadata-prefs"));
	on("all-fields", "change", () => {
		for (const box of $("counts").querySelectorAll("input")) box.checked = $("all-fields").checked;
	});
	on("all-rows", "change", () => {
		if (!results) return;
		for (const row of results.rows) row.skip = !$("all-rows").checked;
		draw(results.rows);
	});
	on("write", "click", async () => {
		const rows = results.rows.filter(r => !r.skip);
		if (!rows.length) return say("Nothing is ticked.");
		if (!Services.prompt.confirm(window, "Fill Missing Metadata", `Write ${rows.length} values into empty fields? You can undo this.`)) return;
		setBusy(true);
		const written = await api.write(rows, say);
		await refresh();
		say(`Filled fields on ${written} items.`, 1);
	});
	const showBackground = () => {
		const running = api.backgroundOn();
		$("background").checked = running;
		$("background-pause").disabled = $("background-stop").disabled = !running;
		$("background-pause").textContent = running && api.backgroundPaused() ? "Resume" : "Pause";
		$("background-again").disabled = running; // it is used at the start
		$("background-status").textContent = api.backgroundStatus();
		// the list below belongs to your own search while that has values; otherwise it shows what the background added
		const added = api.backgroundAdded();
		if (added.length && !busy && !results?.rows.length && (added[0] !== listed || !$("rows").children.length)) {
			listed = added[0];
			draw(added);
		}
	};
	showBackground();
	const timer = window.setInterval(showBackground, 2000);
	const stopBackground = async () => {
		await api.setBackground(false);
		say("Background filling stopped. What it found goes into your library; PDFs already searched will not be searched again.", 0);
		showBackground();
	};
	on("background-stop", "click", stopBackground);
	on("background-pause", "click", () => {
		api.pauseBackground(!api.backgroundPaused());
		showBackground();
	});
	on("background", "change", async () => {
		if (!$("background").checked) return stopBackground();
		if (!Services.prompt.confirm(window, "Fill in the background", "While Zotero is open, keep working through My Library:\n\n"
			+ "• fill empty fields without showing them first (items are tagged filled-in-background)\n"
			+ "• download free, open-access PDFs and attach them\n\n"
			+ "Untick to stop. \"Undo last run\" takes back the values of the latest round; downloaded files stay.")) $("background").checked = false;
		else {
			await api.setBackground(true, $("background-again").checked);
			$("background-again").checked = false;
		}
		showBackground();
	});
	on("undo", "click", async () => {
		const run = await api.lastRun();
		if (!run) return say("There is no run to undo.");
		if (!Services.prompt.confirm(window, "Fill Missing Metadata", `Undo the last run (${run.entries.length} items)? Only values it wrote, and not changed since, are cleared.${api.backgroundOn() ? " Background filling will be switched off, so they are not added again." : ""}`)) return;
		await api.setBackground(false);
		setBusy(true);
		const changed = await api.undo(run);
		await refresh();
		say(`Undone on ${changed} items.`, 1);
	});
	on("nopdf", "click", () => api.selectItems(report.noPDF));
	on("tag-suspects", "click", async () => {
		const tagged = await api.tagSuspects(report);
		say(`Tagged ${tagged} items. No text was changed.`);
	});
	on("report-csv", "click", () => save("missing-metadata.csv", [["key", "title", "doi", "missing"]]
		.concat(report.records.filter(r => r.missing.length).map(r => [r.key, r.title, r.doi, r.missing.map(f => api.LABELS[f]).join("; ")]))));
	on("preview-csv", "click", () => save("metadata-found.csv", [["key", "item", "field", "value", "source"]]
		.concat(results.rows.map(r => [r.key, r.item, api.LABELS[r.field], r.text, r.source]))));
	window.addEventListener("unload", () => {
		window.clearInterval(timer);
		api.stop();
		api.hold(false);
	});
	refresh().catch(e => { Zotero.logError(e); say("Could not read the items: " + e); });
});
