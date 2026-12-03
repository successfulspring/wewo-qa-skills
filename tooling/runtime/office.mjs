import Workbook from "exceljs/lib/doc/workbook.js";
import path from "node:path";
import JSZip from "jszip";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { ValidationFailure, readBytes } from "./core.mjs";
export const ExcelJS = { Workbook };
export { JSZip };
export async function readZip(p) {
  const zip = await JSZip.loadAsync(typeof p === "string" ? readBytes(p) : p);
  const files = Object.values(zip.files);
  for (const f of files) {
    const original = f.unsafeOriginalName ?? f.name;
    if (
      original.startsWith("/") ||
      original.includes("\\") ||
      original.includes(":") ||
      original.split("/").includes("..")
    )
      throw new ValidationFailure(["unsafe archive entry: " + original]);
  }
  if (
    files.length > 20000 ||
    files.reduce((n, f) => n + (f._data?.uncompressedSize ?? 0), 0) >
      256 * 1024 * 1024
  )
    throw new ValidationFailure(["archive exceeds extraction safety limits"]);
  return zip;
}
export function parseXml(text, { ordered = false } = {}) {
  if (/<!DOCTYPE|<!ENTITY/iu.test(text))
    throw new ValidationFailure([
      "XML DTD/entity declarations are not supported",
    ]);
  if (XMLValidator.validate(text) !== true)
    throw new ValidationFailure(["invalid XML"]);
  return new XMLParser({
    preserveOrder: ordered,
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: false,
    processEntities: true,
  }).parse(text);
}
export async function loadExcel(p) {
  try {
    const zip = await readZip(p);
    // OOXML permits absolute package targets and arbitrary comment part names.
    // ExcelJS 4.4 expects its own relative names. Normalize only an in-memory
    // copy so source bytes, hashes, comment contents and provenance stay intact.
    let changed = false,
      index = 800000;
    for (const entry of Object.values(zip.files).filter((f) =>
      /^xl\/worksheets\/_rels\/[^/]+\.rels$/u.test(f.name),
    )) {
      const original = await entry.async("string");
      const replacements = new Map();
      for (const match of original.matchAll(/<Relationship\b[^>]*\/?\s*>/gu)) {
        const tag = match[0];
        const rel = parseXml("<root>" + tag + "</root>").root.Relationship;
        const kind = rel["@Type"]?.split("/").at(-1);
        if (!["comments", "vmlDrawing"].includes(kind)) continue;
        const target = rel["@Target"];
        const source = target.startsWith("/")
          ? target.slice(1)
          : path.posix.normalize("xl/worksheets/" + target);
        if (!zip.file(source))
          throw new ValidationFailure([
            "missing Excel comment/drawing part: " + source,
          ]);
        const expected =
          kind === "comments"
            ? /^\.\.\/comments\d+\.xml$/u
            : /^\.\.\/drawings\/vmlDrawing\d+\.vml$/u;
        if (expected.test(target)) {
          if (kind === "comments") {
            const prior = await zip.file(source).async("string");
            const content = prior.replace(
              /<text>(\s*<t(?:\s[^>]*)?>[\s\S]*?<\/t>\s*)<\/text>/gu,
              "<text><r>$1</r></text>",
            );
            if (content !== prior) {
              zip.file(source, content);
              changed = true;
            }
          }
          continue;
        }
        let name;
        do {
          index++;
          name =
            kind === "comments"
              ? `xl/comments${index}.xml`
              : `xl/drawings/vmlDrawing${index}.vml`;
        } while (zip.file(name));
        let content = await zip.file(source).async("string");
        if (kind === "comments") {
          // Plain OOXML comment text is as valid as rich-text runs; ExcelJS only
          // reads runs. Preserve the literal text by supplying that equivalent form.
          content = content.replace(
            /<text>(\s*<t(?:\s[^>]*)?>[\s\S]*?<\/t>\s*)<\/text>/gu,
            "<text><r>$1</r></text>",
          );
        }
        zip.file(name, content);
        replacements.set(
          tag,
          tag.replace(
            /\bTarget=(['"])[^'"]*\1/u,
            'Target="../' + name.slice(3) + '"',
          ),
        );
      }
      if (replacements.size) {
        let text = original;
        for (const [a, b] of replacements) text = text.replace(a, b);
        zip.file(entry.name, text);
        changed = true;
      }
    }
    const b = new ExcelJS.Workbook();
    await b.xlsx.load(
      changed ? await zip.generateAsync({ type: "nodebuffer" }) : readBytes(p),
      { ignoreNodes: ["dataValidations"] },
    );
    return b;
  } catch (e) {
    throw new ValidationFailure([
      "cannot read Excel workbook " + p + ": " + e.message,
    ]);
  }
}
export function cellText(cell, { formulas = false } = {}) {
  const v = cell?.value;
  if (v === null || v === undefined) return "";
  if (v instanceof Date)
    return v
      .toISOString()
      .replace("T", " ")
      .replace(/\.000Z$/u, "");
  if (typeof v === "object") {
    if (v.formula !== undefined || v.sharedFormula !== undefined) {
      if (!formulas)
        throw new ValidationFailure([
          cell.address + ": formulas are not allowed in editable case fields",
        ]);
      return "=" + cell.formula;
    }
    if (v.richText) return v.richText.map((x) => x.text).join("");
    if (v.text !== undefined) return v.text;
    if (v.error) return v.error;
    throw new ValidationFailure([
      cell.address + ": unsupported Excel cell value",
    ]);
  }
  return typeof v === "boolean" ? (v ? "True" : "False") : String(v);
}
export function textCell(cell, v) {
  const s = v == null ? "" : String(v);
  if ([...s].length > 32767)
    throw new ValidationFailure([
      cell.address + ": Excel cell exceeds 32767 characters; split the content",
    ]);
  cell.value = s;
}
export const displayUnits = (s) =>
  [...String(s)].reduce(
    (n, c) =>
      n +
      (/\p{Mark}/u.test(c)
        ? 0
        : /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3ffff}]/u.test(
              c,
            )
          ? 2
          : 1),
    0,
  );
export function wrappedLines(value, width) {
  const cap = Math.max(1, width - 2);
  let total = 0;
  for (const line of String(value ?? "").split("\n")) {
    let lines = 1,
      used = 0,
      gap = 0;
    for (const token of line.match(/\s+|\S+/gu) ?? []) {
      const units = displayUnits(token);
      if (/^\s+$/u.test(token)) {
        gap = used ? units : 0;
        continue;
      }
      if (used && used + gap + units > cap) {
        lines++;
        used = 0;
      } else used += gap;
      if (units > cap) {
        const chunks = Math.ceil(units / cap);
        lines += chunks - 1;
        used = units - (chunks - 1) * cap;
      } else used += units;
      gap = 0;
    }
    total += lines;
  }
  return total;
}
export function addTable(
  book,
  name,
  headers,
  rows,
  widths = {},
  choices = {},
  { headerRow = 1 } = {},
) {
  const sheet = book.addWorksheet(name, {
    views: [{ state: "frozen", ySplit: headerRow, showGridLines: false }],
    pageSetup: {
      orientation: "landscape",
      paperSize: 8,
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
      printTitlesRow: `1:${headerRow}`,
    },
  });
  const actualWidths = headers.map((h, i) => {
    const base = widths[h] ?? 24,
      longest = Math.max(1, ...rows.map((r) => wrappedLines(r[i], base)));
    return base >= 30 && longest > 15
      ? Math.min(Math.max(base, 110), base * Math.min(1.65, longest / 15))
      : base;
  });
  headers.forEach((h, i) => {
    const cell = sheet.getCell(headerRow, i + 1);
    textCell(cell, h);
    cell.font = {
      name: "Calibri",
      size: 11,
      bold: true,
      color: { argb: "FFFFFFFF" },
    };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF234E70" },
    };
    cell.alignment = { wrapText: true, vertical: "middle" };
    sheet.getColumn(i + 1).width = actualWidths[i];
  });
  sheet.getRow(headerRow).height = 32;
  rows.forEach((values, index) => {
    const r = index + headerRow + 1;
    let lines = 1;
    values.forEach((v, i) => {
      const cell = sheet.getCell(r, i + 1);
      textCell(cell, v);
      cell.font = { name: "Calibri", size: 11 };
      cell.alignment = { vertical: "top", wrapText: true };
      if (r % 2 === 0)
        cell.fill = {
          type: "pattern",
          pattern: "solid",
          fgColor: { argb: "FFF2F6FA" },
        };
      lines = Math.max(lines, wrappedLines(v, actualWidths[i]));
    });
    sheet.getRow(r).height = Math.min(409, Math.max(30, lines * 16 + 10));
  });
  sheet.autoFilter = {
    from: { row: headerRow, column: 1 },
    to: { row: headerRow + rows.length, column: headers.length },
  };
  for (const [h, options] of Object.entries(choices)) {
    const col = sheet.getColumn(headers.indexOf(h) + 1).letter;
    sheet.dataValidations.add(`${col}${headerRow + 1}:${col}1048576`, {
      type: "list",
      allowBlank: true,
      formulae: ['"' + options.join(",") + '"'],
      showErrorMessage: true,
      errorStyle: "stop",
      errorTitle: "Invalid value",
      error: "Choose a value from the dropdown list",
    });
  }
  return sheet;
}
export function readTable(book, name, headers, { headerRow = 1 } = {}) {
  const sheet = book.getWorksheet(name);
  if (!sheet) throw new ValidationFailure(["missing worksheet " + name]);
  const first = sheet.getRow(headerRow),
    actual = Array.from(
      { length: Math.max(first.cellCount, headers.length) },
      (_, i) => cellText(first.getCell(i + 1)),
    );
  if (JSON.stringify(actual) !== JSON.stringify(headers))
    throw new ValidationFailure([
      name + ": headers changed; preserve all template columns",
    ]);
  const rows = [];
  for (let r = headerRow + 1; r <= sheet.rowCount; r++) {
    const row = sheet.getRow(r);
    if (!row.hasValues) continue;
    for (let i = headers.length + 1; i <= row.cellCount; i++)
      if (row.getCell(i).value !== null)
        throw new ValidationFailure([name + ": unrecognized extra columns"]);
    rows.push(
      Object.fromEntries(
        headers.map((h, i) => [h, cellText(row.getCell(i + 1))]),
      ),
    );
  }
  return rows;
}
export async function workbookBytes(b) {
  const bytes = Buffer.from(await b.xlsx.writeBuffer()),
    zip = await readZip(bytes);
  let changed = false;
  // ExcelJS writes literal CR in cell text. XML readers normalize CR/CRLF to LF,
  // falsely marking our own source/reply cells as edited. Character references
  // preserve the authored text without relaxing human-edit comparison.
  for (const entry of Object.values(zip.files).filter((f) =>
    f.name.endsWith(".xml"),
  )) {
    const text = await entry.async("string");
    if (!text.includes("\r")) continue;
    const encoded = text.replace(
      /(<t(?:\s[^>]*)?>)([\s\S]*?)(<\/t>)/gu,
      (_, open, value, close) => open + value.replaceAll("\r", "&#13;") + close,
    );
    if (encoded !== text) {
      zip.file(entry.name, encoded);
      changed = true;
    }
  }
  return changed
    ? zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
    : bytes;
}
export const metaRows = (b) => {
  const sheet = b.getWorksheet("_baseline");
  if (!sheet) throw new ValidationFailure(["missing workbook baseline"]);
  const rows = [];
  sheet.eachRow((row) =>
    rows.push([cellText(row.getCell(1)), cellText(row.getCell(2))]),
  );
  return rows;
};
