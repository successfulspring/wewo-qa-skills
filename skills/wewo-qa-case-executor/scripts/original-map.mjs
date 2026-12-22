import path from "node:path";
import { XMLParser, XMLBuilder } from "fast-xml-parser";
import {
  sha256,
  parseJson,
  ValidationFailure,
  readBytes,
} from "../../../tooling/runtime/core.mjs";
import { JSZip, readZip, parseXml } from "../../../tooling/runtime/office.mjs";
import {
  routingSheets,
  originalTitle,
  legacySheet,
  zenFiles,
} from "../../../tooling/runtime/xmind.mjs";

function spreadsheetTree({ m, t, sources }, books) {
  const ids = new Set(books.map((b) => b.source_id));
  const nodes = [];
  for (const item of m.intake.items) {
    const refs = item.source_refs.filter((ref) => ids.has(ref.split("#")[0]));
    if (!refs.length || item.disposition === "context") continue;
    nodes.push({
      class: "topic",
      id: sha256("row/" + item.id).slice(0, 26),
      title: (item.original_id || item.id) + "  " + item.title,
      notes: {
        plain: {
          content: refs.map((ref) => ref + "  " + sources.get(ref)).join("\n"),
        },
      },
    });
  }
  if (!nodes.length) return [];
  const title = t("按 Excel 原始用例整理", "From supplied Excel cases");
  return [
    {
      class: "sheet",
      id: sha256(title).slice(0, 26),
      title,
      rootTopic: {
        class: "topic",
        id: sha256(title + "/root").slice(0, 26),
        title,
        children: { attached: nodes },
      },
    },
  ];
}

// Preserve the ordered XML, namespace declarations, links and embedded resources.
function legacyMap(xml, routes, extra, t, stamp) {
  parseXml(xml);
  const options = {
    preserveOrder: true,
    ignoreAttributes: false,
    attributeNamePrefix: "@",
    trimValues: false,
    parseTagValue: false,
    parseAttributeValue: false,
    cdataPropName: "#cdata",
    commentPropName: "#comment",
  };
  const parser = new XMLParser(options),
    doc = parser.parse(xml);
  const content = doc.find((e) => e["xmap-content"])?.["xmap-content"];
  const originals = content?.filter((n) => n.sheet) ?? [];
  if (!originals.length)
    throw new ValidationFailure(["Missing original XMind sheets"]);
  const convert = (sheets) =>
    parser.parse(
      "<root>" + sheets.map((s) => legacySheet(s, stamp)).join("") + "</root>",
    )[0].root;
  originals.forEach(({ sheet }, index) => {
    let node = sheet.find((n) => n.title);
    if (!node) {
      node = { title: [] };
      sheet.push(node);
    }
    node.title = [
      {
        "#text": originalTitle(
          t,
          index,
          originals.length + extra.length,
          node.title[0]?.["#text"],
        ),
      },
    ];
  });
  extra.forEach(
    (s, i) =>
      (s.title = originalTitle(
        t,
        originals.length + i,
        originals.length + extra.length,
        s.title,
      )),
  );
  content.splice(content.indexOf(originals[0]), 0, ...convert(routes));
  if (extra.length) content.push(...convert(extra));
  const result = new XMLBuilder(options).build(doc);
  parseXml(result);
  return result;
}

export async function externalMaps(view, manifestPath) {
  const { m, t, sources } = view;
  const books = m.intake.workbooks.filter((w) => w.role !== "reference");
  const minds = books.filter(
    (w) => path.extname(w.path).toLowerCase() === ".xmind",
  );
  const excel = books.filter((w) => !minds.includes(w));
  const notes = [];
  const topics = [...sources.keys()].filter(
    (ref) =>
      minds.some((w) => ref.startsWith(w.source_id + "#")) &&
      /\/topic:[^/]+$/u.test(ref),
  );
  const branches = new Set(
    topics.map(
      (ref) =>
        ref
          .slice(0, ref.lastIndexOf("/topic:"))
          .match(/^(.+\/topic:[^/]+)/u)?.[1],
    ),
  );
  const leaves = new Set(topics.filter((ref) => !branches.has(ref)));
  for (const i of m.intake.items.filter((i) => i.disposition === "context"))
    for (const ref of i.source_refs)
      if (leaves.has(ref))
        notes.push({
          id: i.original_id || i.id,
          title: sources.get(ref),
          path: [],
          reason: i.reason,
          source_refs: [ref],
        });
  const routes = routingSheets({ ...view, notes });
  const result = new Map();
  // Independent archives can reuse topic IDs, resource names or XML namespaces.
  for (const [index, book] of (minds.length ? minds : [null]).entries()) {
    const extra = spreadsheetTree(view, excel);
    let zip = new JSZip();
    if (book) {
      const bytes = readBytes(
        path.resolve(path.dirname(manifestPath), book.path),
      );
      if (sha256(bytes) !== book.sha256)
        throw new ValidationFailure(["Original XMind changed: " + book.path]);
      zip = await readZip(bytes);
    }
    const json = zip.file("content.json");
    if (book && !json) {
      const xml = zip.file("content.xml");
      if (!xml) throw new ValidationFailure(["Missing XMind content"]);
      zip.file(
        "content.xml",
        legacyMap(
          await xml.async("string"),
          routes,
          extra,
          t,
          String(Date.parse(m.generated_at)),
        ),
      );
    } else {
      const data = json ? parseJson(await json.async("string")) : [];
      const originals = [...(Array.isArray(data) ? data : [data]), ...extra];
      originals.forEach(
        (s, i) => (s.title = originalTitle(t, i, originals.length, s.title)),
      );
      for (const [file, value] of Object.entries(
        zenFiles([...routes, ...originals]),
      ))
        if (file === "content.json" || !zip.file(file)) zip.file(file, value);
    }
    const suffix = minds.length > 1 ? "." + (index + 1) : "";
    result.set(
      "test-points.classified" + suffix + ".xmind",
      await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }),
    );
  }
  return result;
}
