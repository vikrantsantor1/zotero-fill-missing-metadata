// node test.js          matching, safety rules and the lookup engine with stand-in databases (no network)
// node test.js live     also ask the real databases about a few published DOIs (no keys needed)
const assert = require("assert");
const FM = require("./src/core.js");

const long = "This study examines " + "how women run enterprises in rural India. ".repeat(6).trim();

// text cleaning and matching
assert.strictEqual(FM.clean(`<jats:title>Abstract</jats:title><jats:p>${long}</jats:p>`), long);
for (const bad of ["[No abstract available]", "short", `•${long}•${long}`, "JSTOR is a not-for-profit service. " + long]) assert.strictEqual(FM.clean(bad), "", bad.slice(0, 30));
assert(FM.sameTitle("Women <i>entrepreneurs</i> in India", "Women Entrepreneurs in India"));
assert(!FM.sameTitle("Women entrepreneurs in India", "Book review: Venture capital"));
assert.strictEqual(FM.doiOf("DOI: 10.1234/AB.c."), "10.1234/ab.c");
const work = { title: "Women entrepreneurs and household control of enterprise", surname: "Roy", year: 2020 };
assert(FM.sameWork(work, { ...work, year: 2021 }));
assert(!FM.sameWork(work, { ...work, surname: "Sen" }) && !FM.sameWork(work, { ...work, year: 2012 }));
assert.deepStrictEqual(FM.damaged({ title: "t", abstractNote: "" }, { title: "t", abstractNote: "x" }, ["abstractNote"]), []);
assert.deepStrictEqual(FM.damaged({ title: "t" }, { abstractNote: "x" }, ["abstractNote"]), ["title"]);

// abstract from a PDF's text
const printed = "We study succession in family firms. " + "Villages differ in how heirs are chosen and why. ".repeat(8).trim();
const pdfText = `Family firms and succession planning in villages\nA. Das\nAbstract ${printed}\nKeywords family firms\n1 Introduction\nBody text.`;
const pdfTitle = "Family firms and succession planning in villages";
assert.strictEqual(FM.abstractFromText(pdfText, pdfTitle), printed);
assert.strictEqual(FM.abstractFromText(pdfText, "A completely different paper about venture capital"), "");
assert.strictEqual(FM.abstractFromText(pdfText.replace("why.\nKeywords", "why. A. Das e-mail: a@uni.edu\nKeywords"), pdfTitle), "");

// one abstract is never written to different papers
const records = [1, 2, 3].map(n => ({ key: "K" + n, title: `Distinct title number ${n}` }));
const both = new Map([["K1", { fields: { abstractNote: long } }], ["K2", { fields: { abstractNote: long, volume: "2" } }]]);
const refused = [];
assert.strictEqual(FM.guard(both, records, new Map(), refused), 2);
assert.deepStrictEqual(refused, ["K1", "K2"]); // remembered, so that the background does not ask for them again
assert.deepStrictEqual(both.get("K2").fields, { volume: "2" });
assert.strictEqual(FM.guard(new Map([["K3", { fields: { abstractNote: long } }]]), records,
	FM.repeated(records.map(r => ({ key: r.key, title: r.title, abstract: long })))), 1);
assert.strictEqual(FM.repeated([{ key: "a", title: "Same", abstract: long }, { key: "b", title: "Same", abstract: long }, { key: "c", title: "Same", abstract: long }]).size, 0);
assert.strictEqual(FM.csv([["=1+1", 'a "b"', "x,y"]]), `'=1+1,"a ""b""","x,y"\n`);

// the engine, with a pretend clock and pretend databases
function pretend(answers) {
	let time = 0;
	const calls = [];
	return {
		calls,
		now: () => time,
		sleep: async ms => { time += ms; },
		request: async (method, url, body, headers) => {
			const host = new URL(url).host;
			calls.push({ host, url, time, headers });
			const out = answers(host, url, calls.filter(c => c.host === host).length);
			if (out && out.status) throw out;
			return { data: out, header: () => null };
		},
	};
}
const empty = host => ({
	"api.crossref.org": { message: { items: [] } }, "api.openalex.org": { results: [] },
	"api.semanticscholar.org": [], "www.ebi.ac.uk": { resultList: { result: [] } },
	"api.springernature.com": { records: [] }, "api.datacite.org": {}, "api.openaire.eu": { response: { results: null } },
})[host];
const record = (doi, title, missing = ["abstractNote", "volume"]) => ({ key: doi, doi, title, missing, year: 2020, surname: "Roy" });
const T = "Women entrepreneurs and household control of enterprise";

async function engine() {
	// each source fills what it knows; a wrong title is refused; keys decide who is asked
	let p = pretend((host, url) => {
		if (host === "api.crossref.org") return { message: { items: [{ DOI: "10.1007/a", title: [T], volume: "7" }, { DOI: "10.1234/b", title: ["Some other paper entirely"], volume: "9" }] } };
		if (host === "api.springernature.com") return { records: [{ doi: "10.1007/a", title: T, abstract: { h1: "Abstract", p: long } }] };
		return empty(host);
	});
	let r = await FM.lookup([record("10.1007/a", T), record("10.1234/b", T)], p.request, { springerKey: "k", email: "" }, p);
	assert.deepStrictEqual(r.found.get("10.1007/a").fields, { volume: "7", abstractNote: long });
	assert.strictEqual(r.found.get("10.1007/a").sources.abstractNote, "Springer Nature");
	assert(!r.found.has("10.1234/b"), "a different title must not be accepted");
	assert(!p.calls.some(c => c.host === "api.semanticscholar.org"), "no key, no Semantic Scholar");
	assert.strictEqual(p.calls.filter(c => c.host === "api.springernature.com").length, 1, "Springer only for Springer DOIs");

	// keys travel only to their own source; the e-mail only to Crossref
	p = pretend(empty);
	await FM.lookup([record("10.1007/a", T)], p.request, { email: "me@example.org", s2key: "S2", openalexKey: "OA", springerKey: "SP" }, p);
	for (const c of p.calls) {
		assert.strictEqual(c.url.includes("example.org"), c.host === "api.crossref.org", c.host);
		assert.strictEqual(c.url.includes("=OA"), c.host === "api.openalex.org", c.host);
		assert.strictEqual(c.url.includes("=SP"), c.host === "api.springernature.com", c.host);
		assert.strictEqual(c.headers?.["x-api-key"] === "S2", c.host === "api.semanticscholar.org", c.host);
	}

	// Crossref's pace is respected, and a "too many requests" is waited out
	p = pretend((host, url, n) => (host === "api.crossref.org" && n === 1 ? { status: 429, retryAfter: "5" } : empty(host)));
	const many = Array.from({ length: 120 }, (_, i) => record("10.1234/x" + i, T));
	r = await FM.lookup(many, p.request, {}, p);
	const times = p.calls.filter(c => c.host === "api.crossref.org").map(c => c.time);
	assert(times.every((t, i) => !i || t - times[i - 1] >= 1000), times.join(" "));
	assert(times[1] - times[0] >= 5000);
	assert.strictEqual(r.status.Crossref.problem, "");

	// slow replies: the next request still waits a full gap after the last one ended
	p = pretend(empty);
	const quick = p.request, ends = [];
	p.request = async (...a) => { await p.sleep(3000); const x = await quick(...a); ends.push({ host: new URL(a[1]).host, start: p.now() - 3000, end: p.now() }); return x; };
	await FM.lookup([1, 2, 3].map(n => ({ key: "s" + n, doi: "", title: T, surname: "Roy", year: 2020, missing: ["DOI"] })), p.request, {}, p);
	const slow = ends.filter(c => c.host === "api.crossref.org");
	assert(slow.every((c, i) => !i || c.start - slow[i - 1].end >= 1000), JSON.stringify(slow));

	// a rejected key is reported and nothing is remembered as "not found"
	p = pretend(host => (host === "api.openalex.org" ? { status: 401 } : empty(host)));
	let misses = {};
	r = await FM.lookup([record("10.1234/a", T)], p.request, { openalexKey: "bad" }, { ...p, misses });
	assert(/key rejected/.test(r.status.OpenAlex.problem));
	assert.deepStrictEqual(Object.keys(misses).map(k => k.split("|")[0]).filter(n => n === "openalex" || n === "crossref"), ["crossref"], "only sources that replied are remembered");

	// a source that is down is dropped after a few tries, the others carry on
	p = pretend(host => (host === "api.openalex.org" ? { status: 503 } : empty(host)));
	r = await FM.lookup(Array.from({ length: 600 }, (_, i) => record("10.1234/y" + i, T)), p.request, {}, p);
	assert(p.calls.filter(c => c.host === "api.openalex.org").length <= 9);
	assert(/not answering/.test(r.status.OpenAlex.problem));
	// DataCite is only for DOIs Crossref replied about and did not have
	p = pretend(host => (host === "api.crossref.org" ? { status: 503 } : empty(host)));
	await FM.lookup([record("10.1234/a", T)], p.request, {}, p);
	assert(!p.calls.some(c => c.host === "api.datacite.org"));

	// title search for a missing DOI is strict; a missing title needs author or year to agree
	p = pretend((host, url) => {
		if (host !== "api.crossref.org") return empty(host);
		return { message: { items: [{ DOI: "10.1234/found", title: [T], author: [{ family: "Roy" }], issued: { "date-parts": [[2020]] } }] } };
	});
	r = await FM.lookup([{ key: "n", doi: "", title: T, surname: "Roy", year: 2020, missing: ["DOI"] },
		{ key: "m", doi: "", title: T, surname: "Sen", year: 2020, missing: ["DOI"] },
		{ key: "t", doi: "10.1234/found", title: "", surname: "Roy", year: 0, missing: ["title"] },
		{ key: "u", doi: "10.1234/found", title: "", surname: "", year: 1999, missing: ["title"] }], p.request, {}, p);
	assert.strictEqual(r.found.get("n").fields.DOI, "10.1234/found");
	assert(!r.found.has("m") && !r.found.has("u"));
	assert.strictEqual(r.found.get("t").fields.title, T);

	// a preprint's DOI is not given to a journal article, and the other way round
	const hit = (doi, type) => ({ DOI: doi, type, title: [T], author: [{ family: "Roy" }], issued: { "date-parts": [[2020]] } });
	p = pretend(host => (host === "api.crossref.org" ? { message: { items: [hit("10.1234/pre", "posted-content"), hit("10.1234/art", "journal-article")] } } : empty(host)));
	r = await FM.lookup([false, true].map(preprint => ({ key: String(preprint), preprint, doi: "", title: T, surname: "Roy", year: 2020, missing: ["DOI"] })), p.request, {}, p);
	assert.deepStrictEqual(["false", "true"].map(k => r.found.get(k).fields.DOI), ["10.1234/art", "10.1234/pre"]);

	// two DOIs fit: the one with a volume wins; with nothing to tell them apart, neither is used
	const roy = key => ({ key, doi: "", title: T, surname: "Roy", year: 2020, missing: ["DOI"] });
	for (const [items, want] of [[[hit("10.1234/v1", "journal-article"), { ...hit("10.1234/v2", "journal-article"), volume: "3" }], "10.1234/v2"],
		[[hit("10.1234/v1", "journal-article"), hit("10.1234/v2", "journal-article")], undefined]]) {
		p = pretend(host => (host === "api.crossref.org" ? { message: { items } } : empty(host)));
		r = await FM.lookup([roy("k")], p.request, {}, p);
		assert.strictEqual(r.found.get("k")?.fields.DOI, want);
	}

	// Stop during the title search keeps what was already looked up by DOI
	const answer = (host, url) => {
		if (host === "api.openalex.org") return { results: [{ doi: "https://doi.org/10.1234/has", title: T, abstract_inverted_index: Object.fromEntries(long.split(" ").map((w, i) => [w + " ".repeat(0), [i]]).reduce((m, [w, i]) => m.set(w, (m.get(w) || []).concat(i)), new Map())) }] };
		if (host === "api.crossref.org" && url.includes("query.bibliographic")) return { message: { items: [{ ...hit("10.1234/new", "journal-article"), abstract: long + " Second paper." }] } };
		return empty(host);
	};
	p = pretend(answer);
	r = await FM.lookup([record("10.1234/has", T), roy("s1"), roy("s2"), roy("s3")], p.request, {},
		{ ...p, stopped: () => p.calls.filter(c => c.url.includes("query.bibliographic")).length >= 1 });
	assert.strictEqual(r.found.get("10.1234/has").fields.abstractNote, long);
	assert.strictEqual(p.calls.filter(c => c.url.includes("query.bibliographic")).length, 1);

	// only "Abstract" ticked: an item without a DOI is still searched for, and its DOI is not written
	p = pretend(answer);
	r = await FM.lookup([{ ...roy("only"), missing: ["abstractNote"], needsDOI: true }], p.request, {}, p);
	assert.deepStrictEqual(r.found.get("only").fields, { abstractNote: long + " Second paper." });

	// a DOI that sits in Extra or the URL is filled in only when the reply has the item's title
	p = pretend(host => (host === "api.crossref.org" ? { message: { items: [hit("10.1234/url", "journal-article")] } } : empty(host)));
	r = await FM.lookup([record("10.1234/url", T, ["DOI"]), { ...record("10.1234/url", "Another paper altogether", ["DOI"]), key: "other" }], p.request, {}, p);
	assert.strictEqual(r.found.get("10.1234/url").fields.DOI, "10.1234/url");
	assert(!r.found.has("other"));

	// one source failing does not make the others be asked again
	misses = {};
	const flaky = down => (host => (host === "www.ebi.ac.uk" && down ? { status: 503 } : empty(host)));
	p = pretend(flaky(true));
	await FM.lookup([record("10.1234/a", T)], p.request, {}, { ...p, misses });
	p = pretend(flaky(false));
	r = await FM.lookup([record("10.1234/a", T)], p.request, {}, { ...p, misses });
	assert.deepStrictEqual([...new Set(p.calls.map(c => c.host))], ["www.ebi.ac.uk"]);
	// and once all have answered nothing is asked, the count says so, "ask again" asks, a new source is asked
	p = pretend(empty);
	r = await FM.lookup([record("10.1234/a", T)], p.request, {}, { ...p, misses });
	assert.strictEqual(p.calls.length, 0);
	assert.strictEqual(r.skipped, 2);
	await FM.lookup([record("10.1234/a", T)], p.request, {}, { ...p, misses, again: true });
	assert(p.calls.length > 1);
	p = pretend(empty);
	await FM.lookup([record("10.1234/a", T)], p.request, { s2key: "S2" }, { ...p, misses });
	assert.deepStrictEqual(p.calls.map(c => c.host), ["api.semanticscholar.org"]);

	// one item's "not there" does not hide the value from another item with the same DOI
	misses = {};
	p = pretend((host, url) => (host === "api.openalex.org" ? { results: [{ doi: "https://doi.org/10.1234/two", title: T, biblio: { volume: "4" } }] } : empty(host)));
	await FM.lookup([{ key: "untitled", doi: "10.1234/two", title: "", surname: "Roy", year: 0, missing: ["volume"] }], p.request, {}, { ...p, misses });
	r = await FM.lookup([{ key: "titled", doi: "10.1234/two", title: T, surname: "Roy", year: 0, missing: ["volume"] }], p.request, {}, { ...p, misses });
	assert.strictEqual(r.found.get("titled").fields.volume, "4");

	// "too many requests" slows Crossref down; it is not dropped, and the title search goes on
	p = pretend((host, url, n) => (host === "api.crossref.org" && n % 3 !== 0 ? { status: 429 } : empty(host)));
	r = await FM.lookup(Array.from({ length: 6 }, (_, i) => ({ ...roy("q" + i), title: T + " " + i })), p.request, {}, p);
	assert.strictEqual(r.status.Crossref.problem, "");
	assert.strictEqual(p.calls.filter(c => c.url.includes("query.bibliographic")).length, 18);
	// only a long wait ends it
	p = pretend(host => (host === "api.crossref.org" ? { status: 429, retryAfter: "3600" } : empty(host)));
	r = await FM.lookup([roy("q")], p.request, {}, p);
	assert(/limit is reached/.test(r.status.Crossref.problem));
	assert.strictEqual(p.calls.length, 1);

	// as many at once as the source says, and one at a time otherwise
	for (const [header, most] of [["3", 3], [null, 1]]) {
		let running = 0, peak = 0;
		const request = async url => {
			peak = Math.max(peak, ++running);
			await new Promise(res => setTimeout(res, 5));
			running--;
			return { data: { message: { items: [] } }, header: n => (n === "x-concurrency-limit" ? header : null) };
		};
		await FM.lookup(Array.from({ length: 400 }, (_, i) => record("10.1234/c" + i, T)), request,
			{ sources: { openalex: false, europepmc: false, openaire: false, datacite: false } }, { sleep: () => new Promise(res => setTimeout(res, 1)), now: () => performance.now() * 1000 });
		assert.strictEqual(peak, most);
	}

	// a title is searched in OpenAlex when there is a key, and a miss is remembered
	misses = {};
	p = pretend(host => (host === "api.openalex.org" ? { results: [{ doi: "https://doi.org/10.1234/oa", title: T, publication_year: 2020, authorships: [{ author: { display_name: "Anita de Roy" } }] }] } : empty(host)));
	r = await FM.lookup([{ ...roy("k1"), surname: "de Roy" }, roy("k2"), { ...roy("k3"), surname: "Oy" }], p.request, { openalexKey: "OA" }, { ...p, misses });
	assert.strictEqual(r.found.get("k1").fields.DOI, "10.1234/oa");
	assert.strictEqual(r.found.get("k2").fields.DOI, "10.1234/oa");
	assert(!r.found.has("k3") && misses["title|/k3"]);
	assert(!p.calls.some(c => c.url.includes("query.bibliographic")));

	// Semantic Scholar gets at most 100 at a time
	let sizes = [];
	await FM.lookup(Array.from({ length: 250 }, (_, i) => record("10.1234/z" + i, T)), async (m, url, body) => {
		if (url.includes("semanticscholar")) sizes.push(JSON.parse(body).ids.length);
		return { data: url.includes("semanticscholar") ? [] : empty(new URL(url).host), header: () => null };
	}, { s2key: "k" }, p);
	assert.deepStrictEqual(sizes, [100, 100, 50]);

	// OpenAIRE: only a whole abstract is used
	const aire = text => ({ response: { results: { result: [{ metadata: { "oaf:entity": { "oaf:result": { title: { $: T }, pid: { "@classid": "doi", $: "10.1234/A" }, description: { $: text } } } } }] } } });
	const full = long + " It closes with what the findings mean for policy.";
	for (const [text, want] of [[full, full], [long.slice(0, 260) + "...", undefined], [long + " and then it", undefined],
		[full + " Academy of Management Journal 2009, Vol. 52, No. 6, 1088–1100.", undefined]]) {
		p = pretend(host => (host === "api.openaire.eu" ? aire(text) : empty(host)));
		r = await FM.lookup([record("10.1234/a", T)], p.request, {}, p);
		assert.strictEqual(r.found.get("10.1234/a")?.fields.abstractNote, want, text.slice(-60));
	}

	// values are reported as each reply arrives; a preferred source's later answer replaces an earlier one
	const aireReply = doi => ({ response: { results: { result: [{ metadata: { "oaf:entity": { "oaf:result": {
		title: { $: T }, pid: { "@classid": "doi", $: doi }, description: { $: long } } } } }] } } });
	const better = long.replace("This study", "This paper");
	const seen = [];
	const slowOpenAlex = async (method, url) => {
		const host = new URL(url).host;
		if (host === "api.openalex.org") {
			await new Promise(res => setTimeout(res, 30));
			assert.strictEqual(seen.length, 1, "OpenAIRE's value is shown before OpenAlex has answered");
			const index = {};
			better.split(" ").forEach((w, i) => (index[w] = index[w] || []).push(i));
			return { data: { results: [{ doi: "https://doi.org/10.1234/a", title: T, abstract_inverted_index: index }] }, header: () => null };
		}
		return { data: host === "api.openaire.eu" ? aireReply("10.1234/a") : empty(host), header: () => null };
	};
	r = await FM.lookup([record("10.1234/a", T, ["abstractNote"])], slowOpenAlex, {}, { onFound: (rec, f, v, s) => seen.push([rec.key, f, v, s]) });
	assert.deepStrictEqual(seen, [["10.1234/a", "abstractNote", long, "OpenAIRE"], ["10.1234/a", "abstractNote", better, "OpenAlex"]]);
	assert.strictEqual(r.found.get("10.1234/a").fields.abstractNote, better);
	assert.deepStrictEqual([r.status.OpenAlex.found, r.status.OpenAIRE.found], [1, 0]);

	// OpenAIRE text that is not an abstract is refused
	for (const bad of ["markets. " + long, "The definitive version is available at onlinelibrary.wiley.com. " + long, "An introduction to the journal is presented. " + long, "An introduction is presented in which the editor discusses the team. " + long]) {
		p = pretend(host => (host === "api.openaire.eu" ? { response: { results: { result: [{ metadata: { "oaf:entity": { "oaf:result": {
			title: { $: T }, pid: { "@classid": "doi", $: "10.1234/a" }, description: { $: bad } } } } }] } } } : empty(host)));
		r = await FM.lookup([record("10.1234/a", T, ["abstractNote"])], p.request, {}, p);
		assert(!r.found.has("10.1234/a"), bad.slice(0, 30));
	}

	// a cut-off text is refused whoever sends it
	assert.strictEqual(FM.clean(long + " and then…"), "");
	assert.strictEqual(FM.clean(long + " and then..."), "");

	// Springer does not wait for Semantic Scholar's slow answer
	const order = [];
	await FM.lookup([record("10.1007/a", T, ["abstractNote"])], async (method, url) => {
		const host = new URL(url).host;
		if (host === "api.semanticscholar.org") { await new Promise(res => setTimeout(res, 40)); order.push("s2 answered"); }
		if (host === "api.springernature.com") order.push("springer asked");
		return { data: empty(host), header: () => null };
	}, { s2key: "S", springerKey: "K" });
	assert.deepStrictEqual(order, ["springer asked", "s2 answered"]);

	// title matches are looked up while the title search is still running
	p = pretend((host, url) => {
		const q = new URL(url).searchParams.get("query.bibliographic");
		if (!q) return empty(host);
		const n = Number(q.match(/number (\d+)/)[1]);
		return { message: { items: [{ DOI: "10.1234/t" + n, title: [`${T} number ${n}`], author: [{ family: "Roy" }], issued: { "date-parts": [[2020]] }, volume: "1" }] } };
	});
	await FM.lookup(Array.from({ length: 45 }, (_, n) => ({ ...record("", `${T} number ${n}`, ["DOI", "abstractNote"]), key: "t" + n })), p.request, {}, p);
	const searches = p.calls.map((c, i) => (c.url.includes("query.bibliographic") ? i : -1)).filter(i => i >= 0);
	assert.strictEqual(searches.length, 45);
	assert(p.calls.findIndex(c => c.url.includes("filter=doi:")) < searches.at(-1), "a DOI lookup starts before the last title search");

	// linked web pages: only for what no database had; wrong papers refused; a site with bot checks is left alone
	const visits = [], remembered = {};
	const pageOf = (title, extra = {}) => ({ title, abstract: long, fields: { volume: "99", issue: "4" }, ...extra });
	const linked = (key, url, title = T, missing = ["abstractNote", "volume", "issue"]) => ({ ...record("", title, missing), key, url });
	const linkedRecords = [
		linked("good", "https://repo.example.org/1"), linked("wrong", "https://repo.example.org/2"),
		linked("teaser", "https://repo.example.org/3"),
		...[1, 2, 3, 4, 5].map(n => linked("shut" + n, "https://walled.example.com/" + n)),
		linked("openalex", "https://openalex.org/W1"), linked("local", "http://localhost:23119/x"), linked("pdf", "https://a.example.org/x.pdf"),
		{ ...linked("known", "https://repo.example.org/4", T, ["volume"]), doi: "10.1234/k" },
	];
	p = pretend(host => (host === "api.crossref.org" ? { message: { items: [{ DOI: "10.1234/k", title: [T], volume: "7" }] } } : empty(host)));
	r = await FM.lookup(linkedRecords, p.request, { sources: { openalex: false } }, { ...p, misses: remembered, visit: async url => {
		visits.push(url);
		if (url.includes("walled")) return { blocked: true };
		if (url.endsWith("/2")) return pageOf("A completely different paper about venture capital");
		if (url.endsWith("/3")) return pageOf(T, { abstract: "Click on the article title to read more.", fields: {} });
		return pageOf(T);
	} });
	assert.deepStrictEqual(r.found.get("good").fields, { abstractNote: long, volume: "99", issue: "4" });
	assert.strictEqual(r.found.get("good").sources.abstractNote, "Web page");
	assert(!r.found.has("wrong") && !r.found.has("teaser"));
	assert.strictEqual(r.found.get("known").fields.volume, "7", "the database already had it");
	assert.strictEqual(visits.filter(u => u.includes("walled")).length, 3, "three bot checks, then the site is left alone");
	assert.strictEqual(visits.length, 6, visits.join(" "));
	assert.deepStrictEqual([r.status["Web page"].refused, r.status["Web page"].skippedPages], [3, 2]);
	assert(remembered["web|/teaser"] && !remembered["web|/shut1"], "a refused page is tried again next time");
	r = await FM.lookup([linked("article", "https://arxiv.org/abs/1", T, ["abstractNote", "DOI", "date"])], p.request, {}, { ...p,
		sources: {}, visit: async () => pageOf(T, { preprint: true, doi: "10.48550/arxiv.1", fields: { date: "2023" } }) });
	assert.deepStrictEqual(r.found.get("article").fields, { abstractNote: long }, "from a preprint page, an article gets the abstract only");
	assert(!FM.visitable({ url: "file:///etc/passwd" }) && !FM.visitable({ url: "http://192.168.0.1/" }));

	// switched-off sources are not asked; Stop stops
	p = pretend(empty);
	await FM.lookup([record("10.1234/a", T)], p.request, { sources: { crossref: false, openalex: false, europepmc: false, openaire: false, datacite: false } }, p);
	assert.strictEqual(p.calls.length, 0);
	await FM.lookup([record("10.1234/a", T)], p.request, {}, { ...p, stopped: () => true });
	assert.strictEqual(p.calls.length, 0);
}

// writing with no preview: a text the library already holds under another title is left out, also across rounds
{
	const text = "A study of rural enterprise promotion and the women who run these firms. ".repeat(5);
	const owners = FM.claims([{ title: "The first paper", abstract: text }, { title: "No abstract", abstract: "" }]);
	const rows = [{ field: "abstractNote", value: text, item: "Another paper entirely" }, { field: "abstractNote", value: text, item: "The First Paper" },
		{ field: "volume", value: "4", item: "Another paper entirely" }, { field: "abstractNote", value: "New. " + text, item: "Second paper" }];
	assert.deepStrictEqual(FM.unclaimed(rows, owners).map(r => r.item), ["The First Paper", "Another paper entirely", "Second paper"]);
	assert.strictEqual(FM.unclaimed([{ field: "abstractNote", value: "New. " + text, item: "Third paper" }], owners).length, 0);
}

async function live() {
	const request = async (method, url, body, headers) => {
		const x = await fetch(url, { method, body, headers });
		if (!x.ok) throw { status: x.status, retryAfter: x.headers.get("retry-after") };
		return { data: await x.json(), header: n => x.headers.get(n) };
	};
	// published open-access and small-business DOIs
	const dois = [["10.1371/journal.pone.0000308", "Sharing Detailed Research Data Is Associated with Increased Citation Rate"],
		["10.1007/s11187-017-9867-5", ""], ["10.1002/sej.1401", ""], ["10.5281/zenodo.3678325", ""]];
	const records = dois.map(([doi, title]) => ({ key: doi, doi, title, surname: "", year: 0, missing: ["abstractNote", "volume", "publicationTitle"] }));
	for (const r of records.filter(r => !r.title)) {
		const x = await (await fetch(`https://api.crossref.org/works/${encodeURIComponent(r.doi)}`)).json().catch(() => null);
		r.title = x?.message?.title?.[0] || "Open Science and data";
		await new Promise(res => setTimeout(res, 1200));
	}
	const { found, status } = await FM.lookup(records, request, {});
	for (const r of records) console.log(r.doi, "->", Object.entries(found.get(r.key)?.sources || {}).map(([f, s]) => `${f} (${s})`).join(", ") || "nothing");
	console.log(status);
}

engine().then(() => console.log("ok")).then(() => process.argv[2] === "live" && live()).catch(e => { console.error(e); process.exit(1); });
