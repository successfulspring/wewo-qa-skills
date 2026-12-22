import { sha256, questionRefs, walk } from "./core.mjs";
export const ROUTE_PREFIX = "wewoqaroute";
const xmlText = (s) =>
  String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
const element = (name, text) =>
  text === "" ? `<${name} />` : `<${name}>${xmlText(text)}</${name}>`;

// Both file formats use the same sheets, targets and point identifiers.
export function routingSheets(view, { draftLabel = "" } = {}) {
  const { m, t, entries, questions, reqs, types } = view;
  const seed = m.project.artifact_id ?? m.project.name;
  let n = 0;
  const node = (title, props = {}) => ({
    class: "topic",
    id: sha256(seed + "/routing/" + ++n).slice(0, 26),
    title,
    ...props,
  });
  const add = (parent, child) => {
    (parent.children ??= { attached: [] }).attached.push(child);
    return child;
  };
  const sheet = (title) => ({
    class: "sheet",
    title,
    id: ROUTE_PREFIX + sha256(seed + "/sheet/" + title).slice(0, 15),
    rootTopic: node(draftLabel + title + "  " + m.project.name, {
      id: ROUTE_PREFIX + sha256(seed + "/root/" + title).slice(0, 15),
      structureClass: "org.xmind.ui.logic.right",
    }),
  });
  const main = sheet(t("执行分流", "Execution routing"));
  const review = sheet(t("待澄清与说明", "Questions and notes"));
  const groups = new Map(),
    branches = new Map();
  const group = (type) => {
    if (!groups.has(type)) {
      const canvas = ["automatable", "conditional", "manual"].includes(type)
        ? main
        : review;
      groups.set(type, add(canvas.rootTopic, node(types[type] ?? type)));
    }
    return groups.get(type);
  };
  const put = (type, point, labels, notes) => {
    let dest = group(type);
    for (const title of point.path.filter(Boolean)) {
      const key = JSON.stringify([dest.id, title]);
      if (!branches.has(key)) branches.set(key, add(dest, node(title)));
      dest = branches.get(key);
    }
    add(
      dest,
      node(point.id + "  " + point.title, {
        labels: labels.filter(Boolean),
        notes: { plain: { content: notes.filter(Boolean).join("\n") } },
      }),
    );
  };
  const pending = new Set();
  for (const p of walk(m.tree))
    if (!p.children.length && p.status === "pending") {
      pending.add(p.id);
      put("blocked", { id: p.id, title: p.title, path: [] }, questionRefs(p), [
        p.notes,
      ]);
    }
  for (const q of m.questions ?? [])
    if (q.status === "open")
      put(
        "blocked",
        { id: q.id, title: q.description, path: [] },
        [],
        [q.impact, ...(q.source_refs ?? [])],
      );
  for (const type of ["automatable", "conditional", "manual", "unprepared"]) {
    for (const e of entries.filter((e) => e.type === type)) {
      for (const p of e.points) {
        if (pending.has(p.id)) continue;
        put(
          type,
          { ...p, path: [...p.path, e.target] },
          [e.id, ...e.ids],
          [
            e.reason,
            ...e.ids.map((id) => id + "  " + reqs[id].description),
            p.source_ref,
          ],
        );
      }
    }
  }
  for (const items of questions.values())
    for (const i of items) {
      put(
        "blocked",
        { id: i.original_id || i.id, title: i.title, path: i.path },
        [i.id],
        [i.reason, ...i.source_refs],
      );
    }
  for (const item of view.notes ?? [])
    put(t("说明", "Notes"), item, [], [item.reason, ...item.source_refs]);
  if (!main.rootTopic.children)
    main.rootTopic.notes = {
      plain: {
        content: t(
          "暂无已完成评估的测试点，请查看待澄清与说明。",
          "No assessed points yet. See Questions and notes.",
        ),
      },
    };
  return review.rootTopic.children ? [main, review] : [main];
}

export function originalTitle(t, index, total, name) {
  const title = t("原始脑图", "Original map");
  return total === 1
    ? title
    : title + " " + (index + 1) + (name ? "  " + name : "");
}

export function legacySheet(sheet, stamp) {
  function topic(n, root = false) {
    return (
      '<topic id="' +
      n.id +
      '" timestamp="' +
      stamp +
      '"' +
      (root ? ' structure-class="org.xmind.ui.logic.right"' : "") +
      ">" +
      element("title", n.title) +
      (n.notes
        ? "<notes>" + element("plain", n.notes.plain.content) + "</notes>"
        : "") +
      (n.labels?.length
        ? "<labels>" +
          n.labels.map((v) => element("label", v)).join("") +
          "</labels>"
        : "") +
      (n.children
        ? '<children><topics type="attached">' +
          n.children.attached.map((c) => topic(c)).join("") +
          "</topics></children>"
        : "") +
      "</topic>"
    );
  }
  return (
    '<sheet id="' +
    sheet.id +
    '" timestamp="' +
    stamp +
    '">' +
    topic(sheet.rootTopic, true) +
    element("title", sheet.title) +
    "</sheet>"
  );
}
export function zenFiles(sheets) {
  return {
    "content.json": JSON.stringify(sheets),
    "metadata.json": JSON.stringify({
      creator: { name: "Wewo QA" },
      dataStructureVersion: "2",
    }),
    "manifest.json": JSON.stringify({
      "file-entries": { "content.json": {}, "metadata.json": {} },
    }),
  };
}
