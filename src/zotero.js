// The Zotero side: read items, report what is missing, look up, write, undo.
/* global Zotero, IOUtils, PathUtils, ChromeUtils, DOMParser, setTimeout, FM */
// also: the optional background rounds, at the end
var FMZ = (() => {
	const FIELDS = ["abstractNote", "DOI", "title", "creators", "publicationTitle", "date", "volume", "issue", "pages", "ISSN"];
	const LABELS = { abstractNote: "Abstract", DOI: "DOI", title: "Title", creators: "Authors", publicationTitle: "Journal / publication",
		date: "Date", volume: "Volume", issue: "Issue", pages: "Pages", ISSN: "ISSN" };
	const PREF = "extensions.fillmetadata.";
	const AGAIN_AFTER = 30 * 24 * 3600 * 1000;
	let stopRequested = false, running = false, runningInBackground = false;
	let held = false; // the window is working: the background waits
	let undos = 0; // after an Undo, a round that was under way writes nothing more

	const pref = name => Zotero.Prefs.get(PREF + name, true);
	const config = () => ({
		email: String(pref("email") || "").trim(), s2key: String(pref("s2key") || "").trim(),
		openalexKey: String(pref("openalexKey") || "").trim(), springerKey: String(pref("springerKey") || "").trim(),
		sources: Object.fromEntries(Object.keys(FM.SOURCES).map(n => [n, pref("source." + n) !== false])),
		pdf: pref("source.pdf") !== false,
	});

	const path = name => PathUtils.join(Zotero.DataDirectory.dir, name);
	const readJSON = async (file, otherwise) => ((await IOUtils.exists(file)) ? IOUtils.readJSON(file) : otherwise);
	const MISSES = "fill-metadata-misses.json"; // {"source|item|doi": [when, [fields]]}: asked, and not there
	const id = r => `${r.libraryID}/${r.key}`;

	const valid = (item, field) => field === "creators" || Zotero.ItemFields.isValidForType(Zotero.ItemFields.getID(field), item.itemTypeID);

	// items for "selected", "collection" (whatever is picked on the left: collection, saved search…) or "library"
	async function itemsFor(scopeName) {
		const pane = () => Zotero.getMainWindow().ZoteroPane; // "mine" (the background) must work with no window open
		let items;
		if (scopeName === "selected") items = pane().getSelectedItems();
		else if (scopeName === "collection") items = await pane().getUnfilteredItems();
		else items = await Zotero.Items.getAll((scopeName !== "mine" && pane().getSelectedLibraryIDs()[0]) || Zotero.Libraries.userLibraryID, true, false);
		await Zotero.Items.loadDataTypes(items);
		items = [...new Set(items.map(i => i.topLevelItem))]; // a search or a selection can hold a PDF, not its item
		await Zotero.Items.loadDataTypes(items);
		return items.filter(i => i.isRegularItem() && !i.deleted);
	}

	function describe(item) {
		const get = field => (valid(item, field) ? item.getField(field) : "");
		const creators = item.getCreators();
		const missing = FIELDS.filter(f => valid(item, f) && (f === "creators" ? !creators.length : !item.getField(f)));
		const year = String(get("date")).match(/\b(1[5-9]|20)\d\d\b/);
		return { key: item.key, libraryID: item.libraryID, title: get("title"), doi: FM.doiOf(`${get("DOI")} ${get("extra")} ${get("url")}`),
			preprint: item.itemType === "preprint", url: get("url"),
			year: year ? Number(year[0]) : 0, surname: creators.length ? creators[0].lastName : "", missing };
	}

	// what is missing, counted. No network.
	async function scan(scopeName) {
		const items = await itemsFor(scopeName);
		const records = items.map(describe);
		const counts = Object.fromEntries(FIELDS.map(f => [f, records.filter(r => r.missing.includes(f)).length]));
		// "can be looked up": the item has a DOI, or a title to find one with
		const reachable = Object.fromEntries(FIELDS.map(f => [f, records.filter(r => r.missing.includes(f) && (r.doi || (r.title && f !== "title"))).length]));
		const suspects = FM.repeated(items.map(i => ({ key: i.key, title: i.getField("title"), abstract: valid(i, "abstractNote") ? i.getField("abstractNote") : "" })));
		const noPDF = [];
		for (const [n, item] of items.entries()) {
			if (!records[n].missing.includes("abstractNote")) continue;
			const attachments = await Zotero.Items.getAsync(item.getAttachments());
			if (!attachments.some(a => a.isPDFAttachment())) noPDF.push(item.id);
		}
		return { items, records, counts, reachable, suspects, noPDF, total: items.length,
			incomplete: records.filter(r => r.missing.length).length, neither: records.filter(r => !r.doi && !r.title).length };
	}

	async function request(method, url, body, headers) {
		try {
			// retries and waiting are done in core.js, which knows each source's limits
			const x = await Zotero.HTTP.request(method, url, { body, headers, responseType: "json", timeout: 45000, errorDelayMax: 0, noRetryOnThrottle: true, logBodyLength: 0 });
			return { data: x.response, header: name => x.getResponseHeader(name) };
		}
		catch (e) {
			// never pass the URL on: it can hold an API key or the e-mail address
			throw { status: e.status || 0, retryAfter: e.xmlhttp?.getResponseHeader("Retry-After"), message: `HTTP ${e.status || "error"}` };
		}
	}

	const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
	const within = (promise, ms) => Promise.race([promise, sleep(ms).then(() => { throw new Error("the page took too long"); })]);

	// reads one page in Zotero's own hidden browser, with Zotero's translators. Nothing is clicked or filled in.
	async function visit(url) {
		const { HiddenBrowser } = ChromeUtils.importESModule("chrome://zotero/content/HiddenBrowser.mjs");
		const browser = new HiddenBrowser();
		try {
			if (!(await within(browser.load(url), 25000))) throw new Error("the page did not load");
			// publisher redirectors move on by script: wait until the address stops changing
			for (let i = 0, last = ""; i < 10; i++) {
				await sleep(1000);
				if (browser.currentURI.spec === last && i >= 2) break;
				last = browser.currentURI.spec;
			}
			await within(browser.waitForDocument({ allowInteractiveAfter: 5000 }), 15000);
			const { title, channelInfo } = await browser.getPageData(["title", "channelInfo"]);
			const code = channelInfo?.responseStatus || 200;
			if ([401, 403, 429, 503].includes(code) || /^(just a moment|attention required|access denied)|are you a robot|verify you are human|captcha/i.test(title)) return { blocked: true };
			if (code >= 400) return {};
			// not browser.getDocument(): translators cannot work on the wrapper it returns
			const { documentHTML } = await browser.getPageData(["documentHTML"]);
			const doc = Zotero.HTTP.wrapDocument(new DOMParser().parseFromString(documentHTML, "text/html"), browser.currentURI.spec);
			let item = {};
			try {
				const translate = new Zotero.Translate.Web();
				translate.setDocument(doc);
				translate.setHandler("select", (_, choices, done) => done({})); // a list page is not this paper
				const translator = (await within(translate.getTranslators(), 10000)).find(t => t.label !== "DOI");
				if (translator) {
					translate.setTranslator(translator);
					item = (await within(translate.translate({ libraryID: false, saveAttachments: false }), 25000))[0] || {};
				}
			}
			catch (e) { Zotero.debug("Fill Missing Metadata: translator failed: " + e); }
			const meta = name => doc.querySelector(`meta[name="${name}" i]`)?.getAttribute("content") || "";
			const doi = item.DOI || meta("citation_doi");
			const preprint = item.itemType === "preprint" || /^10\.48550\/|arxiv\.org|ssrn\.com|osf\.io|biorxiv\.org|medrxiv\.org/i.test(`${doi} ${browser.currentURI.spec}`);
			return { preprint, doi, title: item.title || meta("citation_title") || meta("dc.title") || title,
				abstract: item.abstractNote || meta("citation_abstract") || meta("dc.description") || meta("dcterms.abstract"),
				creators: (item.creators || []).filter(c => c.creatorType === "author" && c.lastName),
				fields: { publicationTitle: item.publicationTitle || meta("citation_journal_title"), date: item.date || meta("citation_publication_date"),
					volume: item.volume || meta("citation_volume"), issue: item.issue || meta("citation_issue"),
					pages: item.pages || "", ISSN: item.ISSN || meta("citation_issn") } };
		}
		finally {
			browser.destroy();
		}
	}

	// Full text is Zotero's own Find Full Text: open-access copies, then the DOI and URL pages. "custom"
	// resolvers are left out on purpose: they can be set to Sci-Hub and the like.
	// an openalex.org address is a catalogue entry, not the article: with no DOI there is nothing to fetch
	const onlyOpenAlex = i => !i.getField("DOI") && /\/\/(api\.)?openalex\.org\//i.test(i.getField("url"));
	const withoutFile = report => report.items.filter(i => Zotero.Attachments.canFindFileForItem(i) && !onlyOpenAlex(i));
	async function fullText(items) {
		await Zotero.Attachments.addAvailableFiles(items, { methods: ["doi", "url", "oa"] });
		return items.filter(i => !Zotero.Attachments.canFindFileForItem(i)).length;
	}

	const row = (r, field, value, source) => ({ key: r.key, libraryID: r.libraryID, item: r.title || r.doi, field, value, source,
		text: field === "creators" ? value.map(c => c.lastName).join("; ") : String(value) });

	// find values for the chosen fields; nothing is written. onFound gets each row as it turns up.
	// "stopped" is given by the background only; "off" are sources it is resting
	async function find(report, fields, { say, again, web, onFound = () => {}, stopped, off = [] }) {
		while (running && runningInBackground && !stopped) await sleep(100); // it winds down while the window is busy
		if (running) throw new Error("A search is already running.");
		running = true;
		runningInBackground = !!stopped;
		if (!stopped) {
			stopRequested = false;
			stopped = () => stopRequested;
		}
		try {
			const cfg = config();
			for (const name of off) cfg.sources[name] = false;
			const misses = await readJSON(path(MISSES), {});
			for (const [k, [when]] of Object.entries(misses)) if (Date.now() - when > AGAIN_AFTER) delete misses[k];
			const records = report.records.map(r => Object.assign({}, r, { missing: r.missing.filter(f => fields.includes(f)),
				needsDOI: r.missing.includes("DOI") })) // a DOI is also how the other fields are looked up
				.filter(r => r.missing.length);

			// abstracts printed in the items' own PDFs: Zotero's search index, or the first pages if not indexed.
			// Read while the databases are being asked; where both have one, the database's is kept.
			const items = new Map(report.items.map(i => [i.key, i]));
			const fromPDF = new Map(), fromNet = new Set();
			let unreadable = 0, netLine = "", netPart = 0, pdfLine = "";
			const show = () => say([netLine, pdfLine].filter(Boolean).join("  ·  "), netPart);
			const readPDFs = async () => {
				const wanted = cfg.pdf ? records.filter(r => r.title && r.missing.includes("abstractNote")) : [];
				for (let n = 0; n < wanted.length && !stopped(); n++) {
					if (n % 10 === 0) { pdfLine = `Your PDFs ${n + 1}/${wanted.length}`; show(); }
					const r = wanted[n];
					try {
						const pdf = await items.get(r.key).getBestAttachment();
						if (!pdf || !pdf.isPDFAttachment() || !(await pdf.fileExists())) continue;
						const seen = `pdf|${r.libraryID}/${pdf.key}`;
						if (!again && misses[seen]) continue;
						const cache = Zotero.FullText.getItemCacheFile(pdf).path;
						const text = (await IOUtils.exists(cache)) ? await IOUtils.readUTF8(cache) : (await Zotero.PDFWorker.getFullText(pdf.id, 3)).text;
						const abstract = FM.abstractFromText(text, r.title);
						if (!abstract) { misses[seen] = [Date.now(), ["abstractNote"]]; continue; }
						fromPDF.set(r.key, abstract);
						if (!fromNet.has(r.key)) onFound(row(r, "abstractNote", abstract, "Your PDF"));
					}
					catch (e) { unreadable++; Zotero.debug("Fill Missing Metadata: could not read a PDF: " + e); }
				}
				pdfLine = "";
			};

			const [{ found, status, skipped }] = await Promise.all([
				FM.lookup(records.map(r => Object.assign({}, r)), request, cfg, {
					misses, again, sleep, stopped, visit: web ? visit : null,
					say: (line, part) => { netLine = line; netPart = part; show(); },
					onFound: (r, field, value, source) => {
						if (field === "abstractNote") fromNet.add(r.key);
						onFound(row(r, field, value, source));
					},
				}),
				readPDFs(),
			]);
			let usedPDF = 0;
			for (const [key, text] of fromPDF) {
				if (!found.has(key)) found.set(key, { fields: {}, sources: {} });
				if (found.get(key).fields.abstractNote) continue;
				found.get(key).fields.abstractNote = text;
				found.get(key).sources.abstractNote = "Your PDF";
				usedPDF++;
			}
			const refused = [], blocked = FM.guard(found, report.records, report.suspects, refused);

			await IOUtils.writeJSON(path(MISSES), misses);

			const rows = [];
			for (const r of records) {
				const e = found.get(r.key);
				if (!e) continue;
				for (const field of FIELDS) {
					const value = field === "creators" ? e.creators : e.fields[field];
					if (value) rows.push(row(r, field, value, e.sources[field]));
				}
			}
			return { rows, status, skipped, blocked, refused, unreadable, stopped: stopped(), fromPDF: usedPDF };
		}
		finally {
			running = false;
		}
	}

	// write the chosen rows into fields that are still empty; every value is logged first
	async function write(rows, say, { file, stopped, extraTag, saved = () => {} } = {}) {
		if (!stopped) {
			stopRequested = false;
			stopped = () => stopRequested;
		}
		const byItem = new Map();
		for (const row of rows) byItem.set(id(row), (byItem.get(id(row)) || []).concat(row));
		const logFile = file || newLog(), log = await readJSON(logFile, []), had = log.length;
		const all = [...byItem.values()];
		// the first item goes alone and is checked, then batches of 50
		for (let start = 0; start < all.length && !stopped(); start += start ? 50 : 1) {
			say(`Writing ${start + 1} of ${all.length}`, start / all.length);
			const batch = [];
			for (const group of all.slice(start, start + (start ? 50 : 1))) {
				const { libraryID, key } = group[0];
				const item = await Zotero.Items.getByLibraryAndKeyAsync(libraryID, key);
				if (!item || item.deleted || !item.isEditable()) continue;
				await item.loadAllData();
				const before = item.toJSON(), entry = { libraryID, key, fields: {}, tags: [] };
				for (const row of group) {
					if (row.field === "creators") {
						if (item.getCreators().length) continue;
						item.setCreators(row.value);
						entry.creators = item.getCreators().map(c => c.lastName);
					}
					else {
						if (!valid(item, row.field) || item.getField(row.field)) continue; // filled meanwhile: leave it
						item.setField(row.field, row.value);
						entry.fields[row.field] = item.getField(row.field);
					}
				}
				if (!Object.keys(entry.fields).length && !entry.creators) continue;
				const pdf = group.some(r => r.field === "abstractNote" && r.source === "Your PDF");
				for (const [tag, wanted] of [["metadata-added", true], ["abstract-added", entry.fields.abstractNote && !pdf],
					["abstract-from-openaire", entry.fields.abstractNote && group.some(r => r.field === "abstractNote" && r.source === "OpenAIRE")],
					["abstract-from-pdf", entry.fields.abstractNote && pdf],
					["abstract-from-web", entry.fields.abstractNote && group.some(r => r.field === "abstractNote" && r.source === "Web page")], ["doi-added", entry.fields.DOI], [extraTag, !!extraTag]]) {
					if (wanted && !item.hasTag(tag)) { item.addTag(tag); entry.tags.push(tag); }
				}
				batch.push({ item, before, entry });
			}
			if (!batch.length) continue;
			log.push(...batch.map(b => b.entry));
			await IOUtils.writeJSON(logFile, log); // on disk before saving, so undo covers an interrupted run
			await Zotero.DB.executeTransaction(async () => {
				for (const { item } of batch) await item.save();
			});
			saved(batch.map(b => b.entry));
			for (const { item, before, entry } of batch) {
				const wrong = FM.damaged(before, item.toJSON(), Object.keys(entry.fields).concat(entry.creators ? ["creators"] : []));
				if (wrong.length) throw new Error(`Item ${item.key}: ${wrong.join(", ")} also changed. Stopped. Use Undo and please report this.`);
			}
		}
		return log.length - had;
	}

	const newLog = () => path(`fill-metadata-log-${new Date().toISOString().replace(/[-:T.Z]/g, "")}.json`);
	const logs = async () => (await IOUtils.getChildren(Zotero.DataDirectory.dir)).filter(f => /fill-metadata-log-\d+\.json$/.test(f)).sort();

	async function lastRun() {
		const files = await logs();
		return files.length ? { file: files.at(-1), entries: await IOUtils.readJSON(files.at(-1)) } : null;
	}

	// {"library/key|field": when}: not to be filled by the background. when 0 = you undid it, and that stays
	const HELD = "fill-metadata-held-back.json";
	async function holdBack(marks) {
		if (Object.keys(marks).length) await IOUtils.writeJSON(path(HELD), Object.assign(await readJSON(path(HELD), {}), marks));
	}

	// clears only what the run wrote and nobody has changed since
	async function undo({ file, entries }) {
		undos++;
		entries = await readJSON(file, entries); // a background round may have added to it while you were asked
		let changed = 0;
		const undone = {};
		for (const entry of entries) {
			const item = await Zotero.Items.getByLibraryAndKeyAsync(entry.libraryID || Zotero.Libraries.userLibraryID, entry.key);
			if (!item) continue;
			await item.loadAllData();
			const cleared = field => { undone[`${id(item)}|${field}`] = 0; };
			for (const [field, value] of Object.entries(entry.fields)) if (item.getField(field) === value) { item.setField(field, ""); cleared(field); }
			if (entry.creators && JSON.stringify(item.getCreators().map(c => c.lastName)) === JSON.stringify(entry.creators)) { item.setCreators([]); cleared("creators"); }
			for (const tag of entry.tags) item.removeTag(tag);
			if (item.hasChanged()) { await item.saveTx(); changed++; }
		}
		await holdBack(undone);
		await IOUtils.move(file, file + ".undone");
		return changed;
	}

	async function selectItems(ids) {
		const window = Zotero.getMainWindow();
		await window.ZoteroPane.selectItems(ids);
		window.focus();
	}

	async function tagSuspects(report) {
		const keys = new Set([...report.suspects.values()].flat());
		let tagged = 0;
		await Zotero.DB.executeTransaction(async () => {
			for (const item of report.items) {
				if (!keys.has(item.key) || item.hasTag("abstract-suspect") || !item.isEditable()) continue;
				item.addTag("abstract-suspect");
				await item.save();
				tagged++;
			}
		});
		return tagged;
	}

	// one tiny request per source, with a published DOI, to show which keys work
	async function testSources() {
		const cfg = config(), lines = [];
		for (const name of FM.enabled(cfg)) {
			const source = FM.SOURCES[name];
			const doi = name === "springer" ? "10.1007/s11187-017-9867-5" : name === "datacite" ? "10.5281/zenodo.3678325" : "10.1371/journal.pone.0000308";
			try {
				await source.ask(async (...a) => (await request(...a)).data, [doi], cfg);
				lines.push(`${source.label}: working`);
			}
			catch (e) {
				lines.push(`${source.label}: ${e.status === 401 || e.status === 403 ? "key rejected" : e.status === 429 ? "limit reached, try later" : "no answer (" + (e.message || e) + ")"}`);
			}
		}
		for (const [name, source] of Object.entries(FM.SOURCES)) if (source.key && !cfg[source.key]) lines.push(`${source.label}: skipped, no key`);
		return lines.join("\n");
	}

	// ---- Background: while ticked and Zotero is open, work through My Library a little at a time.
	// Empty fields only, no preview; each round has one log, so "Undo last run" takes the round back.
	// Files: open-access copies only. Downloading from publisher pages around the clock gets libraries blocked.
	// {item|doi: when}: searched for a file. Not searched again unless you ask for it when starting.
	const TRIED = "fill-metadata-files-tried.json";
	const bg = { alive: false, closed: false, memory: 0, filled: 0, files: 0, rest: {}, hosts: {}, problem: "", added: [] };
	const wanted = () => bg.alive && pref("background") === true;
	const paused = () => pref("backgroundPaused") === true;
	const halted = () => !wanted() || paused() || held;
	const nap = async ms => { for (let left = ms; left > 0 && !halted(); left -= 1000) await sleep(Math.min(left, 1000)); };
	const clock = when => new Date(when).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	// a value that was added once and has since been taken out again is not put back
	const takenOut = (item, field) => (field === "abstractNote" ? item.getTags().some(t => /^abstract-(added|from-)/.test(t.tag))
		: field === "DOI" && item.hasTag("doi-added"));

	// what the window lists, newest first. ponytail: since Zotero opened only; the tags and logs are the lasting record
	const note = rows => { bg.added = rows.map(r => Object.assign({}, r, { done: true })).concat(bg.added).slice(0, 400); };

	async function fillRound(job) {
		const report = await scan("mine");
		const items = new Map(report.items.map(i => [i.key, i]));
		const owners = FM.claims(report.items.map(i => ({ title: i.getField("title"), abstract: valid(i, "abstractNote") ? i.getField("abstractNote") : "" })));
		const marks = await readJSON(path(HELD), {});
		const heldBack = (r, f) => { const when = marks[`${id(r)}|${f}`]; return when === 0 || Date.now() - when < AGAIN_AFTER; };
		const todo = report.records.map(r => Object.assign({}, r, { missing: r.missing.filter(f => !takenOut(items.get(r.key), f) && !heldBack(r, f)) }))
			.filter(r => r.missing.length && items.get(r.key).isEditable());
		const file = newLog(), atStart = undos;
		for (let start = 0; start < todo.length && !halted(); start += 200) {
			job.line = `Looking up items ${start + 1}-${Math.min(start + 200, todo.length)} of ${todo.length}.`;
			const part = todo.slice(start, start + 200);
			const result = await find({ records: part, items: part.map(r => items.get(r.key)), suspects: report.suspects }, FIELDS,
				{ say: () => {}, stopped: halted, off: Object.keys(bg.rest).filter(n => bg.rest[n].until > Date.now()) });
			// a source that has had enough is left alone for a while
			for (const [label, s] of Object.entries(result.status)) {
				const name = Object.keys(FM.SOURCES).find(n => FM.SOURCES[n].label === label);
				if (name && s.problem) bg.rest[name] = { why: s.problem.split(";")[0], until: Date.now() + 3600000 * (/^not answering/.test(s.problem) ? 1 : 6) };
			}
			// Stop, Pause or quit in the middle: what was found so far is still written
			if (bg.closed || undos !== atStart) return false;
			const rows = FM.unclaimed(result.rows, owners);
			// an abstract refused as another paper's is remembered, or every round would ask the sources for it again
			const offered = result.rows.filter(row => !rows.includes(row)).map(row => row.key).concat(result.refused);
			await holdBack(Object.fromEntries(offered.map(key => [`${id(items.get(key))}|abstractNote`, Date.now()])));
			const saved = entries => note(rows.filter(row => entries.some(e => e.key === row.key && (row.field in e.fields || (row.field === "creators" && e.creators)))));
			if (rows.length) bg.filled += await write(rows, () => {}, { file, stopped: () => false, extraTag: "filled-in-background", saved });
			await nap(5000);
		}
		return !halted();
	}

	// Zotero's own finder, but without its progress window or a captcha pop-up
	async function attachFile(item, copies) {
		const directory = (await Zotero.Attachments.createTemporaryStorageDirectory()).path;
		let kept = false;
		try {
			const temporary = PathUtils.join(directory, "file.tmp");
			const { url, props } = await Zotero.Attachments.downloadFirstAvailableFile(
				copies.map(c => ({ url: c.url, pageURL: c.pageURL, articleVersion: c.version, accessMethod: "oa" })), temporary, {
					enforceFileType: true, shouldDisplayCaptcha: false,
					onBeforeRequest: async address => { // 20 s between requests to one site
						const host = address.split("/")[2];
						await nap((bg.hosts[host] || 0) - Date.now());
						if (halted()) throw new Error("paused");
						bg.hosts[host] = Date.now() + 20000;
					},
				});
			// a file that has arrived is kept, also after Stop or Pause
			if (!url || bg.closed || !Zotero.Attachments.canFindFileForItem(item)) return false;
			const contentType = await Zotero.MIME.getMIMETypeFromFile(temporary);
			if (!Zotero.Attachments.FIND_AVAILABLE_FILE_TYPES.includes(contentType)) return false;
			const title = /accepted/i.test(props.articleVersion) ? "Accepted Version" : /submitted/i.test(props.articleVersion) ? "Submitted Version" : "Full Text PDF";
			const filename = await Zotero.File.rename(temporary, `${Zotero.Attachments.getFileBaseNameFromItem(item)}.${Zotero.MIME.getPrimaryExtension(contentType) || "pdf"}`);
			await Zotero.Attachments.createURLAttachmentFromTemporaryStorageDirectory({ directory, libraryID: item.libraryID, parentItemID: item.id, filename, title, url, contentType });
			kept = true;
			note([{ item: item.getField("title"), field: "PDF", text: title, source: url.split("/")[2] }]);
			item.addTag("pdf-added-in-background"); // so they can be found in Zotero later
			await item.saveTx();
			return true;
		}
		finally {
			if (!kept) await IOUtils.remove(directory, { recursive: true, ignoreAbsent: true });
		}
	}

	async function fileRound(job) {
		const todo = (await itemsFor("mine")).filter(i => i.isEditable() && Zotero.Attachments.canFindFileForItem(i))
			.map(item => ({ item, doi: describe(item).doi })).filter(t => t.doi);
		const memory = bg.memory; // changes when you ask to search again: this round is then out of date
		const tried = await readJSON(path(TRIED), {});
		let failures = 0;
		for (let n = 0; n < todo.length && !halted() && memory === bg.memory && failures < 5; n++) {
			const { item, doi } = todo[n], mark = `${item.libraryID}/${item.key}|${doi}`;
			if (tried[mark]) continue;
			job.line = `Looking for PDFs: ${n + 1} of ${todo.length}.`;
			try {
				// throws when offline or refused, so that nothing is then remembered as "no copy"
				const copies = await Zotero.Utilities.Internal.getOpenAccessPDFURLs(doi);
				failures = 0;
				const got = copies.length > 0 && await attachFile(item, copies);
				if (got) bg.files++;
				if (got || !copies.length || !halted()) tried[mark] = Date.now(); // a download cut short is tried next time
			}
			catch (e) {
				// a DOI the service rejects is remembered, or five of them in a row would block all the items after them
				if (/Invalid DOI/.test(e.message) || (e.status >= 400 && e.status < 500 && e.status !== 429)) tried[mark] = Date.now();
				else failures++;
				Zotero.debug("Fill Missing Metadata: no file this time: " + e);
			}
			// saved each time, so that quitting Zotero loses nothing
			if (memory === bg.memory) await IOUtils.writeJSON(path(TRIED), tried);
			await nap(5000);
		}
		return !halted() && memory === bg.memory; // an out-of-date round must not put off the new one
	}

	const jobs = [fillRound, fileRound].map(run => ({ run, next: 0, busy: false, line: "" }));
	function tick() {
		if (!bg.alive) return;
		for (const job of jobs) {
			if (halted() || job.busy || Date.now() < job.next || (job.run === fillRound && running)) continue;
			job.busy = true;
			job.line = "Starting.";
			job.promise = job.run(job).then(finished => { if (finished) job.next = Date.now() + 60000 * (Number(pref("backgroundMinutes")) || 60); })
				.catch((e) => {
					Zotero.logError(e);
					job.next = Date.now() + 600000;
					if (/also changed/.test(e.message)) { // a save did more than it should: write nothing more
						Zotero.Prefs.set(PREF + "background", false, true);
						bg.problem = e.message;
					}
				})
				.finally(() => { job.busy = false; job.line = ""; });
		}
		setTimeout(tick, 2000);
	}
	// Zotero is quitting: a round under way gets a little time to save what it has, but quitting never hangs.
	// What does not make it is still missing, so it is found again next time.
	async function shutdown() {
		bg.alive = false;
		stopRequested = true;
		await Promise.race([Promise.all(jobs.map(j => j.promise)), sleep(15000)]);
		bg.closed = true;
	}
	function start() {
		bg.alive = true;
		bg.closed = false;
		for (const job of jobs) job.next = Date.now() + 30000; // not while Zotero is still opening
		tick();
	}
	async function setBackground(on, searchAgain) {
		if (on && pref("background") !== true) { // just ticked: start now, and forget old rests
			bg.rest = {};
			bg.problem = "";
			if (searchAgain) {
				bg.memory++;
				await IOUtils.remove(path(TRIED), { ignoreAbsent: true });
			}
			for (const job of jobs) job.next = 0;
		}
		Zotero.Prefs.set(PREF + "backgroundPaused", false, true);
		Zotero.Prefs.set(PREF + "background", !!on, true);
	}
	function backgroundStatus() {
		if (bg.problem) return "Background filling stopped: " + bg.problem;
		if (!wanted()) return "";
		const resting = Object.entries(bg.rest).filter(([, r]) => r.until > Date.now()).map(([n, r]) => `${FM.SOURCES[n].label} until ${clock(r.until)} (${r.why})`);
		const next = Math.min(...jobs.map(j => j.next));
		return [`In the background since Zotero opened: ${bg.filled} items filled, ${bg.files} PDFs added.`,
			paused() ? "Paused." : held ? "Waiting while this window works." : jobs.map(j => j.line).filter(Boolean).join(" ") || (next > Date.now() ? `Next round at ${clock(next)}.` : "Starting."),
			resting.length ? `Resting: ${resting.join(", ")}.` : ""].filter(Boolean).join(" ");
	}

	return { FIELDS, LABELS, config, scan, find, withoutFile, fullText, write, lastRun, undo, selectItems, tagSuspects, testSources,
		stop: () => { stopRequested = true; }, csv: FM.csv,
		start, shutdown, backgroundStatus, backgroundAdded: () => bg.added,
		hold: on => { held = on; }, backgroundOn: () => pref("background") === true, setBackground,
		backgroundPaused: paused, pauseBackground: on => Zotero.Prefs.set(PREF + "backgroundPaused", !!on, true), enabled: () => FM.enabled(config()).map(n => FM.SOURCES[n].label) };
})();
