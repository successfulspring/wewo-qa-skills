import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { imageSize } from "image-size";
import { Parser as HTMLParser } from "htmlparser2";
import DOMMatrix from "@thednp/dommatrix";
import { PNG } from "pngjs";
import {
  ValidationFailure,
  ROOT,
  readBytes,
  sha256,
  fileHash,
  writeBytes,
  parseJson,
  pyJson,
} from "../../../tooling/runtime/core.mjs";
import {
  readZip,
  parseXml,
  loadExcel,
  cellText,
} from "../../../tooling/runtime/office.mjs";

function xmlTree(text) {
  function nodes(ordered) {
    return ordered.flatMap((item) =>
      Object.entries(item)
        .filter(([k]) => k !== ":@" && !k.startsWith("?"))
        .map(([name, value]) =>
          name === "#text"
            ? { name: "#text", text: value, attrs: {}, children: [] }
            : {
                name,
                attrs: Object.fromEntries(
                  Object.entries(item[":@"] ?? {}).map(([k, v]) => [
                    k.replace(/^@/u, ""),
                    v,
                  ]),
                ),
                children: nodes(value),
              },
        ),
    );
  }
  return {
    name: "",
    attrs: {},
    children: nodes(parseXml(text, { ordered: true })),
  };
}
function* descend(n) {
  yield n;
  for (const c of n.children ?? []) yield* descend(c);
}
const textOf = (n) =>
  [...descend(n)]
    .filter((x) => x.name === "#text")
    .map((x) => x.text)
    .join("");
const escape = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const xmlString = (n) =>
  n.name === "#text"
    ? escape(n.text)
    : "<" +
      n.name +
      Object.entries(n.attrs)
        .map(([k, v]) => " " + k + '="' + escape(v) + '"')
        .join("") +
      ">" +
      n.children.map(xmlString).join("") +
      "</" +
      n.name +
      ">";
const contentOf = (n) =>
  [...descend(n)]
    .map((x) =>
      ["t", "instrText"].includes(x.name)
        ? textOf(x)
        : x.name === "tab"
          ? "\t"
          : ["br", "cr"].includes(x.name)
            ? "\n"
            : "",
    )
    .join("");

export function validateSourceCache(m, stateDir) {
  const errors = [];
  if (m.schema_version !== "3.3" && !(m.inventory ?? []).length) return errors;
  const cacheDir = path.join(stateDir, "source-cache"),
    visualTypes = new Set([
      "pdf",
      "image",
      "presentation",
      "spreadsheet",
      "xmind",
      "document",
    ]);
  for (const source of m.sources ?? []) {
    if (source.scope !== "included") continue;
    const cachePath = source.cache_path
      ? path.resolve(stateDir, source.cache_path)
      : path.join(cacheDir, source.id + ".json");
    if (!fs.existsSync(cachePath)) {
      if (source.cache_path)
        errors.push(source.id + ": declared source cache is missing");
      else if (m.schema_version === "3.3" && visualTypes.has(source.type))
        errors.push(
          source.id +
            ": local visual source requires a source-cache extraction before 3.3 delivery",
        );
      continue;
    }
    let cache;
    try {
      cache = parseJson(fs.readFileSync(cachePath, "utf8"));
    } catch (e) {
      errors.push(source.id + ": unreadable source cache: " + e.message);
      continue;
    }
    if (source.sha256 && cache.sha256 && source.sha256 !== cache.sha256)
      errors.push(source.id + ": source cache belongs to a different source");
    const inventory = m.inventory ?? [];
    for (const segment of cache.segments ?? []) {
      if (!["image", "table", "page"].includes(segment.kind)) continue;
      const ref = source.id + "#" + segment.anchor;
      const items = inventory.filter((item) =>
        (item.source_refs ?? []).includes(ref),
      );
      if (!items.length) {
        errors.push(
          source.id + ": source segment has no inventory item: " + segment.anchor,
        );
        continue;
      }
      if (
        !items.some((item) =>
          ["reviewed", "unreadable"].includes(item.review_status),
        )
      )
        errors.push(
          source.id +
            ": source segment inventory is not reviewed: " +
            segment.anchor,
        );
      for (const asset of segment.asset_paths ?? []) {
        const basename = path.basename(asset),
          referenced = items.some(
            (item) =>
              item.asset_ref &&
              (item.asset_ref === asset ||
                path.basename(item.asset_ref) === basename),
          );
        if (!referenced)
          errors.push(
            source.id +
              ": extracted asset is not referenced by inventory: " +
              asset,
          );
        if (!fs.existsSync(path.resolve(path.dirname(cachePath), asset)))
          errors.push(source.id + ": extracted asset is missing: " + asset);
      }
    }
  }
  return errors;
}

export function validateSourceSections(m, stateDir) {
  const errors = [];
  if (m.schema_version !== "3.6") return errors;
  for (const source of m.sources ?? []) {
    if (source.scope !== "included") continue;
    if (!/\.(md|markdown|txt)$/i.test(source.locator ?? "")) continue;
    const file = path.isAbsolute(source.locator)
      ? source.locator
      : path.resolve(stateDir, source.locator);
    if (!fs.existsSync(file)) continue;
    const headings = [];
    fs.readFileSync(file, "utf8")
      .split(/\r?\n/)
      .forEach((line, index) => {
        const match = line.match(/^##\s+(.+)$/);
        if (match)
          headings.push({ line: index + 1, title: match[1].trim() });
      });
    const sections = (m.inventory ?? []).filter(
      (item) => item.kind === "section",
    );
    for (const heading of headings) {
      const ref = source.id + "#line:" + heading.line;
      if (
        !sections.some((item) =>
          (item.source_refs ?? []).includes(ref),
        )
      )
        errors.push(
          source.id +
            ": document section is not inventoried: " +
            heading.title +
            " (" +
            ref +
            ")",
        );
    }
  }
  return errors;
}

export async function extractSource(
  source,
  sourceId,
  output,
  { excelCells = false } = {},
) {
  source = path.resolve(source);
  output = path.resolve(output);
  if (source === output)
    throw new ValidationFailure(["output must not overwrite the source"]);
  if (!/^SRC-\d{3,}$/u.test(sourceId))
    throw new ValidationFailure([
      "source-id must use SRC- followed by at least three digits",
    ]);
  const segments = [],
    warnings = [],
    data = readBytes(source),
    suffix = path.extname(source).toLowerCase();
  function add(anchor, kind, content, { asset = null, review = false } = {}) {
    if (!content.trim() && !asset) return;
    segments.push({
      id:
        "SEG-" +
        sourceId.replace(/^SRC-/u, "") +
        "-" +
        String(segments.length + 1).padStart(5, "0"),
      source_id: sourceId,
      anchor,
      kind,
      content,
      read_status: review ? "needs-review" : "read",
      ...(asset ? { asset_paths: [asset] } : {}),
    });
  }
  function asset(bytes, name) {
    const filename = sha256(bytes) + path.extname(name).toLowerCase(),
      folder = path.basename(output, path.extname(output)) + ".assets";
    writeBytes(path.join(path.dirname(output), folder, filename), bytes);
    return folder + "/" + filename;
  }
  async function archiveAssets(zip) {
    for (const f of Object.values(zip.files))
      if (/\.(png|jpe?g|gif|webp|bmp|svg|emf|wmf|tiff?)$/iu.test(f.name))
        add(
          "asset/" + f.name,
          "image",
          "Embedded image; inspect in its original context",
          { asset: asset(await f.async("nodebuffer"), f.name), review: true },
        );
  }
  if (data[0] === 0x50 && data[1] === 0x4b) {
    const zip = await readZip(data),
      names = Object.keys(zip.files);
    if (zip.file("content.json")) {
      const sheets = parseJson(await zip.file("content.json").async("string"));
      function topic(n, prefix) {
        const anchor = prefix + "/topic:" + String(n.id ?? segments.length),
          title = String(n.title ?? "");
        add(anchor, "topic", title || "Untitled topic; inspect its context", {
          review: !title.trim(),
        });
        for (const key of [
          "notes",
          "labels",
          "markers",
          "href",
          "image",
          "boundaries",
          "summaries",
          "extensions",
        ])
          if (n[key] && (!Array.isArray(n[key]) || n[key].length))
            add(
              anchor + "/" + key,
              key === "href" ? "link" : "note",
              pyJson(n[key]),
            );
        for (const [group, children] of Object.entries(n.children ?? {}))
          for (const child of children) topic(child, anchor + "/" + group);
      }
      sheets.forEach((s, i) => {
        const prefix = "sheet:" + (i + 1);
        add(prefix, "sheet", s.title ?? "");
        topic(s.rootTopic, prefix);
        for (const k of ["relationships", "notes", "extensions"])
          if (s[k]) add(prefix + "/" + k, "diagram", pyJson(s[k]));
      });
      await archiveAssets(zip);
    } else if (zip.file("content.xml")) {
      const root = xmlTree(await zip.file("content.xml").async("string"));
      function visit(n, prefix) {
        if (!n.name || n.name === "#text") {
          n.children.forEach((c) => visit(c, prefix));
          return;
        }
        const anchor =
          prefix + "/" + n.name + ":" + String(n.attrs.id ?? segments.length);
        if (n.name === "topic") {
          const title = n.children
            .filter((c) => c.name === "title")
            .map(textOf)
            .join("");
          add(anchor, "topic", title || "Untitled topic; inspect its context", {
            review: !title.trim(),
          });
        }
        if (
          [
            "notes",
            "labels",
            "marker-refs",
            "relationship",
            "boundary",
            "summary",
            "image",
            "extensions",
          ].includes(n.name)
        ) {
          add(
            anchor,
            ["relationship", "boundary", "summary"].includes(n.name)
              ? "diagram"
              : "note",
            xmlString(n),
          );
          return;
        }
        if (n.attrs.href) add(anchor + "/href", "link", n.attrs.href);
        n.children.forEach((c) => visit(c, anchor));
      }
      visit(root, "xmind");
      await archiveAssets(zip);
    } else if (zip.file("xl/workbook.xml")) {
      const book = await loadExcel(source);
      for (const sheet of book.worksheets) {
        sheet.eachRow((row) => {
          const cells = [];
          row.eachCell((cell) => {
            if (cell.isMerged && cell.master.address !== cell.address) return;
            if (cell.value !== null) cells.push(cell);
          });
          if (excelCells)
            for (const cell of cells)
              add(
                `sheet:${sheet.name}/cell:${cell.address}`,
                "table",
                cellText(cell, { formulas: true }),
                { review: cell.type === 6 },
              );
          else if (cells.length)
            add(
              `sheet:${sheet.name}/row:${row.number}`,
              "table",
              cells
                .map((c) => c.address + "=" + cellText(c, { formulas: true }))
                .join("\t"),
              { review: cells.some((c) => c.type === 6) },
            );
          row.eachCell((cell) => {
            if (cell.note) {
              const note =
                typeof cell.note === "string"
                  ? cell.note
                  : (cell.note.texts ?? []).map((t) => t.text).join("");
              add(`sheet:${sheet.name}/comment:${cell.address}`, "note", note);
            }
          });
        });
        if (sheet.model.merges?.length)
          add(
            `sheet:${sheet.name}/merges`,
            "note",
            sheet.model.merges.join(", "),
          );
        if (sheet.state !== "visible")
          add(`sheet:${sheet.name}/visibility`, "note", sheet.state);
      }
      await archiveAssets(zip);
      if (names.some((n) => n.startsWith("xl/drawings/")))
        add(
          "workbook-drawings",
          "diagram",
          "Inspect workbook drawings, charts and their relationships",
          { review: true },
        );
      warnings.push(
        "Formula cells are preserved as formulas; inspect original calculated values if they express a requirement.",
      );
    } else if (
      zip.file("word/document.xml") ||
      zip.file("ppt/presentation.xml")
    ) {
      const word = !!zip.file("word/document.xml"),
        prefix = word ? "word/" : "ppt/",
        trees = new Map();
      for (const n of names)
        if (n.startsWith(prefix) && n.endsWith(".xml"))
          trees.set(n, xmlTree(await zip.file(n).async("string")));
      if (word) {
        const body = [...descend(trees.get("word/document.xml"))].find(
          (n) => n.name === "body",
        );
        let tableIndex = 0;
        for (const table of body?.children.filter((n) => n.name === "tbl") ??
          []) {
          tableIndex++;
          let rowIndex = 0;
          for (const row of table.children.filter((n) => n.name === "tr")) {
            rowIndex++;
            const values = [];
            for (const cell of row.children.filter((n) => n.name === "tc")) {
              const span =
                  [...descend(cell)].find((n) => n.name === "gridSpan")?.attrs
                    .val ?? 1,
                text = cell.children
                  .filter((n) => n.name === "p")
                  .map(contentOf)
                  .join("\n");
              for (let i = 0; i < Number(span); i++) values.push(text);
            }
            add(
              `word/table:${tableIndex}/row:${rowIndex}`,
              "table",
              values.map((v, i) => `col:${i + 1}=${v}`).join("\t"),
            );
          }
        }
      } else {
        const slides = [...trees]
          .filter(([n]) => /^ppt\/slides\/slide\d+\.xml$/u.test(n))
          .sort(
            ([a], [b]) =>
              Number(a.match(/slide(\d+)/u)[1]) -
              Number(b.match(/slide(\d+)/u)[1]),
          );
        slides.forEach(([, tree], index) => {
          const i = index + 1,
            shapeTree = [...descend(tree)].find((n) => n.name === "spTree"),
            shapes =
              shapeTree?.children.filter((n) =>
                ["sp", "grpSp", "graphicFrame", "cxnSp", "pic"].includes(
                  n.name,
                ),
              ) ?? [];
          add(
            `slide:${i}/layout`,
            "slide",
            `Slide ${i}: ${shapes.length} shapes; inspect their spatial relationships`,
            { review: true },
          );
          for (const shape of shapes) {
            const id = [...descend(shape)].find((n) => n.name === "cNvPr")
              ?.attrs.id;
            for (const table of [...descend(shape)].filter(
              (n) => n.name === "tbl",
            ))
              table.children
                .filter((n) => n.name === "tr")
                .forEach((row, j) =>
                  add(
                    `slide:${i}/shape:${id}/row:${j + 1}`,
                    "table",
                    row.children
                      .filter((n) => n.name === "tc")
                      .map(
                        (cell, k) =>
                          `col:${k + 1}=` +
                          [...descend(cell)]
                            .filter((n) => n.name === "p")
                            .map(contentOf)
                            .join("\n"),
                      )
                      .join("\t"),
                  ),
                );
          }
        });
      }
      for (const [name, root] of trees) {
        [...descend(root)]
          .filter((n) => ["p", "comment"].includes(n.name))
          .forEach((block, i) =>
            add(
              `${name}/block:${i + 1}`,
              name.includes("notes") || name.includes("comments")
                ? "note"
                : "text",
              contentOf(block),
            ),
          );
        [...descend(root)]
          .filter((n) =>
            ["drawing", "pict", "graphicFrame", "cxnSp"].includes(n.name),
          )
          .forEach((v, i) =>
            add(`${name}/visual:${i + 1}`, "diagram", xmlString(v), {
              review: true,
            }),
          );
      }
      for (const name of names.filter((n) => n.endsWith(".rels"))) {
        const root = xmlTree(await zip.file(name).async("string"));
        [...descend(root)]
          .filter((n) => n.name === "Relationship")
          .forEach((r, i) => {
            if (r.attrs.TargetMode === "External")
              add(`${name}/external:${i + 1}`, "link", r.attrs.Target ?? "");
          });
      }
      await archiveAssets(zip);
      warnings.push(
        "OOXML text preserves part/block anchors; inspect the original layout for table relationships, diagrams and floating objects.",
      );
      add(
        "document-layout",
        "other",
        "Review original Office layout, including tables, merged cells and shape relationships",
        { review: true },
      );
    } else
      throw new ValidationFailure([
        "unsupported archive; provide a readable document export",
      ]);
  } else if (data.subarray(0, 5).toString() === "%PDF-") {
    globalThis.DOMMatrix ??= DOMMatrix;
    const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const bundled = path.join(ROOT, "bin/pdf-assets.zip"),
      assets = path.join(ROOT, "node_modules/pdfjs-dist"),
      assetZip = fs.existsSync(bundled) ? await readZip(bundled) : null;
    pdf.GlobalWorkerOptions.workerSrc = pathToFileURL(
      path.join(
        assetZip ? path.join(ROOT, "bin") : assets,
        assetZip ? "pdf.worker.mjs" : "legacy/build/pdf.worker.mjs",
      ),
    ).href;
    let doc, loading;
    try {
      loading = pdf.getDocument({
        data: new Uint8Array(data),
        isEvalSupported: false,
        useWasm: false,
        useWorkerFetch: false,
        ...(assetZip
          ? {
              BinaryDataFactory: class {
                async fetch({ kind, filename }) {
                  const folder = {
                    cMapUrl: "cmaps",
                    standardFontDataUrl: "standard_fonts",
                  }[kind];
                  const item = folder && assetZip.file(folder + "/" + filename);
                  if (!item)
                    throw new ValidationFailure([
                      "missing packaged PDF data: " + filename,
                    ]);
                  return item.async("uint8array");
                }
              },
            }
          : {}),
        isOffscreenCanvasSupported: false,
        useSystemFonts: false,
        standardFontDataUrl:
          pathToFileURL(path.join(assets, "standard_fonts")).href + "/",
        cMapUrl: pathToFileURL(path.join(assets, "cmaps")).href + "/",
        cMapPacked: true,
      });
      doc = await loading.promise;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i),
          text = await page.getTextContent();
        add(
          `page:${i}/text`,
          "text",
          text.items.map((t) => t.str + (t.hasEOL ? "\n" : "")).join(""),
        );
        add(
          `page:${i}/visual`,
          "page",
          "Render and inspect original page for scanned text, tables, layout and diagrams",
          { review: true },
        );
        const ops = await page.getOperatorList(),
          seen = new Set();
        let count = 0;
        for (let j = 0; j < ops.fnArray.length; j++) {
          if (
            ![
              pdf.OPS.paintImageXObject,
              pdf.OPS.paintInlineImageXObject,
            ].includes(ops.fnArray[j])
          )
            continue;
          const argument = ops.argsArray[j][0];
          let picture;
          if (typeof argument === "string") {
            if (seen.has(argument)) continue;
            seen.add(argument);
            picture = await new Promise((resolve) =>
              (argument.startsWith("g_") ? page.commonObjs : page.objs).get(
                argument,
                resolve,
              ),
            );
          } else picture = argument;
          if (!picture?.data) {
            warnings.push(
              `PDF page ${i}: an embedded image requires host rendering.`,
            );
            continue;
          }
          const png = new PNG({ width: picture.width, height: picture.height });
          for (let pixel = 0; pixel < picture.width * picture.height; pixel++) {
            const out = pixel * 4;
            if (picture.kind === 1) {
              const byte =
                  picture.data[
                    Math.floor(pixel / picture.width) *
                      Math.ceil(picture.width / 8) +
                      Math.floor((pixel % picture.width) / 8)
                  ],
                v = ((byte >> (7 - ((pixel % picture.width) % 8))) & 1) * 255;
              png.data.set([v, v, v, 255], out);
            } else if (picture.kind === 2)
              png.data.set(
                [
                  picture.data[pixel * 3],
                  picture.data[pixel * 3 + 1],
                  picture.data[pixel * 3 + 2],
                  255,
                ],
                out,
              );
            else png.data.set(picture.data.subarray(out, out + 4), out);
          }
          add(`page:${i}/image:${++count}`, "image", "Embedded PDF image", {
            asset: asset(PNG.sync.write(png), "image.png"),
            review: true,
          });
        }
        page.cleanup();
      }
    } catch (e) {
      if (e.name === "PasswordException")
        throw new ValidationFailure([
          "encrypted PDF requires an authorized decrypted export",
        ]);
      throw e;
    } finally {
      await loading?.destroy();
    }
    warnings.push(
      "Text extraction cannot certify visual completeness; every PDF page requires visual review.",
    );
  } else if (/\.(png|jpe?g|gif|webp|bmp|tiff?)$/iu.test(suffix)) {
    const picture = imageSize(data),
      type = picture.type === "jpg" ? "JPEG" : picture.type.toUpperCase();
    add(
      "image:1",
      "image",
      `${type} ${picture.width}x${picture.height}; visually transcribe text and relationships`,
      { asset: asset(data, path.basename(source)), review: true },
    );
  } else if (
    [".txt", ".md", ".csv", ".tsv", ".json", ".xml", ".html", ".htm"].includes(
      suffix,
    )
  ) {
    let content;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(data);
    } catch {
      try {
        content = new TextDecoder("gb18030", { fatal: true }).decode(data);
        warnings.push(
          "Decoded using GB18030; confirm original character encoding.",
        );
      } catch {
        throw new ValidationFailure([
          "cannot decode text; provide its encoding or a UTF-8 export",
        ]);
      }
    }
    if ([".html", ".htm"].includes(suffix)) {
      const parts = [],
        links = [],
        images = [];
      let hidden = 0;
      const parser = new HTMLParser(
        {
          onopentag(tag, attrs) {
            if (["script", "style"].includes(tag)) hidden++;
            if (
              ["p", "br", "div", "tr", "li", "h1", "h2", "h3", "h4"].includes(
                tag,
              )
            )
              parts.push("\n");
            if (tag === "a" && attrs.href) links.push(attrs.href);
            if (tag === "img") images.push(attrs);
          },
          onclosetag(tag) {
            if (["script", "style"].includes(tag))
              hidden = Math.max(0, hidden - 1);
          },
          ontext(text) {
            if (!hidden) parts.push(text);
          },
        },
        { decodeEntities: true },
      );
      parser.write(content);
      parser.end();
      add("html/text", "text", parts.join(""));
      links.forEach((s, i) => add("html/link:" + (i + 1), "link", s));
      images.forEach((s, i) =>
        add("html/image:" + (i + 1), "image", pyJson(s), { review: true }),
      );
      add(
        "html/layout",
        "page",
        "Inspect rendered HTML and linked requirement pages",
        { review: true },
      );
    } else
      content
        .split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u)
        .forEach((line, i) => add("line:" + (i + 1), "text", line));
  } else
    throw new ValidationFailure([
      "unsupported source type " +
        suffix +
        "; use a host reader or request a readable export",
    ]);
  if (!segments.length)
    throw new ValidationFailure([
      "source contains no extractable content; inspect the original before proceeding",
    ]);
  return {
    format_version: "1.0",
    source_id: sourceId,
    path: source,
    sha256: fileHash(source),
    inventory_status: segments.some((s) => s.read_status !== "read")
      ? "partial"
      : "complete",
    method: "bundled structural extraction",
    segments,
    warnings,
  };
}
