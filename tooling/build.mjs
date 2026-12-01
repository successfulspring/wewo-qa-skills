import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import {
  ROOT,
  VERSION,
  sha256,
  loadJson,
  writeJson,
  writeBytes,
} from "./runtime/core.mjs";
import { JSZip } from "./runtime/office.mjs";

export function filesUnder(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? filesUnder(path.join(dir, e.name))
        : e.isFile()
          ? [path.join(dir, e.name)]
          : [],
    );
}
export function contract(root = ROOT) {
  const paths = [
    ...filesUnder(path.join(root, "tooling/runtime")).filter((p) =>
      p.endsWith(".mjs"),
    ),
    ...filesUnder(path.join(root, "skills")).filter(
      (p) => p.endsWith(".mjs") || p.endsWith(".schema.json"),
    ),
    path.join(root, "package-lock.json"),
    path.join(root, "THIRD_PARTY_NOTICES.md"),
    path.join(root, "package.json"),
    path.join(root, "tooling/build.mjs"),
  ].sort();
  return sha256(
    Buffer.concat(
      paths.flatMap((p) => {
        let content = fs.readFileSync(p, "utf8").replaceAll("\r\n", "\n");
        if (["package.json", "package-lock.json"].includes(path.basename(p))) {
          const data = JSON.parse(content);
          delete data.version;
          if (data.packages?.[""]) delete data.packages[""].version;
          content = JSON.stringify(data);
        }
        return [
          Buffer.from(path.relative(root, p).replaceAll("\\", "/") + "\0"),
          Buffer.from(content + "\0"),
        ];
      }),
    ),
  );
}
export async function buildRuntime() {
  const bin = path.join(ROOT, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const result = await build({
    entryPoints: [path.join(ROOT, "tooling/runtime/cli.mjs")],
    outfile: path.join(bin, "wewo-qa.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22.13",
    minify: true,
    legalComments: "none",
    metafile: true,
    define: { __WEWO_BUNDLE__: "true" },
    alias: {
      "jsonc-parser": path.join(
        ROOT,
        "node_modules/jsonc-parser/lib/esm/main.js",
      ),
    },
    banner: {
      js: "import {createRequire as __wewoCreateRequire} from 'node:module'; const require = __wewoCreateRequire(import.meta.url); const __wewoNode = process.versions.node.split('.').map(Number); if (__wewoNode[0] < 22 || (__wewoNode[0] === 22 && __wewoNode[1] < 13)) throw new Error('Artifact tool requires Node >=22.13.0; contact the plugin maintainer.');",
    },
  });
  const pdf = path.join(ROOT, "node_modules/pdfjs-dist");
  fs.copyFileSync(
    path.join(pdf, "legacy/build/pdf.worker.mjs"),
    path.join(bin, "pdf.worker.mjs"),
  );
  const zip = new JSZip();
  for (const folder of ["cmaps", "standard_fonts"])
    for (const p of filesUnder(path.join(pdf, folder))) {
      zip.file(
        path.relative(pdf, p).replaceAll("\\", "/"),
        fs.readFileSync(p),
        { date: new Date("1980-01-01T00:00:00Z"), createFolders: false },
      );
    }
  writeBytes(
    path.join(bin, "pdf-assets.zip"),
    await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
  );
  const packages = new Map();
  for (const input of Object.keys(result.metafile.inputs)) {
    if (!input.includes("node_modules/")) continue;
    let dir = path.dirname(path.resolve(ROOT, input));
    while (
      dir !== path.dirname(dir) &&
      !fs.existsSync(path.join(dir, "package.json"))
    )
      dir = path.dirname(dir);
    if (dir.includes("node_modules")) {
      const pkg = loadJson(path.join(dir, "package.json"));
      if (pkg.name) packages.set(pkg.name + "@" + pkg.version, { dir, pkg });
    }
  }
  packages.set(
    "pdfjs-dist@" + loadJson(path.join(pdf, "package.json")).version,
    { dir: pdf, pkg: loadJson(path.join(pdf, "package.json")) },
  );
  const notices = [
    "Bundled dependency licenses. Generated from the locked packages used by this runtime.\n",
  ];
  for (const [name, { dir, pkg }] of [...packages].sort()) {
    notices.push(
      `\n${"=".repeat(72)}\n${name} ${pkg.version}\nLicense: ${pkg.license ?? "see package notice"}\n`,
    );
    const licenseFiles = fs
      .readdirSync(dir)
      .filter(
        (n) =>
          /^(licen[cs]e|copying|notice|copyright)([._-]|$)/iu.test(n) &&
          fs.statSync(path.join(dir, n)).isFile(),
      );
    if (!licenseFiles.length) {
      const readme = fs.readdirSync(dir).find((n) => /^readme/i.test(n));
      const text = readme
        ? fs.readFileSync(path.join(dir, readme), "utf8")
        : "";
      const notice = fs
        .readFileSync(path.join(ROOT, "THIRD_PARTY_NOTICES.md"), "utf8")
        .split("## Supplemental license: " + name + "\n")[1]
        ?.split("\n## ")[0];
      if (notice) notices.push(notice.trim());
      else if (text.includes("Permission is hereby granted"))
        notices.push(
          text.slice(Math.max(0, text.toLowerCase().lastIndexOf("## license"))),
        );
      else
        throw new Error("Missing license text for bundled dependency " + name);
    }
    for (const n of licenseFiles)
      notices.push(fs.readFileSync(path.join(dir, n), "utf8"));
  }
  writeBytes(path.join(bin, "THIRD_PARTY_LICENSES.txt"), notices.join("\n"));
  const names = [
    "wewo-qa.mjs",
    "pdf.worker.mjs",
    "pdf-assets.zip",
    "THIRD_PARTY_LICENSES.txt",
  ];
  const record = {
    format: "wewo-qa-node-runtime/1",
    version: VERSION,
    node: loadJson(path.join(ROOT, "package.json")).engines.node,
    contract_sha256: contract(),
    files: Object.fromEntries(
      names.map((n) => {
        const data = fs.readFileSync(path.join(bin, n));
        return [n, { sha256: sha256(data), bytes: data.length }];
      }),
    ),
  };
  writeJson(path.join(bin, "runtime.json"), record);
  return record;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const record = await buildRuntime();
  process.stdout.write(
    JSON.stringify(
      {
        version: record.version,
        bytes: Object.values(record.files).reduce((n, f) => n + f.bytes, 0),
        files: Object.keys(record.files),
      },
      null,
      2,
    ) + "\n",
  );
}
