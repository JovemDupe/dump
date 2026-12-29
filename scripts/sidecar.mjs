// Stages the dump-hook relay where Tauri expects a sidecar:
// src-tauri/binaries/dump-hook-<target-triple>[.exe].
//
// `cargo run` (what `tauri dev` does) only builds the main binary, so without
// this the hook path next to dump.exe would be empty in dev, and the bundle
// would ship without the hook at all. Runs on predev / prebuild.
//
// Always a release build: the relay is tiny and one file serves both dev and
// the bundle (tauri-build copies it next to the binary). The staged file is
// committed so a plain `cargo` build works before the first npm script.
import { execSync } from "node:child_process";
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const exe = process.platform === "win32" ? ".exe" : "";

const host = /^host:\s*(\S+)$/m.exec(execSync("rustc -vV", { encoding: "utf8" }))?.[1];
if (!host) throw new Error("target triple não encontrado no rustc -vV");

const from = join(root, "src-tauri", "target", "release", `dump-hook${exe}`);
const to = join(root, "src-tauri", "binaries", `dump-hook-${host}${exe}`);
mkdirSync(dirname(to), { recursive: true });

// tauri-build refuses to compile the crate while the sidecar file is missing, and
// building the relay also compiles the crate. A zero-byte placeholder breaks that
// circle on a fresh clone; the real binary replaces it right after the build.
if (!existsSync(to)) {
  closeSync(openSync(to, "w"));
  console.log(`sidecar placeholder: ${to}`);
}

execSync("cargo build --manifest-path src-tauri/Cargo.toml --bin dump-hook --release", {
  cwd: root,
  stdio: "inherit",
});

copyFileSync(from, to);
console.log(`sidecar pronto: ${to}`);
