#!/usr/bin/env node
// Copies the shared asset library (bumper-kv/assets) and the grid wipe scene
// (bumper-kv/compositions/wipe.html) into every other bumper-* project that has an index.html.
// The copies under <project>/assets are git-ignored; CI runs this before rendering.
//
//   node tools/sync-shared.mjs            sync every project
//   node tools/sync-shared.mjs bumper-acara bumper-pejabat
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIBRARY = "bumper-kv";
const libAssets = path.join(repo, LIBRARY, "assets");
const libWipe = path.join(repo, LIBRARY, "compositions", "wipe.html");

const wanted = process.argv.slice(2);
const projects = fs
  .readdirSync(repo, { withFileTypes: true })
  .filter((d) => d.isDirectory() && d.name.startsWith("bumper-") && d.name !== LIBRARY)
  .map((d) => d.name)
  .filter((p) => fs.existsSync(path.join(repo, p, "index.html")))
  .filter((p) => wanted.length === 0 || wanted.includes(p));

for (const w of wanted) {
  if (w !== LIBRARY && !projects.includes(w)) {
    console.error(`unknown project: ${w}`);
    process.exit(1);
  }
}

for (const p of projects) {
  const dest = path.join(repo, p, "assets");
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(libAssets, dest, { recursive: true });
  fs.mkdirSync(path.join(repo, p, "compositions"), { recursive: true });
  fs.copyFileSync(libWipe, path.join(repo, p, "compositions", "wipe.html"));
  console.log(`synced ${LIBRARY}/assets and wipe.html -> ${p}`);
}
