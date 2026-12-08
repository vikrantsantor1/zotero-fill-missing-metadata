// Lookup, matching and safety rules. No Zotero calls, so Node can test it (../test.js).
var FM = (() => {
	const JUNK = /no abstract|abstract (is )?not available|cookies|please log ?in|sign in to|get access|click here|JSTOR is a not-for-profit|data (sharing|availability) (is )?not applicable|declare[sd]? no (potential )?conflicts? of interest|^powered by TCPDF/i;
	const SELECT = "DOI,title,author,issued,volume,issue,page,ISSN,abstract,container-title,type";
	const SPRINGER = /^10\.(1007|1023|1038|1057|1186|1365)\//;

	const unescape = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (all, e) => {
		if (e[0] !== "#") return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " }[e.toLowerCase()];
		return String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
	});
	const plain = s => unescape(String(s || "").replace(/<\/?[a-zA-Z][^>]*>/g, " ")).replace(/\s+/g, " ").trim();

	// plain text, or "" if it does not look like an abstract
	function clean(text) {
		text = plain(String(text || "").replace(/<(jats:)?title>[\s\S]*?<\/(jats:)?title>/g, " "))
			.replace(/^(abstract|summary)\b[\s.:—-]*/i, "");
		const highlights = text.startsWith("•") || text.split("•").length > 2; // publisher "highlights", not an abstract
		const cut = /(\.\.\.|…)["”’')\]]*$/.test(text); // an opening or teaser, not the whole abstract
		return text.length >= 200 && text.length <= 6000 && !highlights && !cut && !JUNK.test(text.slice(0, 300)) ? text : "";
	}

	function doiOf(text) {
		const m = String(text || "").match(/\b10\.\d{4,9}\/[^\s"]+/);
		return m ? m[0].replace(/[.,;]+$/, "").toLowerCase() : "";
	}

	const norm = s => plain(s).normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

	function dice(a, b) {
		const grams = new Map();
		for (let i = 0; i < a.length - 1; i++) grams.set(a.slice(i, i + 2), (grams.get(a.slice(i, i + 2)) || 0) + 1);
		let shared = 0;
		for (let i = 0; i < b.length - 1; i++) {
			const g = b.slice(i, i + 2);
			if (grams.get(g) > 0) { shared++; grams.set(g, grams.get(g) - 1); }
		}
		return 2 * shared / Math.max(1, a.length + b.length - 2);
	}

	// the record found for a DOI must be this title: guards against a wrong DOI in the library
	function sameTitle(a, b) {
		a = norm(a); b = norm(b);
		if (!a || !b) return false;
		const [short, long] = a.length < b.length ? [a, b] : [b, a];
		return (short.length > 25 && long.includes(short)) || dice(a, b) >= 0.85;
	}

	// a title search (no DOI) must be much stricter: title, first author and year
	function sameWork(record, found) {
		const a = norm(record.title), b = norm(found.title);
		const titles = a.length >= 20 && (a === b || (Math.min(a.length, b.length) >= 40 && (a.startsWith(b) || b.startsWith(a))));
		return titles && !!record.surname && norm(record.surname) === norm(found.surname)
			&& !!record.year && !!found.year && Math.abs(record.year - found.year) <= 1;
	}

	function fromCrossref(w) {
		const date = ((w.issued || {})["date-parts"] || [[]])[0].filter(Boolean);
		const creators = (w.author || []).map(a => a.family
			? { firstName: a.given || "", lastName: a.family, creatorType: "author" }
			: { lastName: a.name || "", fieldMode: 1, creatorType: "author" }).filter(c => c.lastName);
		return { preprint: w.type === "posted-content",
			doi: String(w.DOI || "").toLowerCase(),
			title: (w.title || [""])[0],
			year: date[0] || 0,
			surname: creators.length ? creators[0].lastName : "",
			creators,
			fields: {
				abstractNote: clean(w.abstract),
				publicationTitle: plain((w["container-title"] || [""])[0]),
				date: date.map(n => String(n).padStart(2, "0")).join("-"),
				volume: w.volume || "",
				issue: w.issue || "",
				pages: w.page || "",
				ISSN: (w.ISSN || []).join(", "),
			},
		};
	}

	const uninvert = index => {
		const words = [];
		for (const [word, places] of Object.entries(index || {})) for (const i of places) words[i] = word;
		return words.filter(w => w !== undefined).join(" ");
	};
	const chunks = (list, n) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));

	// the abstract printed in a PDF's indexed text. Returns "" whenever unsure.
	function abstractFromText(text, title) {
		const head = String(text || "").slice(0, 9000);
		// the PDF must be this paper: its title (or most of its longer words) appears near the start
		const start = norm(head.slice(0, 5000)), wanted = norm(title);
		const words = plain(title).split(/\W+/).filter(w => w.length > 3).map(norm);
		const here = wanted.length >= 12 && (start.includes(wanted.slice(0, 40))
			|| (words.length >= 3 && words.filter(w => start.includes(w)).length >= 0.8 * words.length));
		if (!here) return "";
		const m = head.match(/(?:^|\n)[ \t]*(?:A ?B ?S ?T ?R ?A ?C ?T|Abstract|ABSTRACT|SUMMARY|Summary|EXECUTIVE SUMMARY|Executive Summary)(?![a-z])[ \t]*[.:—–-]?[ \t]*|\b(?:article info abstract|a r t i c l e i n f o a b s t r a c t|A R T I C L E I N F O A B S T R A C T|ARTICLE INFO ABSTRACT)\b/);
		if (!m) return "";
		const lines = head.slice(m.index + m[0].length).split("\n").map(l => l.trim())
			.filter(l => !/downloaded from|onlinelibrary\.wiley\.com|terms and conditions/i.test(l));
		const STOP = /^(key ?words?|jel\b|index terms|(1\.? |i\.? )?introduction\b|©|copyright|\d\.? [A-Z])/i;
		const PART = /^(purpose|design|methodology|method|approach|findings|results?|research|practical|social|originality|value|implications?|conclusions?|background|aims?|objectives?|plain english summary)\b[A-Za-z\/ ]{0,40}[–—:-]/i;
		const ENDS = /[.?!]["”')\]]?$/;
		let out = "";
		for (let i = 0; i < Math.min(lines.length, 40); i++) {
			const line = lines[i];
			if (!out) { if (line.length >= 250 || (PART.test(line) && line.length >= 60)) out = line; continue; }
			if (STOP.test(line)) break;
			// go on only while a sentence is unfinished, or a structured abstract continues
			if (ENDS.test(out) && !PART.test(line)) break;
			out += (/-$/.test(out) ? "" : " ") + line;
		}
		out = out.split(/\s(?:Key ?words?|KEY ?WORDS?|JEL [Cc]lassifications?)\b|©| \(C\) (?=(?:19|20)\d\d)|Paper type\b|Downloaded from/)[0].trim();
		const garbled = (out.match(/[~^|\\]| [b-hj-z] /g) || []).length > 3; // badly scanned page
		// the first page's footnote (address, e-mail, thanks) can run into the abstract
		const footnote = /e-?mails?\s*:|[\w.]+@[\w-]+\.\w|final\s*version\s*accepted|remaining errors|(am|are) (especially |very |also )?grateful|\b(we|authors?) (would like to |wish to |wishes to )?thank\b|corresponding author|\( \) |, [A-Z]{2} \d{5}\b/i.test(out);
		return out.length >= 300 && out.length <= 4000 && ENDS.test(out) && !garbled && !footnote && !JUNK.test(out.slice(0, 300)) ? out : "";
	}

	// One queue per source: no more requests at once than it allows, a pause after each, a longer one when it
	// says "too many". A source is given up for the run only if its key is refused, its day's allowance is
	// spent, or several requests in a row fail.
	// request(method, url, body, headers) resolves {data, header(name)}; it rejects with {status, retryAfter}.
	function client(request, { sleep, now, stopped, gaps }) {
		const next = {}, failures = {}, status = {}, busy = {}, slots = {};
		const state = name => status[name] || (status[name] = { requests: 0, found: 0, problem: "" });
		const pause = async ms => { for (let left = ms; left > 0 && !stopped(); left -= 1000) await sleep(Math.min(left, 1000)); };
		async function send(name, method, url, body, headers) {
			const s = state(name);
			for (let attempt = 0; ; attempt++) {
				if (s.problem) throw new Error(s.problem);
				const at = Math.max(now(), next[name] || 0);
				next[name] = at + (gaps[name] || 500);
				if (at > now()) await sleep(at - now());
				if (stopped()) throw new Error("stopped");
				// the gap also runs from the end of the reply: counted only from the start, Crossref refuses slow queries
				const rest = () => { next[name] = Math.max(next[name], now() + (gaps[name] || 500)); };
				try {
					s.requests++;
					const reply = await request(method, url, body, headers);
					const limit = Number(reply.header("x-rate-limit-limit")), seconds = parseFloat(reply.header("x-rate-limit-interval"));
					if (limit > 0 && seconds > 0) gaps[name] = Math.ceil(1000 * seconds / limit) + 50;
					const atOnce = Number(reply.header("x-concurrency-limit"));
					if (atOnce > 0 && !s.refused) slots[name] = Math.min(atOnce, 3);
					failures[name] = 0;
					rest();
					return reply.data;
				}
				catch (e) {
					const code = e.status || 0, asked = Number(e.retryAfter) || 0;
					if (code === 429) { // one at a time, and slower, for the rest of the run
						s.refused = (s.refused || 0) + 1;
						slots[name] = 1;
						gaps[name] = Math.min(2 * (gaps[name] || 500), 5000);
					}
					rest();
					if (code === 404) return null;
					if (code === 401 || code === 403) { s.problem = "key rejected (check it in the settings)"; throw new Error(s.problem); }
					if (code === 429 && asked > 120) { s.problem = "its request limit is reached; run again later"; throw new Error(s.problem); }
					if ((code === 429 || code >= 500 || !code) && attempt < (code === 429 ? 4 : 2)) {
						await pause(Math.max(asked * 1000, 2000 * 3 ** attempt));
						continue;
					}
					if ((failures[name] = (failures[name] || 0) + 1) >= 3) s.problem = code === 429 ? "keeps refusing requests; run again later" : `not answering (${code || "network"})`;
					throw e;
				}
			}
		}
		async function call(name, ...args) {
			while ((busy[name] || 0) >= (slots[name] || 1) && !stopped()) await sleep(100);
			busy[name] = (busy[name] || 0) + 1;
			try { return await send(name, ...args); }
			finally { busy[name]--; }
		}
		return { call, status, state };
	}

	const springerText = a => typeof a === "string" ? a.replace(/<h\d>[\s\S]*?<\/h\d>/g, " ") : Array.isArray(a) ? a.map(springerText).join(" ")
		: a && typeof a === "object" ? Object.entries(a).filter(([k]) => !/^h\d$|title|heading/i.test(k)).map(([, v]) => springerText(v)).join(" ") : "";
	const pageRange = (a, b) => (a && b && a !== b ? `${a}-${b}` : a || "");
	const lower = s => String(s || "").toLowerCase();

	const list = v => (Array.isArray(v) ? v : v ? [v] : []);
	// OpenAIRE collects from thousands of repositories, and some hold a cut-off text or the first page instead
	const whole = t => (t.length >= 250 && t.length <= 3500 && /[.!?]["”’')\]]*$/.test(t)
		&& !/\b(Vol\.|Volume \d|No\. \d|pp\.|Academy of Management (Journal|Review))|\d{3,4}[–-]\d{3,4}\.?$/i.test(t)
		&& !/^\p{Ll}/u.test(t) // starts mid-sentence
		&& !/definitive version is available|first published online|\bintroduction (to the [\w ]+? )?is presented\b/i.test(t) ? t : "");

	// Every source: which fields it can give, how many DOIs per request, and how to read its answer into
	// candidates {doi, title, year, surname, creators, fields}. Only exact-DOI queries: a free-text search
	// for a DOI returns unrelated papers.
	const SOURCES = {
		crossref: { label: "Crossref", batch: 50,
			gives: ["DOI", "title", "creators", "abstractNote", "publicationTitle", "date", "volume", "issue", "pages", "ISSN"],
			fits: d => !/,/.test(d),
			async ask(call, dois, cfg) {
				const data = await call("GET", `https://api.crossref.org/works?rows=${dois.length}&select=${SELECT}${mail(cfg)}&filter=`
					+ dois.map(d => "doi:" + encodeURIComponent(d)).join(","));
				return data.message.items.map(fromCrossref);
			} },
		openalex: { label: "OpenAlex", batch: 50, gives: ["abstractNote", "volume", "issue", "pages"], fits: d => !/[|,]/.test(d),
			async ask(call, dois, cfg) {
				const data = await call("GET", "https://api.openalex.org/works?per-page=50&select=doi,title,abstract_inverted_index,biblio&filter=doi:"
					+ dois.map(encodeURIComponent).join("|") + (cfg.openalexKey ? "&api_key=" + encodeURIComponent(cfg.openalexKey) : ""));
				return data.results.map(w => {
					const b = (w.biblio && w.biblio.volume) ? w.biblio : {}; // without a volume its pages are often placeholders
					return { doi: lower(w.doi).split("doi.org/").pop(), title: w.title,
						fields: { abstractNote: clean(uninvert(w.abstract_inverted_index)), volume: b.volume || "", issue: b.issue || "", pages: pageRange(b.first_page, b.last_page) } };
				});
			} },
		semanticscholar: { label: "Semantic Scholar", batch: 100, // 500 is allowed but gets "too many requests"
			 gives: ["abstractNote"], key: "s2key", fits: () => true,
			async ask(call, dois, cfg) {
				const data = await call("POST", "https://api.semanticscholar.org/graph/v1/paper/batch?fields=title,abstract",
					JSON.stringify({ ids: dois.map(d => "DOI:" + d) }), { "Content-Type": "application/json", "x-api-key": cfg.s2key });
				return data.map((p, i) => p && { doi: dois[i], title: p.title, fields: { abstractNote: clean(p.abstract) } }).filter(Boolean);
			} },
		europepmc: { label: "Europe PMC", batch: 25, gives: ["abstractNote"], fits: d => !/["\\]/.test(d),
			async ask(call, dois) {
				const query = encodeURIComponent(dois.map(d => `DOI:"${d}"`).join(" OR "));
				const data = await call("GET", `https://www.ebi.ac.uk/europepmc/webservices/rest/search?resultType=core&format=json&pageSize=100&query=${query}`);
				return data.resultList.result.map(p => ({ doi: lower(p.doi), title: p.title, fields: { abstractNote: clean(p.abstractText) } }));
			} },
		springer: { label: "Springer Nature", batch: 1, gives: ["abstractNote"], key: "springerKey", fits: d => SPRINGER.test(d),
			async ask(call, [doi], cfg) {
				const data = await call("GET", `https://api.springernature.com/meta/v2/json?q=${encodeURIComponent(`doi:"${doi}"`)}&api_key=${encodeURIComponent(cfg.springerKey)}`);
				return ((data && data.records) || []).map(r => ({ doi: lower(r.doi), title: r.title, fields: { abstractNote: clean(springerText(r.abstract)) } }));
			} },
		datacite: { label: "DataCite", batch: 1, gives: ["DOI", "title", "creators", "abstractNote", "date"], fits: () => true, unknownOnly: true,
			async ask(call, [doi]) {
				const data = await call("GET", "https://api.datacite.org/dois/" + encodeURIComponent(doi));
				const a = data && data.data && data.data.attributes;
				if (!a) return [];
				const creators = (a.creators || []).map(c => c.familyName
					? { firstName: c.givenName || "", lastName: c.familyName, creatorType: "author" }
					: { lastName: c.name || "", fieldMode: 1, creatorType: "author" }).filter(c => c.lastName);
				const abstract = (a.descriptions || []).find(d => d.descriptionType === "Abstract");
				return [{ doi: lower(a.doi), title: ((a.titles || [])[0] || {}).title || "", year: a.publicationYear || 0, creators,
					surname: creators.length ? creators[0].lastName : "",
					fields: { abstractNote: clean(abstract && abstract.description), date: a.publicationYear ? String(a.publicationYear) : "" } }];
			} },
		openaire: { label: "OpenAIRE", batch: 50, gives: ["abstractNote"], fits: d => !/,/.test(d),
			async ask(call, dois) {
				const data = await call("GET", "https://api.openaire.eu/search/publications?format=json&size=200&doi=" + dois.map(encodeURIComponent).join(","));
				return list(data.response && data.response.results && data.response.results.result).flatMap(e => {
					const m = e.metadata && e.metadata["oaf:entity"] && e.metadata["oaf:entity"]["oaf:result"];
					if (!m) return [];
					const title = String((list(m.title)[0] || {}).$ || "");
					const abstractNote = list(m.description).map(d => whole(clean(String(d.$ || "")))).sort((a, b) => b.length - a.length)[0] || "";
					return list(m.pid).filter(p => p["@classid"] === "doi").map(p => ({ doi: lower(p.$), title, fields: { abstractNote } }));
				});
			} },
	};
	const mail = cfg => (cfg.email ? "&mailto=" + encodeURIComponent(cfg.email) : "");
	// the first group runs side by side; the second is asked only for what is still empty. Order = preference:
	// a value from an earlier source replaces one that a later, quicker source gave first.
	const STAGES = [["crossref", "openalex", "semanticscholar", "europepmc", "openaire"], ["springer", "datacite"]];
	const enabled = cfg => STAGES.flat().filter(n => cfg.sources[n] !== false && (!SOURCES[n].key || cfg[SOURCES[n].key]));

	// Title search for an item without a DOI: OpenAlex with a key of your own (several times faster), else Crossref
	const fold = s => String(s || "").normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim();
	const TITLE_SEARCH = {
		async openalex(call, r, cfg) {
			const words = plain(r.title).replace(/[,|!:&?*"()+]/g, " ").slice(0, 250);
			const data = await call("GET", "https://api.openalex.org/works?per-page=5&select=doi,title,publication_year,authorships,type,biblio"
				+ `&filter=title.search:${encodeURIComponent(words)}&api_key=${encodeURIComponent(cfg.openalexKey)}`);
			return data.results.filter(w => w.doi).map(w => {
				const name = ((w.authorships || [])[0] || {}).author?.display_name || "";
				return { doi: lower(w.doi).split("doi.org/").pop(), title: w.title, year: w.publication_year, preprint: w.type === "preprint",
					surname: r.surname && ` ${fold(name)}`.endsWith(` ${fold(r.surname)}`) ? r.surname : name,
					fields: { volume: w.biblio?.volume || "", pages: w.biblio?.first_page || "" } };
			});
		},
		async crossref(call, r, cfg) {
			const query = encodeURIComponent(`${r.title} ${r.surname || ""}`.slice(0, 300));
			const data = await call("GET", `https://api.crossref.org/works?query.bibliographic=${query}&rows=5&select=${SELECT}${mail(cfg)}`);
			return data.message.items.map(fromCrossref);
		},
	};
	// A preprint's DOI is not the article's. Where several DOIs fit, take the one with a volume or pages
	// (Crossref calls some preprint servers "journal-article"); if that does not settle it, take none.
	function pick(record, candidates) {
		const fit = candidates.filter(c => sameWork(record, c) && !!c.preprint === !!record.preprint);
		const printed = fit.filter(c => c.fields.volume || c.fields.pages), best = printed.length ? printed : fit;
		return new Set(best.map(c => c.doi)).size === 1 ? best[0] : null;
	}

	// A web page an item links to: what visit(url) read there, cleaned like any database answer
	const fromPage = raw => ({ doi: doiOf(raw.doi), title: raw.title || "", creators: raw.creators || [], preprint: !!raw.preprint,
		fields: Object.assign({}, raw.fields, { abstractNote: whole(clean(raw.abstract)) }) });
	const PAGE_GIVES = ["DOI", "creators", "abstractNote", "publicationTitle", "date", "volume", "issue", "pages", "ISSN"];
	// not worth opening, or not a public web page
	const NO_VISIT = /^https?:\/\/([^/]*(openalex\.org|localhost|\.local)|127\.|10\.|192\.168\.|\[)|\.pdf($|\?)/i;
	const visitable = r => /^https?:\/\//i.test(r.url || "") && !NO_VISIT.test(r.url);
	// one page at a time per site; a DOI link belongs to its publisher's site
	const siteOf = r => {
		const host = r.url.split("/")[2].toLowerCase();
		return host.endsWith("doi.org") ? "doi " + (r.doi || "").split("/")[0] : host;
	};

	// records: [{key, libraryID, title, doi, url, year, surname, preprint, needsDOI, missing: [field, ...]}]
	// cfg: {email, s2key, openalexKey, springerKey, sources: {name: false to switch off}}
	// misses: what each source did not have, {"source|item|doi": [when, [fields]]}; read to skip, and added to
	async function lookup(records, request, cfg, { say = () => {}, stopped = () => false, sleep = ms => new Promise(r => setTimeout(r, ms)),
		now = () => Date.now(), misses = {}, again = false, onFound = () => {}, visit = null } = {}) {
		cfg = Object.assign({ sources: {} }, cfg);
		const gaps = { crossref: cfg.email ? 350 : 1100, openalex: 150, semanticscholar: 1100, europepmc: 250, openaire: 600, springer: 650, datacite: 250 };
		const net = client(request, { sleep, now, stopped, gaps });
		const found = new Map(), known = new Set();
		const answered = new Set(); // DOIs Crossref replied about, found or not
		const missed = (name, id, field) => !again && !!misses[`${name}|${id}`]?.[1].includes(field);
		const miss = (name, id, field) => {
			const m = misses[`${name}|${id}`] || (misses[`${name}|${id}`] = [now(), []]);
			if (!m[1].includes(field)) m[1].push(field);
		};
		// remembered per item, not per DOI: two items can share a DOI and differ in what could be matched to them
		const idOf = r => `${r.libraryID || ""}/${r.key}`, mark = r => `${idOf(r)}|${r.doi}`;
		const entry = r => found.get(r.key) || found.set(r.key, { fields: {}, sources: {} }).get(r.key);
		const has = (r, f) => (f === "creators" ? !!found.get(r.key)?.creators : !!found.get(r.key)?.fields[f]);
		const value = (c, f) => (f === "creators" ? (c.creators || []) : f === "title" ? plain(c.title) : f === "DOI" ? c.doi : (c.fields[f] || ""));
		const rank = name => (name === "web" ? 99 : STAGES.flat().indexOf(name));
		const labelOf = name => (name === "web" ? "Web page" : SOURCES[name].label);
		const set = (record, field, v, source, from) => {
			const e = entry(record);
			if (field === "creators") e.creators = v; else e.fields[field] = v;
			e.sources[field] = source;
			(e.from || (e.from = {}))[field] = from;
			onFound(record, field, v, source);
		};
		const take = (record, cand, name) => {
			for (const field of record.missing) {
				const v = value(cand, field);
				if (!v.length) continue;
				if (has(record, field)) {
					const holder = found.get(record.key).from[field];
					if (holder === "title" || rank(holder) <= rank(name)) continue;
					net.state(holder).found--;
				}
				set(record, field, v, labelOf(name), name);
				net.state(name).found++;
			}
		};
		// the answer for a DOI must be this paper. With no title to compare, author or year has to agree.
		const fits = (r, c) => r.title ? sameTitle(r.title, c.title)
			: (!!r.surname && norm(r.surname) === norm(c.surname)) || (!!r.year && r.year === c.year);

		const progress = {};
		const count = (label, done, total) => {
			if (!done && !total) return; // a source with nothing to ask is not listed
			const p = progress[label] || (progress[label] = [0, 0]);
			p[0] += done;
			p[1] += total;
			const all = Object.values(progress);
			say(Object.entries(progress).map(([l, [d, t]]) => `${l} ${d}/${t}`).join("  ·  "),
				all.reduce((n, p) => n + p[0], 0) / (all.reduce((n, p) => n + p[1], 0) || 1));
		};
		// several at a time; the source's own queue decides how many really go out together
		const each = (items, stop, work) => {
			let at = 0;
			return Promise.all([0, 1, 2].map(async () => { while (at < items.length && !stopped() && !stop()) await work(items[at++]); }));
		};

		const use = enabled(cfg);
		let skipped = 0;
		for (const r of records) {
			for (const f of r.missing) {
				const can = r.doi ? use.filter(n => !SOURCES[n].unknownOnly && SOURCES[n].gives.includes(f) && SOURCES[n].fits(r.doi)) : [];
				if (r.doi ? can.length && can.every(n => missed(n, mark(r), f)) : f === "DOI" && missed("title", idOf(r), "DOI")) skipped++;
			}
		}

		// by DOI
		const lookUp = async group => {
			const byDOI = new Map();
			for (const r of group) if (r.doi) byDOI.set(r.doi, (byDOI.get(r.doi) || []).concat(r));
			const ask = async name => {
				if (stopped() || !use.includes(name)) return;
				const source = SOURCES[name];
				// ponytail: DataCite follows what Crossref said in this run, so its own failures wait for Crossref's memory to expire
				const dois = [...byDOI.keys()].filter(d => source.fits(d) && (!source.unknownOnly || (answered.has(d) && !known.has(d)))
					&& byDOI.get(d).some(r => r.missing.some(f => source.gives.includes(f) && !has(r, f) && !missed(name, mark(r), f))));
				const batches = chunks(dois, source.batch);
				count(source.label, 0, batches.length);
				await each(batches, () => net.state(name).problem, async batch => {
					try {
						// each reply is used as it arrives, so the window can show it
						const candidates = await source.ask((...a) => net.call(name, ...a), batch, cfg);
						for (const c of candidates) {
							if (name === "crossref") known.add(c.doi);
							for (const r of byDOI.get(c.doi) || []) if (fits(r, c)) take(r, c, name);
						}
						for (const d of batch) {
							if (name === "crossref") answered.add(d);
							for (const r of byDOI.get(d)) {
								for (const f of r.missing) {
									if (source.gives.includes(f) && !candidates.some(c => c.doi === d && fits(r, c) && value(c, f).length)) miss(name, mark(r), f);
								}
							}
						}
					}
					catch (e) {
						if (!net.state(name).problem && !stopped()) net.state(name).lastError = String(e.status || e.message || e);
					}
					count(source.label, 1, 0);
				});
			};
			// the first group runs side by side; the second waits only for Crossref and OpenAlex, not for the slow ones
			const first = new Map(STAGES[0].map(name => [name, ask(name)]));
			const second = Promise.all([first.get("crossref"), first.get("openalex")]).then(() => Promise.all(STAGES[1].map(ask)));
			await Promise.all([...first.values(), second]);
		};

		// no DOI: search by title
		const searchTitles = async () => {
			// matches are looked up in groups while the search goes on, not after it
			const matched = [], lookups = [];
			let finder = cfg.openalexKey && use.includes("openalex") ? "openalex" : "crossref";
			if (!use.includes(finder)) return;
			const bare = records.filter(r => !r.doi && r.title && (r.missing.includes("DOI") || r.needsDOI) && !missed("title", idOf(r), "DOI"));
			count("Title search", 0, bare.length);
			const unusable = () => {
				if (finder === "openalex" && net.state("openalex").problem && use.includes("crossref")) finder = "crossref";
				return net.state(finder).problem;
			};
			await each(bare, unusable, async r => {
				const name = finder;
				try {
					const match = pick(r, await TITLE_SEARCH[name]((...a) => net.call(name, ...a), r, cfg));
					if (match) {
						r.doi = match.doi;
						matched.push(r);
						// it may be wanted only to look up the other fields
						if (r.missing.includes("DOI")) set(r, "DOI", match.doi, `${SOURCES[name].label} title search`, "title");
						if (name === "crossref") take(r, match, name);
					}
					else miss("title", idOf(r), "DOI");
				}
				catch (e) {
					if (!net.state(name).problem && !stopped()) net.state(name).lastError = String(e.status || e.message || e);
				}
				count("Title search", 1, 0);
				if (matched.length >= 20) lookups.push(lookUp(matched.splice(0)));
			});
			await Promise.all([...lookups, lookUp(matched)]);
		};

		// side by side: the title search is the slow part, and Stop must not cost the results already in
		await Promise.all([lookUp(records.filter(r => r.doi)), searchTitles()]);

		// last, the pages the items link to, only for what no database had. Three sites at a time.
		if (visit && !stopped()) {
			const wanted = r => r.missing.filter(f => PAGE_GIVES.includes(f) && !has(r, f) && !missed("web", idOf(r), f));
			const sites = new Map();
			for (const r of records) if (r.title && visitable(r) && wanted(r).length) sites.set(siteOf(r), (sites.get(siteOf(r)) || []).concat(r));
			const web = net.state("web");
			web.refused = 0;
			count("Web pages", 0, [...sites.values()].reduce((n, l) => n + l.length, 0));
			await each([...sites.values()], () => false, async site => {
				let refusals = 0, done = 0;
				// a site that answers three pages in a row with a bot check is left alone: we do not try to get past it
				while (done < site.length && refusals < 3 && !stopped()) {
					const r = site[done++];
					try {
						web.requests++;
						const raw = await visit(r.url);
						if (raw && raw.blocked) { refusals++; web.refused++; }
						else if (raw) {
							refusals = 0;
							const page = fromPage(raw);
							const version = page.preprint === !!r.preprint; // a preprint's DOI and date are not the article's
							const same = fits(r, page) && !(version && r.doi && page.doi && r.doi !== page.doi);
							if (same) take(version ? r : Object.assign({}, r, { missing: r.missing.filter(f => f === "abstractNote") }), page, "web");
							for (const f of wanted(r)) miss("web", idOf(r), f);
						}
					}
					catch (e) { web.lastError = String(e.message || e); }
					count("Web pages", 1, 0);
					if (done < site.length) await sleep(2000);
				}
				web.skippedPages = (web.skippedPages || 0) + (stopped() ? 0 : site.length - done);
				count("Web pages", site.length - done, 0);
			});
		}

		const status = Object.fromEntries(Object.entries(net.status).map(([n, s]) => [labelOf(n), s]));
		return { found, status, skipped };
	}

	// abstracts found on 3 or more different titles are not abstracts of any of them
	const textKey = s => norm(s).slice(0, 400);
	function repeated(items) { // [{key, title, abstract}] -> Map text -> keys
		const groups = new Map();
		for (const i of items) {
			if (!i.abstract) continue;
			const k = textKey(i.abstract);
			if (!groups.has(k)) groups.set(k, { keys: [], titles: new Set() });
			groups.get(k).keys.push(i.key);
			groups.get(k).titles.add(norm(i.title));
		}
		return new Map([...groups].filter(([, g]) => g.titles.size >= 3).map(([k, g]) => [k, g.keys]));
	}

	// never write one abstract to two different papers, or a text already repeated in the library
	function guard(found, records, bad, refused = []) { // refused: gets the keys of the items left without
		const titles = new Map(records.map(r => [r.key, norm(r.title) || r.key])), seen = new Map();
		for (const [key, e] of found) {
			if (!e.fields.abstractNote) continue;
			const k = textKey(e.fields.abstractNote);
			seen.set(k, (seen.get(k) || new Set()).add(titles.get(key)));
		}
		let blocked = 0;
		for (const [key, e] of found) {
			const text = e.fields.abstractNote;
			if (text && (seen.get(textKey(text)).size > 1 || bad.has(textKey(text)))) { delete e.fields.abstractNote; blocked++; refused.push(key); }
		}
		return blocked;
	}

	// for writing with no preview: an abstract that already sits on a differently titled item goes to no other
	const claims = items => new Map(items.filter(i => i.abstract).map(i => [textKey(i.abstract), norm(i.title)]));
	function unclaimed(rows, owners) {
		return rows.filter(row => {
			if (row.field !== "abstractNote") return true;
			const key = textKey(row.value), title = norm(row.item);
			if (owners.has(key) && owners.get(key) !== title) return false;
			owners.set(key, title);
			return true;
		});
	}

	const csv = rows => rows.map(r => r.map(v => {
		let s = String(v ?? "");
		if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // keep a spreadsheet from running it as a formula
		return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
	}).join(",")).join("\n") + "\n";

	// fields, other than the ones we meant to change, that differ after saving
	function damaged(before, after, changed) {
		const ours = new Set([...changed, "tags", "version", "dateModified"]);
		// Zotero may move "PMID: 1" style lines out of Extra into their own fields: same value, not damage
		const kept = String(after.extra || "").split("\n");
		const moved = String(before.extra || "").split("\n").filter(l => l && !kept.includes(l)).map(l => l.split(": "));
		if (moved.length && moved.every(([k, v]) => v && after[k] === v)) ["extra", ...moved.map(m => m[0])].forEach(k => ours.add(k));
		return [...new Set([...Object.keys(before), ...Object.keys(after)])]
			.filter(k => !ours.has(k) && JSON.stringify(before[k] ?? "") !== JSON.stringify(after[k] ?? ""));
	}

	return { visitable, clean, doiOf, sameTitle, sameWork, fromCrossref, abstractFromText, lookup, enabled, repeated, guard, claims, unclaimed, csv, damaged, SOURCES };
})();

if (typeof module !== "undefined") module.exports = FM;
