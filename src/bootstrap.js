// Start-up: loads the code, adds the menus, the window and the settings page.
/* global Zotero, Services, Cc, Ci, ADDON_INSTALL, ADDON_UPGRADE, ADDON_DOWNGRADE */
var scope = this, chrome;
const PLUGIN_ID = "fill-missing-metadata@opensource";
const TITLE = "Fill Missing Metadata";

// Zotero's Plugins window finishes a "Remove" only when it closes, and does it by ID. After Remove and then
// installing again in the same window, closing it would delete the new copy: take us off that window's list.
// ponytail: reaches into the window's internals; if Zotero changes them this does nothing and can be dropped
function cancelPendingRemoval() {
	for (const window of Services.wm.getEnumerator(null)) {
		for (const browser of window.document.querySelectorAll("browser")) {
			for (const list of browser.contentDocument?.querySelectorAll("addon-list") || []) {
				for (const addon of [...(list.pendingUninstallAddons || [])]) {
					if (addon.id !== PLUGIN_ID) continue;
					list.pendingUninstallAddons.delete(addon);
					list.removePendingUninstallBar(addon);
				}
			}
		}
	}
}

function install() {}
function uninstall() {}

async function startup({ rootURI }, reason) {
	if ([ADDON_INSTALL, ADDON_UPGRADE, ADDON_DOWNGRADE].includes(reason)) {
		try { cancelPendingRemoval(); }
		catch (e) { Zotero.logError(e); }
	}
	Services.scriptloader.loadSubScript(rootURI + "core.js", scope);
	Services.scriptloader.loadSubScript(rootURI + "zotero.js", scope);
	chrome = Cc["@mozilla.org/addons/addon-manager-startup;1"].getService(Ci.amIAddonManagerStartup)
		.registerChrome(Services.io.newURI(rootURI + "manifest.json"), [["content", "fill-missing-metadata", "content/"]]);
	Zotero.FillMissingMetadata = scope.FMZ; // what the window and the settings page call
	await Zotero.PreferencePanes.register({ pluginID: PLUGIN_ID, id: "fill-missing-metadata-prefs", label: TITLE, src: rootURI + "content/preferences.xhtml" });
	for (const window of Zotero.getMainWindows()) addMenus(window);
	scope.FMZ.start(); // does nothing unless background filling is ticked
}

async function shutdown() { // Zotero waits for this before closing its database
	if (Zotero.FillMissingMetadata) await Zotero.FillMissingMetadata.shutdown();
	for (const window of Zotero.getMainWindows()) removeMenus(window);
	Services.wm.getMostRecentWindow("fill-missing-metadata")?.close();
	chrome?.destruct();
	delete Zotero.FillMissingMetadata;
}

function onMainWindowLoad({ window }) { addMenus(window); }
function onMainWindowUnload({ window }) { removeMenus(window); }

function open(mainWindow, scopeName) {
	const old = Services.wm.getMostRecentWindow("fill-missing-metadata");
	if (old) old.close();
	mainWindow.openDialog("chrome://fill-missing-metadata/content/window.xhtml", "_blank", // a new window each time, so it gets the new scope
		
		"chrome,centerscreen,resizable,dialog=no,width=860,height=720", scopeName);
}

function addMenus(window) {
	const doc = window.document;
	const add = (parent, id, label, scopeName) => {
		const popup = doc.getElementById(parent);
		if (!popup || doc.getElementById(id)) return;
		const item = doc.createXULElement("menuitem");
		item.id = id;
		item.setAttribute("label", label);
		item.classList.add("fill-missing-metadata-menu");
		item.addEventListener("command", () => open(window, scopeName));
		popup.appendChild(item);
	};
	add("menu_ToolsPopup", "fillmeta-tools", "Fill Missing Metadata…", "library");
	add("zotero-itemmenu", "fillmeta-selected", "Fill missing metadata…", "selected");
	add("zotero-collectionmenu", "fillmeta-collection", "Fill missing metadata…", "collection");
}

function removeMenus(window) {
	for (const item of window.document.querySelectorAll(".fill-missing-metadata-menu")) item.remove();
}
