/**
 * Single source of truth for the app version: src-tauri/tauri.conf.json.
 *
 * package.json, package-lock.json (root + packages[""]) and Cargo.toml must
 * carry the same version or the release guard fails. Instead of editing four
 * files by hand (and forgetting one), run:
 *
 *   node scripts/bump-version.mjs 0.1.0        # set version in all four
 *   node scripts/bump-version.mjs --check      # verify they agree (CI friendly)
 *
 * `--check` does not write anything; it exits non-zero on mismatch.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const confPath = resolve(root, "src-tauri/tauri.conf.json");
const pkgPath = resolve(root, "package.json");
const lockPath = resolve(root, "package-lock.json");
const cargoPath = resolve(root, "src-tauri/Cargo.toml");

const conf = JSON.parse(readFileSync(confPath, "utf8"));
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
const cargo = readFileSync(cargoPath, "utf8");

const args = process.argv.slice(2);
const check = args.includes("--check");
const next = args.find((a) => !a.startsWith("--"));

if (!check && !next) {
  console.error("Usage: node scripts/bump-version.mjs <version> | --check");
  process.exit(2);
}
if (next && !/^\d+\.\d+\.\d+$/.test(next)) {
  console.error(`Invalid semver: ${next}`);
  process.exit(2);
}

const cargoVer = cargo.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
const lockRootVer = lock.version;
const lockPkgVer = lock.packages?.[""]?.version ?? null;
if (check) {
  const versions = {
    "src-tauri/tauri.conf.json": conf.version,
    "package.json": pkg.version,
    "package-lock.json": lockRootVer,
    "package-lock.json packages[\"\"]": lockPkgVer,
    "src-tauri/Cargo.toml": cargoVer,
  };
  const ok = Object.values(versions).every((v) => v === conf.version);
  for (const [file, value] of Object.entries(versions)) {
    console.log(`${file}=${value}`);
  }
  console.log(`-> ${ok ? "OK" : "MISMATCH"}`);
  process.exit(ok ? 0 : 1);
}

const eol = cargo.includes("\r\n") ? "\r\n" : "\n";
const updatedCargo = cargo.replace(
  /^version\s*=\s*"[^"]+"/m,
  `version = "${next}"`
);
if (updatedCargo === cargo && cargoVer !== next) {
  console.error("Could not locate [package] version in Cargo.toml");
  process.exit(1);
}

// Patch only the top-level version line in tauri.conf.json so hand-formatted
// arrays elsewhere in the file are never reflowed.
const confRaw = readFileSync(confPath, "utf8");
const updatedConf = confRaw.replace(/^(  "version":\s*")[^"]+(")/m, `$1${next}$2`);
if (updatedConf === confRaw) {
  console.error("Could not locate top-level version in tauri.conf.json");
  process.exit(1);
}

pkg.version = next;
lock.version = next;
if (lock.packages?.[""]) lock.packages[""].version = next;
writeFileSync(confPath, updatedConf, "utf8");
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + eol, "utf8");
writeFileSync(lockPath, JSON.stringify(lock, null, 2) + eol, "utf8");
writeFileSync(cargoPath, updatedCargo, "utf8");
console.log(
  `Version set to ${next} in tauri.conf.json, package.json, package-lock.json, Cargo.toml`
);
