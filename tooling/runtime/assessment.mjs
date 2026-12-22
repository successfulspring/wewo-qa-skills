import { byId, unique } from "./core.mjs";
import {
  outputLanguage,
  translator,
  FEASIBILITY,
} from "../../skills/wewo-qa-case-designer/scripts/labels.mjs";
export const blockedInputItems = (m, suite, targets) =>
  (m.intake?.items ?? []).filter(
    (i) =>
      i.disposition === "blocked" &&
      (!i.suite_membership?.length || i.suite_membership.includes(suite)) &&
      (!i.target_ids?.length || i.target_ids.some((t) => targets.includes(t))),
  );
export const assessment = (c, t, language = "zh-CN") =>
  c.automation.find((a) => a.target_id === t) ?? {
    feasibility: "unprepared",
    candidate_route: "none",
    runtime_requirement_refs: [],
    reason:
      language === "en"
        ? "Business cases are reviewed; execution methods and evidence are not prepared yet."
        : "业务用例已明确，执行方式和证据尚未准备。",
  };

export function selectedPairs(m, suite, targets) {
  return m.cases
    .filter((c) => c.suite_membership.includes(suite))
    .flatMap((c) =>
      c.applicable_targets
        .filter((t) => targets.includes(t))
        .map((t) => [c, t, assessment(c, t, m.project.output_language)]),
    );
}

export const runtimeIds = (c, t) =>
  unique([
    ...c.runtime_requirement_refs,
    ...assessment(c, t).runtime_requirement_refs,
    ...c.assertions
      .filter((a) => a.target_ids.includes(t))
      .flatMap((a) => a.runtime_requirement_refs ?? []),
  ]);

const tr = (m) => (outputLanguage(m) === "en" ? (_, en) => en : (zh) => zh);

const sourceIndex = (m) =>
  new Map(
    m.sources.flatMap((s) =>
      s.excerpts.map((x) => [s.id + "#" + x.anchor, x.content]),
    ),
  );
function ancestors(ref, sources) {
  const [source, ...tail] = ref.split("#"),
    parts = tail.join("#").split("/"),
    names = [];
  let prefix = source + "#";
  for (const part of parts.slice(0, -1)) {
    prefix += (prefix.endsWith("#") ? "" : "/") + part;
    if (sources.has(prefix) && /^(sheet|topic):/.test(part))
      names.push(sources.get(prefix));
  }
  return names;
}
export function pointLookup(m, sources = sourceIndex(m)) {
  const tree = treeIndex(m),
    items = new Map(
      m.intake?.items.filter((i) => i.case_id).map((i) => [i.case_id, i]),
    );
  return (c) => {
    const i = items.get(c.id);
    if (i?.points)
      return i.points.map((p) => ({
        ...p,
        title: sources.get(p.source_ref),
        path: ancestors(p.source_ref, sources),
      }));
    if (c.test_point_refs.length)
      return c.test_point_refs.map((id) => ({
        id,
        title: tree[id].title,
        path: tree[id].path,
        assertion_ids: c.assertions
          .filter((a) => a.test_point_refs.includes(id))
          .map((a) => a.id),
      }));
    return [
      {
        id: i?.original_id || c.id,
        title: c.title,
        path: [],
        assertion_ids: c.assertions.map((a) => a.id),
      },
    ];
  };
}
function treeIndex(m) {
  const tree = Object.create(null);
  function index(node, path) {
    if (!node.children.length) tree[node.id] = { title: node.title, path };
    else for (const child of node.children) index(child, [...path, node.title]);
  }
  if (m.tree) index(m.tree, []);
  return tree;
}

export function assessmentView(m, suite, targets) {
  const t = tr(m),
    sources = sourceIndex(m),
    pointsFor = pointLookup(m, sources);
  const types = {
    ...translator(outputLanguage(m)).labels(FEASIBILITY),
    unprepared: t("待评估", "Not assessed"),
    blocked: t("待澄清", "Needs clarification"),
  };

  const questions = new Map(),
    entries = [],
    requirements = new Map();
  for (const i of blockedInputItems(m, suite, targets)) {
    if (!questions.has(i.reason)) questions.set(i.reason, []);
    questions
      .get(i.reason)
      .push({ ...i, path: ancestors(i.source_refs[0], sources) });
  }
  const reqs = byId(m.runtime_requirements);
  for (const [c, target, a] of selectedPairs(m, suite, targets)) {
    const type = a.feasibility,
      id = c.id,
      points = pointsFor(c);
    const ids =
      type === "conditional"
        ? runtimeIds(c, target).filter(
            (ref) =>
              a.runtime_requirement_refs.includes(ref) ||
              (reqs[ref].scope !== "run" &&
                !reqs[ref].sensitive &&
                reqs[ref].collection === "user-input"),
          )
        : [];
    if (type === "conditional" && !ids.length)
      ids.push(...runtimeIds(c, target));
    for (const ref of ids) {
      if (!requirements.has(ref)) requirements.set(ref, []);
      requirements.get(ref).push(id + " / " + target);
    }
    entries.push({
      id,
      target,
      type,
      points,
      ids,
      title: c.title,
      reason:
        a.condition ||
        a.reason ||
        t("按已评审的步骤及预期核对", "Check reviewed steps and outcomes"),
      actions: c.steps.map((s) => s.action).join("\n"),
      expected: c.assertions.map((a) => a.expected).join("\n"),
    });
  }
  const inScope = (i) =>
    (!i.suite_membership?.length || i.suite_membership.includes(suite)) &&
    (!i.target_ids?.length || i.target_ids.some((id) => targets.includes(id)));
  for (const i of [
    ...(m.exclusions ?? []),
    ...(m.intake?.items ?? []).filter(
      (i) => i.disposition === "excluded" && inScope(i),
    ),
  ]) {
    entries.push({
      id: i.id,
      target: "",
      type: "manual",
      excluded: true,
      ids: [],
      title: i.title ?? i.description,
      reason: i.reason,
      points: [
        {
          id: i.original_id || i.id,
          title: i.title ?? i.description,
          path: ancestors(i.source_refs[0] ?? "", sources),
        },
      ],
    });
  }

  return { m, t, sources, types, questions, entries, requirements, reqs };
}
