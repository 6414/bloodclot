import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WASI } from "node:wasi";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const nativeBin = path.join(root, "engine", "bin", "bloodclot-engine");
const wasmBin = path.join(root, "engine", "bin", "bloodclot-engine.wasm");

function runNative(payload) {
  return new Promise((resolve, reject) => {
    if (!fs.existsSync(nativeBin)) {
      reject(new Error("native engine missing"));
      return;
    }
    const child = spawn(nativeBin, [], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("engine timeout"));
    }, 8000);
    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
    });
    child.stderr.on("data", (d) => {
      err += d.toString("utf8");
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 && !out.trim()) {
        reject(new Error(err || `engine exit ${code}`));
        return;
      }
      resolve(out.trim());
    });
    child.stdin.end(payload);
  });
}

async function runWasm(payload) {
  if (!fs.existsSync(wasmBin)) throw new Error("wasm engine missing");
  const stdinPath = path.join("/tmp", `bloodclot-in-${process.pid}-${Date.now()}.json`);
  const stdoutPath = path.join("/tmp", `bloodclot-out-${process.pid}-${Date.now()}.json`);
  fs.writeFileSync(stdinPath, payload);
  const stdin = fs.openSync(stdinPath, "r");
  const stdout = fs.openSync(stdoutPath, "w");
  try {
    const wasi = new WASI({
      version: "preview1",
      stdin,
      stdout,
      stderr: 2,
      args: ["bloodclot-engine"],
    });
    const wasm = fs.readFileSync(wasmBin);
    const { instance } = await WebAssembly.instantiate(wasm, {
      wasi_snapshot_preview1: wasi.wasiImport,
    });
    wasi.start(instance);
    return fs.readFileSync(stdoutPath, "utf8").trim();
  } finally {
    fs.closeSync(stdin);
    fs.closeSync(stdout);
    fs.rmSync(stdinPath, { force: true });
    fs.rmSync(stdoutPath, { force: true });
  }
}

async function runPayload(payload) {
  let raw;
  try {
    raw = await runNative(payload);
  } catch {
    raw = await runWasm(payload);
  }
  try {
    return JSON.parse(raw);
  } catch {
    return { ok: false, error: "engine returned non-json" };
  }
}

export async function runEngine(input) {
  return runPayload(JSON.stringify(input));
}

export async function runDiff(input) {
  return runPayload(JSON.stringify({ op: "diff", ...input }));
}
