#!/usr/bin/env node
/**
 * Parallel syntax check for JobBored JS/MJS entrypoints.
 * Runs `node --check` across CPU cores instead of spawning 100+ serial Node processes.
 */
import { spawn } from "node:child_process";
import os from "node:os";

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error("Usage: node scripts/check-syntax-parallel.mjs <file1> [file2 ...]");
  process.exit(2);
}

const maxWorkers = Math.max(1, Math.min(files.length, Number(process.env.SYNTAX_WORKERS) || os.availableParallelism()));
let index = 0;
const failures = [];

function checkOne(file) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--check", file], { stdio: ["ignore", "pipe", "pipe"] });
    let err = "";
    child.stderr.on("data", (d) => { err += d.toString(); });
    child.on("close", (code) => {
      if (code !== 0) failures.push({ file, code, err: err.trim() });
      resolve();
    });
  });
}

async function worker() {
  while (index < files.length) {
    const next = files[index++];
    await checkOne(next);
  }
}

await Promise.all(Array.from({ length: maxWorkers }, () => worker()));

if (failures.length > 0) {
  for (const f of failures) {
    console.error(`Syntax error in ${f.file} (exit ${f.code}):\n${f.err}`);
  }
  process.exit(1);
}
console.log(`Syntax check passed (${files.length} files, ${maxWorkers} workers).`);
