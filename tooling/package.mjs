import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { parseArgs } from "node:util";
import {
  ROOT,
  VERSION,
  ValidationFailure,
  fail,
  loadJson,
  sha256,
  writeBytes,
  safePath,
} from "./runtime/core.mjs";
import { JSZip, readZip } from "./runtime/office.mjs";
import { contract, filesUnder } from "./build.mjs";
const manifests = [".claude-plugin/plugin.json", ".codex-plugin/plugin.json"];
const marketplaces = [
  ".claude-plugin/marketplace.json",
  ".agents/plugins/marketplace.json",
];
const skills = ["wewo-qa-case-designer", "wewo-qa-case-executor"];
const sources = [
  "https://github.com/successfulspring/wewo-qa-skills.git",
  "http://192.168.1.205/skills/wewo-qa-skills.git",
];
export const BIN_FILES = [
  "runtime.json",
  "wewo-qa.mjs",
  "pdf.worker.mjs",
  "pdf-assets.zip",
  "THIRD_PARTY_LICENSES.txt",
];
export function runtimeErrors(
  root,
  { source = false, expectedVersion = VERSION } = {},
) {
  const errors = [];
  let record;
  try {
    record = loadJson(path.join(root, "bin/runtime.json"));
  } catch (e) {
    return [e.message];
  }
  if (
    record.format !== "wewo-qa-node-runtime/1" ||
    record.version !== expectedVersion ||
    !/^\d+\.\d+\.\d+$/u.test(record.version)
  )
    errors.push("runtime version/format mismatch");
  if (record.node !== ">=22.13.0")
    errors.push("unsupported Node runtime declaration");
  if (source && record.contract_sha256 !== contract(root))
    errors.push(
      "bundled runtime is stale; maintainer must rebuild and verify it",
    );
  if (
    JSON.stringify(Object.keys(record.files).sort()) !==
    JSON.stringify(BIN_FILES.filter((n) => n !== "runtime.json").sort())
  )
    errors.push("runtime record file inventory mismatch");
  for (const [name, item] of Object.entries(record.files)) {
    const p = safePath(path.join(root, "bin"), name);
    if (!p || !fs.existsSync(p)) {
      errors.push("missing runtime file: " + name);
      continue;
    }
    const data = fs.readFileSync(p);
    if (sha256(data) !== item.sha256 || data.length !== item.bytes)
      errors.push("runtime file changed: " + name);
  }
  return errors;
}
export function validateTree(root = ROOT, { source = true } = {}) {
  const errors = [...runtimeErrors(root, { source })],
    versions = [];
  for (const p of manifests) {
    try {
      const m = loadJson(path.join(root, p));
      if (
        m.name !== "wewo-qa-skills" ||
        m.skills !== "./skills/" ||
        !/^\d+\.\d+\.\d+$/u.test(m.version)
      )
        errors.push("invalid host plugin manifest: " + p);
      versions.push(m.version);
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (new Set(versions).size !== 1)
    errors.push("Claude and Codex plugin versions must match");
  if (
    source &&
    loadJson(path.join(root, "package.json")).version !== versions[0]
  )
    errors.push("package and plugin versions must match");
  const urls = [];
  for (const p of marketplaces) {
    try {
      const m = loadJson(path.join(root, p)),
        plugin = m.plugins?.[0],
        url = plugin?.source?.url;
      if (
        m.name !== "wewo-qa-skills" ||
        m.plugins?.length !== 1 ||
        plugin?.name !== "wewo-qa-skills" ||
        !sources.includes(url)
      )
        errors.push("invalid marketplace: " + p);
      urls.push(url);
      if (p.startsWith(".agents") && plugin.source.ref !== "main")
        errors.push("Codex marketplace must install main");
    } catch (e) {
      errors.push(e.message);
    }
  }
  if (new Set(urls).size !== 1) errors.push("marketplace sources differ");
  for (const name of skills) {
    const file = path.join(root, "skills", name, "SKILL.md");
    if (!fs.existsSync(file)) {
      errors.push("missing Skill: " + name);
      continue;
    }
    const text = fs.readFileSync(file, "utf8");
    if (!text.startsWith("---\n") && !text.startsWith("---\r\n"))
      errors.push("Skill frontmatter missing: " + name);
    if (
      !new RegExp("^name:\\s*" + name + "\\s*$", "mu").test(text) ||
      !/^description:\s*\S/mu.test(text)
    )
      errors.push("Skill name/description missing: " + name);
    if (text.length > 40000) errors.push("Skill entry is too large: " + name);
  }
  const packaged = packagePaths(root);
  for (const p of packaged.filter((p) => p.endsWith(".md"))) {
    let text = fs.readFileSync(path.join(root, p), "utf8");
    if (p === "README.md") text = text.split("## 维护仓库")[0];
    if (/[A-Z]:[\\/](?:Users|AI)[\\/]|\/(?:Users|home)\/[^\s/]+\//iu.test(text))
      errors.push("machine-local path in distribution: " + p);
    for (const match of text.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/gu)) {
      const link = decodeURIComponent(
        match[1].split("#")[0].replace(/^<|>$/gu, ""),
      );
      if (
        !link ||
        /^[a-z][a-z\d+.-]*:/iu.test(link) ||
        link.startsWith("//") ||
        link.includes("<")
      )
        continue;
      const target = path.posix.normalize(
        path.posix.join(path.posix.dirname(p), link),
      );
      if (!packaged.includes(target))
        errors.push(p + ": missing packaged reference " + link);
    }
  }
  if (source) {
    const unwanted = [
      ...filesUnder(path.join(root, "skills")),
      ...filesUnder(path.join(root, "tooling")),
      ...filesUnder(path.join(root, "tests")),
    ].filter((p) => p.endsWith(".py"));
    if (unwanted.length)
      errors.push("retired Python maintenance/runtime sources remain");
  }
  fail(errors);
  return {
    plugin_version: versions[0],
    runtime_version: VERSION,
    files: packaged.length,
  };
}
export function packagePaths(root = ROOT) {
  return [
    ...manifests,
    ...marketplaces,
    "README.md",
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    ...filesUnder(path.join(root, "skills"))
      .map((p) => path.relative(root, p).replaceAll("\\", "/"))
      .filter((p) => !p.includes("/scripts/") && !p.includes("/__pycache__/")),
    ...BIN_FILES.map((n) => "bin/" + n),
  ].sort();
}
export async function validateArchive(p) {
  const zip = await readZip(p),
    names = Object.keys(zip.files).filter((n) => !zip.files[n].dir),
    expected = packagePaths();
  for (const n of names)
    if (
      n.startsWith("/") ||
      n.includes("\\") ||
      n.includes(":") ||
      n.split("/").includes("..") ||
      !expected.includes(n)
    )
      throw new ValidationFailure(["unapproved/unsafe archive entry: " + n]);
  if (expected.some((n) => !names.includes(n)))
    throw new ValidationFailure(["archive is missing required plugin files"]);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "wewo-package-check-"));
  try {
    for (const name of names)
      writeBytes(
        path.join(folder, name),
        await zip.file(name).async("nodebuffer"),
      );
    return validateTree(folder, { source: false });
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
export async function buildPackage(output) {
  output = path.resolve(output);
  if (
    safePath(ROOT, output) ||
    !output.endsWith(".zip") ||
    fs.existsSync(output)
  )
    throw new ValidationFailure(["choose a new ZIP outside the repository"]);
  validateTree();
  const zip = new JSZip();
  for (const p of packagePaths()) {
    let data = fs.readFileSync(path.join(ROOT, p));
    if (p === "README.md")
      data = Buffer.from(
        data.toString("utf8").split("## 维护仓库")[0].trimEnd() + "\n",
      );
    zip.file(p, data, {
      date: new Date("1980-01-01T00:00:00Z"),
      createFolders: false,
    });
  }
  writeBytes(
    output,
    await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  );
  await validateArchive(output);
  return output;
}
export async function smokePackage(archive) {
  await validateArchive(archive);
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "wewo-node-installed-")),
    installed = path.join(folder, "plugin"),
    work = path.join(folder, "work"),
    zip = await readZip(archive);
  for (const [n, f] of Object.entries(zip.files))
    if (!f.dir)
      writeBytes(path.join(installed, n), await f.async("nodebuffer"));
  fs.mkdirSync(work, { recursive: true });
  const runtime = path.join(folder, "node-runtime"),
    node = path.join(runtime, path.basename(process.execPath));
  fs.mkdirSync(runtime);
  fs.copyFileSync(process.execPath, node);
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^PYTHON|^NODE_PATH$|^NODE_OPTIONS$|^PATH$/iu.test(key))
      delete env[key];
  env.PATH = runtime;
  const tool = path.join(installed, "bin/wewo-qa.mjs"),
    checks = [];
  const run = (...args) => {
    const result = spawnSync(node, [tool, ...args], {
      cwd: work,
      env,
      encoding: "utf8",
      timeout: 60000,
      windowsHide: true,
    });
    if (result.status !== 0)
      throw new ValidationFailure([
        "installed runtime failed: " +
          args.join(" ") +
          "\n" +
          result.stdout +
          result.stderr,
      ]);
    checks.push(args[0]);
    return result.stdout;
  };
  run("--version");
  run("--help");
  const baseline = path.join(work, "交付物/.qa-state/design.json");
  writeBytes(
    baseline,
    fs.readFileSync(path.join(ROOT, "tests/fixtures/design.json")),
  );
  run(
    "build-deliverables",
    path.dirname(path.dirname(baseline)),
    "--stage",
    "final",
  );
  run("validate-deliverables", path.dirname(path.dirname(baseline)));
  run(
    "prepare-execution-profile",
    baseline,
    "--suite",
    "smoke",
    "--target",
    "web-chrome",
    "--output",
    path.join(work, "run/execution-profile.json"),
  );
  run(
    "validate-execution-profile",
    path.join(work, "run/execution-profile.json"),
    baseline,
  );
  writeBytes(
    path.join(work, "材料.txt"),
    "Literal requirement\n中文与保留空行\n",
  );
  run(
    "extract-source",
    path.join(work, "材料.txt"),
    "--source-id",
    "SRC-001",
    "--output",
    path.join(work, "source.json"),
  );
  const { packageAcceptance } = await import("../tests/helpers.mjs");
  await packageAcceptance({ folder: work, run, installed, node });
  return {
    directory: folder,
    checks,
    dependency_install: false,
    node: process.version,
  };
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const { values: o } = parseArgs({
      options: {
        validate: { type: "boolean" },
        output: { type: "string" },
        smoke: { type: "string" },
      },
    });
    let result;
    if (o.smoke) result = await smokePackage(o.smoke);
    else if (o.output) result = { archive: await buildPackage(o.output) };
    else result = validateTree();
    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (e) {
    process.stderr.write("ERROR: " + e.message + "\n");
    process.exitCode = 1;
  }
}
