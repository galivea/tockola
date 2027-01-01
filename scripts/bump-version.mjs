/**
 * Single source of truth for the app version: src-tauri/tauri.conf.json.
 *
 * Cargo.toml and package.json must carry the same version or the release
 * guard fails. Instead of editing three files by hand (and forgetting one),
 * run:
 *
 *   node scripts/bump-version.mjs 0.1.0        # set version in all three
 *   node scripts/bump-version.mjs --check      # verify they agree (CI friendly)
 *
 * `--check` does not write anything; it exits non-zero on mismatch.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const confPath = resolve(root, "src-tauri/tauri.conf.json");
const pkgPath = resolve(root, "package.json");
const cargoPath = resolve(root, "src-tauri/Cargo.toml");

const conf = JSON.parse(readFileSync(confPath, "utf8"));
const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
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
if (check) {
  const ok = conf.version === pkg.version && conf.version === cargoVer;
  console.log(
    `tauri.conf.json=${conf.version} package.json=${pkg.version} Cargo.toml=${cargoVer} -> ${ok ? "OK" : "MISMATCH"}`
  );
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

conf.version = next;
pkg.version = next;
writeFileSync(confPath, JSON.stringify(conf, null, 2) + eol, "utf8");
writeFileSync(pkgPath, JSON.stringify(pkg, null, 2) + eol, "utf8");
writeFileSync(cargoPath, updatedCargo, "utf8");
console.log(`Version set to ${next} in tauri.conf.json, package.json, Cargo.toml`);
