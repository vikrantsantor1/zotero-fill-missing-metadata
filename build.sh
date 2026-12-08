#!/bin/sh
# ./build.sh [github-user]
# Builds dist/fill-missing-metadata-<version>.xpi. With a GitHub user name it also points Zotero's
# automatic updates at that account's releases and writes dist/update.json.
set -eu
cd "$(dirname "$0")"
node test.js
rm -rf dist
mkdir -p dist/src
cp -R src/. dist/src/
GH="${1:-}" node <<'JS'
const fs = require("fs"), cp = require("child_process"), crypto = require("crypto");
const manifest = JSON.parse(fs.readFileSync("dist/src/manifest.json"));
const { version, applications: { zotero } } = manifest;
const file = `fill-missing-metadata-${version}.xpi`;
const repo = process.env.GH && `https://github.com/${process.env.GH}/zotero-fill-missing-metadata`;
if (repo) {
	zotero.update_url = `${repo}/releases/latest/download/update.json`;
	fs.writeFileSync("dist/src/manifest.json", JSON.stringify(manifest, null, 2) + "\n");
}
cp.execFileSync("zip", ["-qrX", `../${file}`, ".", "-x", "*.DS_Store"], { cwd: "dist/src" });
if (repo) {
	const hash = crypto.createHash("sha256").update(fs.readFileSync(`dist/${file}`)).digest("hex");
	fs.writeFileSync("dist/update.json", JSON.stringify({ addons: { [zotero.id]: { updates: [{ version,
		update_link: `${repo}/releases/download/v${version}/${file}`, update_hash: `sha256:${hash}`,
		applications: { zotero: { strict_min_version: zotero.strict_min_version, strict_max_version: zotero.strict_max_version } } }] } } }, null, 2) + "\n");
}
console.log("dist/" + file);
JS
rm -rf dist/src
