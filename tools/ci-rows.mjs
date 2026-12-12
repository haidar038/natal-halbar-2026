#!/usr/bin/env node
// Render rows for the Natal Halbar bumpers. Every bumper-*/rows.json is a list of
//   { "name": "<id>", "file": "<artifact and MP4 name>", "vars": { <root variables> } }
// and each row becomes one GitHub Actions matrix job (.github/workflows/render.yml).
//
// Commands
//   check                         validate every rows.json against its template
//   list                          print every row key (project/name)
//   files                         print every row's artifact name, one per line (for the bundle job)
//   matrix <selector>             plan for a manual run; selector: "all", "none" (bundle only) or
//                                 comma-separated project/name, project/*, or name
//   push <before> <after>         plan for a push: only rows the commits affect (see affected())
//   vars <project> <name> <out>   write the row's variables to a JSON file
//   verify <project> <mp4>        ffprobe the output against the project's #root (size, fps, duration)
//   variant <project> <name>      write <project>/_variant-<name>.html (row values as defaults) for a
//                                 local snapshot; the file is git-ignored
// matrix and push print the plan and, inside GitHub Actions, write the "items" and "count" outputs.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LIBRARY = "bumper-kv";
const BAD_ARTIFACT_CHARS = /["':<>|*?\\/\r\n]/;

function die(msg) {
  console.error(msg);
  process.exit(1);
}

function projects() {
  return fs
    .readdirSync(repo, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.startsWith("bumper-"))
    .map((d) => d.name)
    .filter((p) => fs.existsSync(path.join(repo, p, "index.html")) && fs.existsSync(path.join(repo, p, "rows.json")))
    .sort();
}

function readJson(file, text) {
  try {
    return JSON.parse(text ?? fs.readFileSync(file, "utf8"));
  } catch (e) {
    die(`${file}: invalid JSON (${e.message})`);
  }
}

function rootInfo(project) {
  const html = fs.readFileSync(path.join(repo, project, "index.html"), "utf8");
  const tag = (html.match(/<div[^>]*\bid="root"[^>]*>/) || [""])[0];
  const attr = (n) => (tag.match(new RegExp(`\\b${n}="([^"]+)"`)) || [])[1];
  const info = {
    width: Number(attr("data-width")),
    height: Number(attr("data-height")),
    duration: Number(attr("data-duration")),
    fps: Number(attr("data-fps") || 30),
  };
  if (!info.width || !info.height || !info.duration) die(`${project}/index.html: #root needs data-width, data-height, data-duration`);
  const decl = findDecl(html);
  info.variables = decl ? readJson(`${project}/index.html data-composition-variables`, decl.json) : [];
  return info;
}

// The <html> data-composition-variables attribute, in either quoting: '[{"id":..}]' as hand-written,
// or "[{&quot;id&quot;:..}]" as the HyperFrames editor re-saves it.
const ENTITIES = { "&quot;": '"', "&#39;": "'", "&apos;": "'", "&lt;": "<", "&gt;": ">", "&amp;": "&" };
function findDecl(html) {
  const m = html.match(/(<html[^>]*?\bdata-composition-variables=)(?:'([^']*)'|"([^"]*)")/);
  if (!m) return null;
  const raw = m[2] ?? m[3];
  return { match: m[0], prefix: m[1], json: raw.replace(/&(quot|#39|apos|lt|gt|amp);/g, (e) => ENTITIES[e]) };
}

function loadRows(project, text) {
  const rows = text == null ? readJson(path.join(repo, project, "rows.json")) : readJson(`${project}/rows.json`, text);
  if (!Array.isArray(rows)) die(`${project}/rows.json must be an array`);
  return rows.map((r) => ({ project, key: `${project}/${r.name}`, name: r.name, file: r.file, vars: r.vars || {} }));
}

function allRows() {
  return projects().flatMap((p) => loadRows(p));
}

function check() {
  const rows = allRows();
  const keys = new Set();
  const files = new Set();
  const errors = [];
  const infos = {};
  for (const r of rows) {
    const info = (infos[r.project] ??= rootInfo(r.project));
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(r.name || "")) errors.push(`${r.key}: name must be lower-case letters, digits, - or _`);
    if (keys.has(r.key)) errors.push(`${r.key}: duplicate name`);
    keys.add(r.key);
    if (!r.file || BAD_ARTIFACT_CHARS.test(r.file)) errors.push(`${r.key}: file "${r.file}" is empty or has a character GitHub artifacts reject`);
    if (files.has(r.file)) errors.push(`${r.key}: file "${r.file}" is used by another row (artifact names must be unique)`);
    files.add(r.file);
    const declared = new Map(info.variables.map((v) => [v.id, v]));
    for (const [k, v] of Object.entries(r.vars)) {
      const d = declared.get(k);
      if (!d) {
        errors.push(`${r.key}: variable "${k}" is not declared in ${r.project}/index.html`);
        continue;
      }
      const want = d.type === "number" ? "number" : d.type === "boolean" ? "boolean" : "string";
      if (typeof v !== want) errors.push(`${r.key}: variable "${k}" should be a ${want}`);
      if (d.maxLength && typeof v === "string" && v.length > d.maxLength) errors.push(`${r.key}: "${k}" is longer than ${d.maxLength}`);
      if (d.type === "number" && ((d.min != null && v < d.min) || (d.max != null && v > d.max))) errors.push(`${r.key}: "${k}" is outside ${d.min}..${d.max}`);
    }
    for (const [k, v] of Object.entries(r.vars)) {
      if (k === "photo" && typeof v === "string") {
        const src = path.join(repo, LIBRARY, v);
        if (!fs.existsSync(src)) errors.push(`${r.key}: photo ${v} not found in ${LIBRARY}/`);
      }
    }
  }
  if (errors.length) die(errors.join("\n"));
  return rows;
}

function git(args) {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function gitOk(args) {
  try {
    git(args);
    return true;
  } catch {
    return false;
  }
}

// Which rows a push affects.
// - tools/, the workflow, the shared library assets or the shared wipe scene: every row
// - any other file of a project except rows.json and *.md: every row of that project
// - rows.json: rows that are new or whose file/vars changed
// The head commit message can override: "[render all]" or "[render none]".
function affected(before, after) {
  const rows = check();
  const msg = gitOk(["log", "-1", "--format=%B", after]) ? git(["log", "-1", "--format=%B", after]) : "";
  if (/\[render none\]/i.test(msg)) return { reason: "[render none]", rows: [] };
  if (/\[render all\]/i.test(msg)) return { reason: "[render all]", rows };
  if (!before || /^0+$/.test(before) || !gitOk(["cat-file", "-e", `${before}^{commit}`])) return { reason: "no usable base commit", rows };

  const changed = git(["diff", "--name-only", before, after]).split("\n").filter(Boolean);
  // Files that change every render. Local helpers (tools/snap.ps1, tools/check.ps1) and docs do not.
  const RENDER_TOOLS = ["tools/ci-rows.mjs", "tools/sync-shared.mjs", ".github/workflows/render.yml"];
  const global = changed.filter(
    (f) =>
      RENDER_TOOLS.includes(f) ||
      f.startsWith(".github/actions/") ||
      f.startsWith(`${LIBRARY}/assets/`) ||
      f === `${LIBRARY}/compositions/wipe.html`,
  );
  if (global.length) return { reason: `shared files changed: ${global.slice(0, 5).join(", ")}`, rows };

  const picked = new Map();
  const reasons = [];
  for (const p of projects()) {
    const mine = rows.filter((r) => r.project === p);
    const files = changed.filter((f) => f.startsWith(`${p}/`));
    const template = files.filter((f) => f !== `${p}/rows.json` && !f.endsWith(".md"));
    if (template.length) {
      mine.forEach((r) => picked.set(r.key, r));
      reasons.push(`${p}: template changed (${template.slice(0, 3).join(", ")})`);
      continue;
    }
    if (files.includes(`${p}/rows.json`)) {
      let old = [];
      if (gitOk(["cat-file", "-e", `${before}:${p}/rows.json`])) old = loadRows(p, git(["show", `${before}:${p}/rows.json`]));
      const oldByName = new Map(old.map((r) => [r.name, JSON.stringify([r.file, r.vars])]));
      for (const r of mine) {
        if (oldByName.get(r.name) !== JSON.stringify([r.file, r.vars])) {
          picked.set(r.key, r);
          reasons.push(`${r.key}: row new or changed`);
        }
      }
    }
  }
  return { reason: reasons.join("; ") || "no bumper changes", rows: [...picked.values()] };
}

function select(selector) {
  const rows = check();
  if (!selector || selector.trim() === "all") return { reason: "manual: all", rows };
  if (selector.trim() === "none") return { reason: "manual: none (bundle only)", rows: [] };
  const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
  const out = new Map();
  for (const part of parts) {
    const hit = rows.filter((r) => r.key === part || r.name === part || (part.endsWith("/*") && r.project === part.slice(0, -2)));
    if (!hit.length) die(`no row matches "${part}" (try: node tools/ci-rows.mjs list)`);
    hit.forEach((r) => out.set(r.key, r));
  }
  return { reason: `manual: ${parts.join(", ")}`, rows: [...out.values()] };
}

function emit(plan) {
  const items = plan.rows.map((r) => {
    const info = rootInfo(r.project);
    return { key: r.key, project: r.project, name: r.name, file: r.file, fps: info.fps };
  });
  console.log(`Plan (${plan.reason}): ${items.length} row(s)`);
  items.forEach((i) => console.log(`  ${i.key} -> ${i.file}.mp4`));
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `items=${JSON.stringify(items)}\ncount=${items.length}\n`);
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const lines = [`### Render plan`, ``, `${plan.reason}`, ``, ...items.map((i) => `- \`${i.key}\` → **${i.file}.mp4**`)];
    if (!items.length) lines.push("Nothing to render.");
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
  }
}

function findRow(project, name) {
  const row = loadRows(project).find((r) => r.name === name);
  if (!row) die(`${project}/rows.json has no row "${name}"`);
  return row;
}

function verify(project, mp4) {
  const info = rootInfo(project);
  if (!fs.existsSync(mp4) || fs.statSync(mp4).size === 0) die(`${mp4} is missing or empty`);
  const out = execFileSync(
    "ffprobe",
    ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name,width,height,r_frame_rate", "-show_entries", "format=duration", "-of", "json", mp4],
    { encoding: "utf8" },
  );
  const j = JSON.parse(out);
  const s = j.streams[0];
  const [n, d] = s.r_frame_rate.split("/").map(Number);
  const fps = n / (d || 1);
  const dur = Number(j.format.duration);
  const problems = [];
  if (s.width !== info.width || s.height !== info.height) problems.push(`size ${s.width}x${s.height}, expected ${info.width}x${info.height}`);
  if (Math.abs(fps - info.fps) > 0.01) problems.push(`fps ${fps}, expected ${info.fps}`);
  if (Math.abs(dur - info.duration) > 0.1) problems.push(`duration ${dur}s, expected ${info.duration}s`);
  console.log(`${mp4}: ${s.codec_name} ${s.width}x${s.height} ${fps} fps ${dur}s ${(fs.statSync(mp4).size / 1048576).toFixed(1)} MB`);
  if (problems.length) die(problems.join("; "));
}

function variant(project, name) {
  const row = findRow(project, name);
  const file = path.join(repo, project, "index.html");
  const html = fs.readFileSync(file, "utf8");
  const m = findDecl(html);
  if (!m) die(`${project}/index.html declares no variables`);
  const decl = JSON.parse(m.json).map((v) => (v.id in row.vars ? { ...v, default: row.vars[v.id] } : v));
  const json = JSON.stringify(decl).replace(/&/g, "&amp;").replace(/'/g, "&#39;");
  const out = path.join(repo, project, `_variant-${name}.html`);
  let result = html.replace(m.match, () => `${m.prefix}'${json}'`);
  // Snapshots don't apply a changed default to data-var-src, so write the row's media path into src too.
  for (const [id, value] of Object.entries(row.vars)) {
    if (typeof value !== "string") continue;
    const re = new RegExp(`(<[^>]*\\bdata-var-src="${id}"[^>]*\\bsrc=")[^"]*(")`, "g");
    result = result.replace(re, (_, a, z) => a + value.replace(/"/g, "&quot;") + z);
  }
  fs.writeFileSync(out, result);
  console.log(out);
}

const [cmd, a, b, c] = process.argv.slice(2);
switch (cmd) {
  case "check":
    console.log(`${check().length} rows OK`);
    break;
  case "list":
    check().forEach((r) => console.log(`${r.key}\t${r.file}.mp4`));
    break;
  case "files":
    check().forEach((r) => console.log(r.file));
    break;
  case "matrix":
    emit(select(a));
    break;
  case "push":
    emit(affected(a, b));
    break;
  case "vars": {
    const row = findRow(a, b);
    fs.writeFileSync(c, JSON.stringify(row.vars, null, 2));
    console.log(`${row.key}: ${JSON.stringify(row.vars)}`);
    break;
  }
  case "verify":
    verify(a, b);
    break;
  case "variant":
    variant(a, b);
    break;
  default:
    die("usage: ci-rows.mjs check | list | files | matrix <selector> | push <before> <after> | vars <project> <name> <out> | verify <project> <mp4> | variant <project> <name>");
}
