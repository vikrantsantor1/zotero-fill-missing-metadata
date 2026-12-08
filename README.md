# Fill Missing Metadata for Zotero

A Zotero plugin that shows what your library is missing, looks it up in open databases and in your
own PDFs, and fills **empty fields only**. You see every value before it is written, unless you
switch on background filling.

For **Zotero 10**. Tested on macOS; not yet tested on Windows or Linux. Free and open source (MIT).
An independent project, not made or endorsed by the Zotero team.

![The plugin window: counts of missing fields and the values found, each with its source](docs/window.png)

**Contents:** [Install](#install) · [Quick start](#quick-start) · [Your own keys](#your-own-keys) ·
[Background filling](#background-filling) · [Full text](#full-text) · [Undo and tags](#undo-and-tags) ·
[Privacy](#privacy) · [Troubleshooting](#troubleshooting) · [What to expect](#what-to-expect)

## Install

1. Download `fill-missing-metadata-<version>.xpi` from the [latest release](../../releases/latest).
   In Firefox, right-click the file and choose *Save Link As*, or Firefox will try to install it itself.
2. In Zotero, open **Tools → Plugins** and drag the file into that window.
3. Open it from **Tools → Fill Missing Metadata…**, or right-click items or a collection.

Zotero checks the releases page for updates. To update by hand, drag the new file over the old one;
do not remove the plugin first.

It is a good habit to back up your Zotero data folder (Settings → Advanced → Files and Folders →
Show Data Directory) before any tool changes many items.

## Quick start

It works without any key. Your own keys let it find more, and faster.

1. Open the window and choose what to **look at**: the whole library, the collection or saved search
   you have open, or the selected items. Try a few selected items first.
2. The table shows how many items lack each field, and how many of those can be looked up.
   Counting uses no network.
3. Tick the fields you want and press **Find missing values**. Values appear as the sources answer.
4. Untick anything you do not want, then press **Write ticked values**.
5. Changed your mind? Press **Undo last run**.

## Your own keys

**The plugin ships with no keys and no e-mail address.** Everyone brings their own. All are optional.

Enter them in Zotero under **Settings → Fill Missing Metadata**, then press **Test sources** to see
which sources answer and whether your keys are accepted.

![The settings page, with empty fields for an e-mail address and three API keys](docs/settings.png)

| What | Why add it | How to get it |
|---|---|---|
| **E-mail address** | Crossref allows faster requests. Sent to Crossref only. | Use your own address; no sign-up. |
| **OpenAlex key** | Without it you share a small daily allowance. Needed to find DOIs by title through OpenAlex. | Free account at [openalex.org](https://openalex.org/signup), then [Settings → API key](https://openalex.org/settings/api-key). |
| **Semantic Scholar key** | Without it Semantic Scholar is skipped. | [Request an API key](https://www.semanticscholar.org/product/api) (free). |
| **Springer Nature key** (Meta API) | Without it Springer is skipped. Gives abstracts of Springer DOIs. | Register at the [Springer Nature developer portal](https://dev.springernature.com/) (free plan). |

Each provider sets its own limits and terms; see their pages.

Keys are stored as **plain text** in Zotero's settings file (`prefs.js`) on your computer. Do not
share that file or your profile folder.

## Sources

Switch any of them off in the settings.

| Source | Needs a key | Gives |
|---|---|---|
| Your own PDFs | no | abstracts |
| [Crossref](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) | no | DOIs (by title), most fields |
| [OpenAlex](https://help.openalex.org/) | optional | abstracts, volume, issue, pages, DOIs |
| [Semantic Scholar](https://www.semanticscholar.org/product/api) | yes | abstracts |
| [OpenAIRE](https://graph.openaire.eu/docs/apis/search-api/) | no | abstracts held by institutional repositories |
| [Europe PMC](https://europepmc.org/RestfulWebService) | no; **off by default** (medicine and biology, slow) | abstracts |
| [Springer Nature](https://dev.springernature.com/) | yes | abstracts of Springer DOIs |
| [DataCite](https://support.datacite.org/docs/api) | no | DOIs Crossref does not have |

## The window

- **Fields.** Abstract, DOI, title, authors, journal, date, volume, issue, pages and ISSN.
- **Save report…** saves the counts as CSV. **Save list…** saves the values found.
- **Also read the linked web pages** (slow). For what no database had, the item's URL is opened in
  Zotero's hidden browser and read with Zotero's translators and the page's metadata. One page at a
  time per site. From a preprint page, a published item gets the abstract only. A page that shows a
  bot check is left alone, and after three in a row so is the site.
- **Ask again about values not found last time.** What a source did not have is otherwise remembered
  for 30 days.
- A **warning** appears when the same abstract sits on three or more different titles, a sign that it
  is wrong. You can tag those items to check them.

## Background filling

Off by default. Tick **Keep filling in the background** and confirm.

- While Zotero is open and the computer is awake, it works through **My Library** (not group libraries).
- Empty fields are filled **without a preview**, and free open-access PDFs are downloaded and attached.
- **Pause** holds it, also across a restart. **Stop** ends it. What has been found by then is still
  saved, also when you quit Zotero (which waits up to 15 seconds for it).
- An item already searched for a file is not searched again, unless you tick *search again* before
  starting.
- It looks again every hour, so new items are picked up. A source that reaches its limit is rested
  for a few hours.
- What it adds is listed in the window, newest first (since Zotero opened).
- For files it fetches only the copies Zotero's open-access lookup lists (often the publisher's own
  free copy), at most one request per site every 20 seconds. It does not try your subscriptions.

A first pass over a large library can take days. PDFs take disk space, and count against your Zotero
storage if you sync files.

## Full text

**Find full text…** runs Zotero's own *Find Full Text* for the items with no file: open-access copies,
then the item's DOI and URL pages (so access through your institution's network can help). An item
with no DOI whose only address is an openalex.org entry is left out: that page is a catalogue record,
not the article. Custom resolvers set in Zotero or by other plugins are not used. Afterwards, search
again to read abstracts from the new PDFs.

## Undo and tags

- Each run is logged before it is saved. **Undo last run** removes what it wrote, unless you have
  changed the value since. Downloaded files stay.
- Undoing a background round also switches background filling off. Values you undo are not added
  back by it, nor is an abstract or DOI you delete after it was added.
- Added values are tagged `metadata-added`, `abstract-added`, `abstract-from-pdf`,
  `abstract-from-web`, `abstract-from-openaire` or `doi-added`. Background additions are also tagged
  `filled-in-background` or `pdf-added-in-background`. Use the tags to review them.

## Rules it keeps

A wrong value is worse than an empty one.

- With a DOI, records are asked for by that exact DOI.
- A reply is used only if its title matches the item (or, for an item with no title, its author or year).
- A DOI found by title needs the title, first author and year to agree. If several DOIs fit and
  nothing tells them apart, none is used. A preprint's DOI is not given to an article.
- One abstract is never written to two different papers.
- Filled fields are never overwritten, and items are never deleted.
- Each source has its own pace and slows down when asked to. One is dropped for the run only if its
  key is refused, its daily allowance is used up, or it keeps failing. The others carry on.
- From OpenAIRE only a whole abstract is taken. A text ending in "..." is never taken as an abstract.

## Privacy

- Sent to the databases you leave switched on: DOIs, and titles with first-author surname for items
  without a DOI. PDFs and their text never leave your computer.
- If you tick *linked web pages* or press *Find full text*, the items' own web addresses are opened,
  as when you visit them in a browser.
- With background filling ticked, these requests run on their own while Zotero is open. Looking for
  files also sends DOIs to Zotero's open-access lookup service.
- Your e-mail address goes to Crossref only. Each key goes only to its own service.
- No telemetry. The project has no server of its own.
- Run logs and the "not found" memory (`fill-metadata-*.json`) are kept in your Zotero data folder.

Changes to items sync like any other edit.

## Troubleshooting

| Problem | What to do |
|---|---|
| The file will not install | The plugin needs Zotero 10. Check **Help → About Zotero**. |
| The plugin is gone after a restart | This happens if it was removed and installed again in the same Plugins window with a version before 2.3.1. Install the latest version. |
| "Resting" or "limit reached" for a source | Its allowance is used up. Add your own key, or wait; the other sources carry on. |
| A key is refused | Copy the key again without spaces, then press **Test sources**. |
| Little or nothing is found | Many abstracts are in no open database. Try **Find full text…**, then search again so the PDFs are read. |
| An item is never searched again | Tick **Ask again about values not found last time**, or *search again* for background PDFs. |
| A value is wrong | Fix or delete it, and [report it](../../issues/new/choose) with the DOI and the source. |

To report a bug, use [Issues](../../issues/new/choose). If a log is needed:
**Help → Debug Output Logging → Enable**, repeat the problem, then **View Output**. Read it before
pasting: Zotero hides API keys, but **your e-mail address can appear in Crossref addresses**, and your
item titles and DOIs are in it too.

## What to expect

Figures from trials on one large social-science library; yours will differ.

- Many abstracts are not in any open database, especially from some large publishers.
- Abstracts read from PDFs: on 120 PDFs it found 54, of which 50 matched the known abstract, 4 were
  cut short and none belonged to another paper. Check the preview.
- OpenAIRE texts against 567 known abstracts: 557 matched, 4 were shorter, 5 were another version of
  the same abstract and 1 was a different text under a generic title.
- DOI search by title with OpenAlex, on 60 items with a known DOI: 53 found, all the right paper, but
  9 gave JSTOR's `10.2307` DOI rather than the publisher's. A later import with the publisher's DOI
  may then not be seen as a duplicate.
- Linked web pages add little where the databases have already answered. Of 34 publisher links, 16
  showed a bot check and none of the other 18 had an abstract.
- Abstracts from repositories sometimes begin with an uploader's note or a heading such as
  "Summary". Check the preview.
- Searching DOIs by title takes about half a second each with an OpenAlex key, and several seconds
  each through Crossref without one.

## Responsible use

Use your own keys and follow each service's terms. What you download is for you: respect copyright and
your library's licence. Sci-Hub, Anna's Archive and ResearchGate are not supported and will not be
added: the first two distribute copies without permission, and ResearchGate offers no public API.

## Development

No dependencies. You need Node.js and `zip`.

```bash
node test.js
```

```bash
./build.sh
```

`node test.js live` also asks the real databases about a few published DOIs. See
[CONTRIBUTING.md](CONTRIBUTING.md) for the code layout and how to make a release.

## Licence

[MIT](LICENSE). No warranty.
