import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { PNG } from "pngjs";
import { temp, fixture, pdfFixture } from "./helpers.mjs";
import {
  ROOT,
  VERSION,
  writeBytes,
  fileHash,
  loadJson,
  parseJson,
} from "../tooling/runtime/core.mjs";
import {
  JSZip,
  ExcelJS,
  workbookBytes,
  loadExcel,
  readZip,
  parseXml,
} from "../tooling/runtime/office.mjs";
import { extractSource } from "../skills/wewo-qa-case-designer/scripts/sources.mjs";
import { renderXmind } from "../skills/wewo-qa-case-designer/scripts/xmind.mjs";
import {
  runtimeErrors,
  packagePaths,
  BIN_FILES,
  buildPackage,
  validateArchive,
} from "../tooling/package.mjs";
import { contract } from "../tooling/build.mjs";
import { benchmarkUi, benchmarkDesign } from "../tooling/benchmark.mjs";
async function extract(t, name, data, options = {}) {
  const root = temp(t),
    source = path.join(root, name);
  writeBytes(source, data);
  return {
    root,
    source,
    result: await extractSource(
      source,
      "SRC-001",
      path.join(root, "source.json"),
      options,
    ),
  };
}
test("text anchors preserve physical line numbers, UTF-8 and GB18030", async (t) => {
  const { result } = await extract(t, "材料.txt", "第 1 行\n\n第 3 行\n");
  assert.deepEqual(
    result.segments.map((s) => [s.anchor, s.content]),
    [
      ["line:1", "第 1 行"],
      ["line:3", "第 3 行"],
    ],
  );
  const gb = await extract(
    t,
    "编码.txt",
    Buffer.from([0xd6, 0xd0, 0xce, 0xc4]),
  );
  assert.equal(gb.result.segments[0].content, "中文");
  assert.match(gb.result.warnings.join(" "), /GB18030/u);
});
test("HTML keeps links and visual inventory without executing embedded instructions", async (t) => {
  const { result } = await extract(
    t,
    "需求.html",
    '<h1>需求 &amp; 状态</h1><script>throw Error("untrusted")</script><a href="https://example.invalid/requirement">要求</a><img src="screen.png" alt="原型">',
  );
  assert.match(result.segments[0].content, /需求 & 状态/u);
  assert.ok(!result.segments[0].content.includes("untrusted"));
  assert.ok(
    result.segments.some(
      (s) =>
        s.kind === "link" &&
        s.content === "https://example.invalid/requirement",
    ),
  );
  assert.equal(result.inventory_status, "partial");
});
test("image source preserves original bytes and requires visual review", async (t) => {
  const png = new PNG({ width: 2, height: 1 });
  png.data.fill(255);
  const bytes = PNG.sync.write(png),
    { root, source, result } = await extract(t, "原型.png", bytes);
  assert.equal(result.sha256, fileHash(source));
  assert.equal(result.inventory_status, "partial");
  assert.deepEqual(
    fs.readFileSync(path.join(root, result.segments[0].asset_paths[0])),
    bytes,
  );
});
for (const format of ["legacy", "zen"])
  test(
    format + " XMind keeps authored branches, notes and source evidence",
    async (t) => {
      const d = fixture(),
        { result } = await extract(
          t,
          "思维图.xmind",
          await renderXmind(d, format),
        );
      for (const title of [
        d.tree.title,
        d.tree.children[0].title,
        d.tree.children[0].children[0].title,
      ])
        assert.ok(
          result.segments.some(
            (s) => s.kind === "topic" && s.content.includes(title),
          ),
        );
      assert.ok(result.segments.some((s) => s.kind === "note"));
    },
  );
test("Excel extraction accounts for hidden cells, formulas, merged cells and literal comments", async (t) => {
  const b = new ExcelJS.Workbook(),
    s = b.addWorksheet("Hidden", { state: "hidden" });
  s.getCell("A1").value = "Merged content";
  s.mergeCells("A1:B1");
  s.getCell("C2").value = { formula: "1+1", result: 2 };
  s.getCell("A1").note = "Plain comment";
  let zip = await readZip(await workbookBytes(b));
  const comments = Object.keys(zip.files).find((p) =>
    /^xl\/comments\d+\.xml$/u.test(p),
  );
  let text = await zip.file(comments).async("string");
  text = text.replace(
    /<text>[\s\S]*?<\/text>/u,
    "<text><t>Plain comment</t></text>",
  );
  zip.file(comments, text);
  const bytes = await zip.generateAsync({ type: "nodebuffer" }),
    { source, result } = await extract(t, "用例.xlsx", bytes, {
      excelCells: true,
    });
  assert.equal(result.sha256, fileHash(source));
  assert.equal(
    result.segments.find((s) => s.anchor === "sheet:Hidden/comment:A1").content,
    "Plain comment",
  );
  assert.ok(!result.segments.some((s) => s.anchor === "sheet:Hidden/cell:B1"));
  assert.equal(
    result.segments.find((s) => s.anchor === "sheet:Hidden/cell:C2").content,
    "=1+1",
  );
  assert.equal(result.inventory_status, "partial");
  assert.ok(result.segments.some((s) => s.content === "hidden"));
});
for (const absolute of [false, true])
  test("Excel alternate comment part names: " + absolute, async (t) => {
    const b = new ExcelJS.Workbook(),
      s = b.addWorksheet("Cases");
    s.getCell("A1").value = "Case";
    s.getCell("A1").note = "中文批注";
    const zip = await readZip(await workbookBytes(b)),
      rel = "xl/worksheets/_rels/sheet1.xml.rels",
      old = "xl/comments1.xml",
      target = "xl/comments/comment1.xml";
    zip.file(target, await zip.file(old).async("nodebuffer"));
    zip.remove(old);
    zip.file(
      rel,
      (await zip.file(rel).async("string")).replace(
        'Target="../comments1.xml"',
        'Target="' +
          (absolute
            ? "/xl/comments/comment1.xml"
            : "../comments/comment1.xml") +
          '"',
      ),
    );
    const { result } = await extract(
      t,
      "comments.xlsx",
      await zip.generateAsync({ type: "nodebuffer" }),
      { excelCells: true },
    );
    assert.equal(
      result.segments.find((s) => s.kind === "note").content,
      "中文批注",
    );
  });
test("Word extracts tables, headers, comments, text boxes and diagram review inventory", async (t) => {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>正文</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>跨列条件</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>文本框</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r></w:p></w:body></w:document>',
  );
  zip.file(
    "word/header1.xml",
    '<w:hdr xmlns:w="urn:word"><w:p><w:r><w:t>页眉</w:t></w:r></w:p></w:hdr>',
  );
  zip.file(
    "word/comments.xml",
    '<w:comments xmlns:w="urn:word"><w:comment><w:p><w:r><w:t>评审批注</w:t></w:r></w:p></w:comment></w:comments>',
  );
  const { result } = await extract(
    t,
    "需求.docx",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  for (const word of ["正文", "跨列条件", "文本框", "页眉", "评审批注"])
    assert.ok(
      result.segments.some((s) => s.content.includes(word)),
      word,
    );
  assert.ok(
    result.segments.some(
      (s) => s.kind === "table" && s.content.includes("col:2=跨列条件"),
    ),
  );
  assert.equal(result.inventory_status, "partial");
});
test("PowerPoint preserves slide, table and notes inventory and demands layout review", async (t) => {
  const zip = new JSZip();
  zip.file("ppt/presentation.xml", '<p:presentation xmlns:p="urn:p"/>');
  zip.file(
    "ppt/slides/slide1.xml",
    '<p:sld xmlns:p="urn:p" xmlns:a="urn:a"><p:spTree><p:graphicFrame><p:cNvPr id="9"/><a:tbl><a:tr><a:tc><a:p><a:r><a:t>表格状态</a:t></a:r></a:p></a:tc></a:tr></a:tbl></p:graphicFrame></p:spTree></p:sld>',
  );
  zip.file(
    "ppt/notesSlides/notesSlide1.xml",
    '<p:notes xmlns:p="urn:p" xmlns:a="urn:a"><a:p><a:r><a:t>讲者备注</a:t></a:r></a:p></p:notes>',
  );
  const { result } = await extract(
    t,
    "需求.pptx",
    await zip.generateAsync({ type: "nodebuffer" }),
  );
  assert.ok(
    result.segments.some(
      (s) =>
        s.anchor === "slide:1/shape:9/row:1" && s.content.includes("表格状态"),
    ),
  );
  assert.ok(
    result.segments.some((s) => s.kind === "note" && s.content === "讲者备注"),
  );
  assert.equal(result.inventory_status, "partial");
});
test("PDF reads text with bundled font data while retaining page-level visual obligations", async (t) => {
  const { result } = await extract(t, "需求.pdf", pdfFixture());
  assert.match(
    result.segments.find((s) => s.kind === "text").content,
    /Synthetic PDF text/u,
  );
  assert.ok(
    result.segments.some(
      (s) => s.anchor === "page:1/visual" && s.read_status === "needs-review",
    ),
  );
  assert.equal(result.inventory_status, "partial");
});
test("unsupported, empty, overwrite and hostile XML inputs fail explicitly", async (t) => {
  await assert.rejects(extract(t, "empty.txt", ""));
  await assert.rejects(extract(t, "binary.bin", Buffer.from([1, 2, 3])));
  const root = temp(t),
    p = path.join(root, "source.txt");
  writeBytes(p, "Original");
  await assert.rejects(extractSource(p, "SRC-001", p));
  assert.equal(fs.readFileSync(p, "utf8"), "Original");
  assert.throws(() =>
    parseXml('<!DOCTYPE x [<!ENTITY y SYSTEM "file:///secret">]><x>&y;</x>'),
  );
});
test("distribution inventory excludes source, tests and node_modules", () => {
  const paths = packagePaths();
  assert.ok(BIN_FILES.every((n) => paths.includes("bin/" + n)));
  assert.ok(
    !paths.some(
      (p) =>
        p.includes("/scripts/") ||
        /^(tooling|tests|node_modules|\.git)\//u.test(p),
    ),
  );
});
test("runtime record checks every distributed dependency file", (t) => {
  const root = temp(t);
  fs.cpSync(path.join(ROOT, "bin"), path.join(root, "bin"), {
    recursive: true,
  });
  assert.deepEqual(runtimeErrors(root), []);
  for (const name of BIN_FILES.filter((n) => n !== "runtime.json")) {
    const p = path.join(root, "bin", name),
      bytes = fs.readFileSync(p);
    fs.appendFileSync(p, "tamper");
    assert.ok(runtimeErrors(root).some((s) => s.includes(name)));
    fs.writeFileSync(p, bytes);
  }
});
test("CLI keeps version/help and argument error contracts", () => {
  const cli = path.join(ROOT, "tooling/runtime/cli.mjs");
  for (const args of [["--version"], ["--help"]])
    assert.equal(
      spawnSync(process.execPath, [cli, ...args], {
        encoding: "utf8",
        windowsHide: true,
      }).status,
      0,
    );
  assert.equal(
    spawnSync(process.execPath, [cli, "unknown-command"], {
      encoding: "utf8",
      windowsHide: true,
    }).status,
    2,
  );
});

test("runtime source contract ignores instruction/plugin-version changes but detects source/schema/dependency changes", (t) => {
  const root = temp(t);
  for (const n of [
    "tooling/runtime",
    "skills",
    "tooling/build.mjs",
    "package.json",
    "package-lock.json",
    "THIRD_PARTY_NOTICES.md",
  ]) {
    fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true });
    fs.cpSync(path.join(ROOT, n), path.join(root, n), { recursive: true });
  }
  const before = contract(root);
  writeBytes(path.join(root, "skills/runtime-tool.md"), "changed instructions");
  const p = path.join(root, "package.json"),
    pkg = loadJson(p);
  pkg.version = "9.9.9";
  writeBytes(p, JSON.stringify(pkg));
  const lock = loadJson(path.join(root, "package-lock.json"));
  lock.version = "9.9.9";
  lock.packages[""].version = "9.9.9";
  writeBytes(path.join(root, "package-lock.json"), JSON.stringify(lock));
  assert.equal(contract(root), before);
  pkg.dependencies.exceljs = "0.0.0";
  writeBytes(p, JSON.stringify(pkg));
  assert.notEqual(contract(root), before);
  pkg.dependencies.exceljs = "4.4.0";
  writeBytes(p, JSON.stringify(pkg));
  assert.equal(contract(root), before);
  fs.appendFileSync(
    path.join(root, "tooling/runtime/core.mjs"),
    "\n// changed source\n",
  );
  assert.notEqual(contract(root), before);
});

test("package validates exact inventory, hashes, missing dependencies and unsafe entries", async (t) => {
  const root = temp(t),
    archive = path.join(root, "plugin.zip");
  await buildPackage(archive);
  assert.equal((await validateArchive(archive)).runtime_version, VERSION);
  for (const mutate of [
    (z) => z.file("node_modules/unexpected.js", "bad"),
    (z) => z.remove("bin/pdf.worker.mjs"),
    (z) => z.file("bin/wewo-qa.mjs", "changed"),
    (z) => z.file("../README.md", "unsafe"),
  ]) {
    const zip = await readZip(archive);
    mutate(zip);
    const bad = path.join(root, "bad.zip");
    writeBytes(bad, await zip.generateAsync({ type: "nodebuffer" }));
    await assert.rejects(validateArchive(bad));
  }
});

test("maintainer UI benchmark derives all four obligations and preserves the original capture", (t) => {
  const input = path.join(temp(t), "capture.json"),
    output = path.join(temp(t), "result");
  const before = {
      subject: "SYNTHETIC-O1",
      state: "Ready",
      incoming: 0,
      reserved: 2,
      binding: ["P1", "P2"],
    },
    after = { ...before, state: "InTransit", incoming: 2 };
  writeBytes(
    input,
    JSON.stringify([
      {
        mode: "correct",
        repeat: 1,
        before,
        after,
        before_at: "2026-11-30T10:00:00Z",
        after_at: "2026-11-30T10:01:00Z",
      },
      {
        mode: "bad-reserved",
        repeat: 1,
        before,
        after: { ...after, reserved: 1 },
        before_at: "2026-11-30T10:00:00Z",
        after_at: "2026-11-30T10:01:00Z",
      },
    ]),
  );
  const result = benchmarkUi({ capture: input, output });
  assert.deepEqual(
    result.results.map((r) => r.status),
    ["passed", "failed"],
  );
  assert.equal(
    result.results[1].checks.find((c) => c.field === "reserved").status,
    "failed",
  );
  assert.equal(result.source_sha256, fileHash(input));
});

test("maintainer paired design replay leaves the source baseline unchanged", async (t) => {
  const artifacts = temp(t),
    p = path.join(artifacts, ".qa-state/design.json");
  writeBytes(p, JSON.stringify(fixture()));
  const hash = fileHash(p),
    output = path.join(temp(t), "paired");
  const summary = benchmarkDesign({
    baseline: ROOT,
    candidate: ROOT,
    artifacts,
    output,
    repeat: 1,
  });
  assert.equal(fileHash(p), hash);
  assert.equal(summary.repeat, 1);
  assert.ok(summary.median_seconds.baseline > 0);
  assert.ok(summary.median_seconds.candidate > 0);
});

test("PDF embedded images remain inspectable without native rendering libraries", async (t) => {
  const { root, result } = await extract(
    t,
    "扫描与文字.pdf",
    pdfFixture({ image: true }),
  );
  const image = result.segments.find((s) => s.kind === "image");
  assert.ok(image?.asset_paths?.length);
  const png = PNG.sync.read(
    fs.readFileSync(path.join(root, image.asset_paths[0])),
  );
  assert.equal(png.width, 2);
  assert.equal(png.height, 1);
  assert.deepEqual([...png.data], [255, 0, 0, 255, 0, 255, 0, 255]);
  assert.equal(image.read_status, "needs-review");
});
