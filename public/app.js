const state = {
  data: null,
  selectedProjectId: null,
  selectedTaskId: null,
  openTaskIds: new Set(),
  openSubtaskKeys: new Set(),
  openHistoryEventIds: new Set(),
  openTaskContextIds: new Set(),
  initializedTaskDetailIds: new Set(),
};

const labels = {
  active: "作業中",
  stuck: "スタック",
  waiting_human: "判断待ち",
  planned: "予定",
  done: "作業完了（AI報告）",
  abandoned: "中止",
};

const SUBTASK_STATE_LABELS = {
  todo: "未着手",
  doing: "作業中",
  done: "作業完了（AI報告）",
  skipped: "スキップ",
};

const HISTORY_TYPE_LABELS = {
  started: "開始",
  progressed: "進捗",
  blocked: "スタック",
  decision_requested: "判断待ち",
  decision_made: "判断",
  resumed: "再開",
  handoff: "引き継ぎ",
  completed: "作業完了（AI報告）",
};

const HISTORY_PLAIN_SUMMARY_LABELS = {
  started: "始めたこと",
  progressed: "進んだこと",
  blocked: "止まっていること",
  decision_requested: "判断してほしいこと",
  decision_made: "決めたこと",
  resumed: "再開したこと",
  handoff: "引き継いだこと",
  completed: "完了したこと",
};
const IMPORTANT_HISTORY_TYPES = new Set([
  "decision_made",
  "decision_requested",
  "blocked",
  "handoff",
  "completed",
]);

const NOT_RECORDED = "まだ記録されていません";
const NOT_CONFIRMED = "確認できません";
const PLAIN_NOT_RECORDED = "平易な説明はまだ記録されていません";
const REFRESH_INTERVAL_MS = 10_000;
const REFRESH_INTERVAL_SECONDS = REFRESH_INTERVAL_MS / 1_000;
const REFRESH_EXPLANATION =
  `この画面は${REFRESH_INTERVAL_SECONDS}秒ごとにローカル記録を確認します。` +
  "進捗は、追跡中のAIがVibe Statusへ記録したときだけ変わります。" +
  "AIや会話へ常時接続せず、会話・コード・端末を自動監視しません。" +
  "別端末とは同期しません。";

const REQUIREMENT_STATUS_LABELS = {
  done: "完了（AI報告）",
  active: "作業中",
  not_started: "未着手",
  out_of_scope: "今回はやらない",
};

const REQUIREMENT_APPROVAL_LABELS = {
  human_approved: "人間が承認（申告）",
  ai_draft: "AI下書き・未承認",
  human_unapproved: "人間の言葉として記録・未承認",
};

function element(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) node.className = options.className;
  if (options.text !== undefined) node.textContent = options.text;
  if (options.type) node.type = options.type;
  if (options.href) node.href = options.href;
  if (options.target) node.target = options.target;
  if (options.rel) node.rel = options.rel;
  for (const child of children.filter(Boolean)) node.append(child);
  return node;
}

function relativeTime(value) {
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return "時刻不明";
  const minutes = Math.max(0, Math.floor((Date.now() - time) / 60_000));
  if (minutes < 1) return "たった今";
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}時間前`;
  return `${Math.floor(hours / 24)}日前`;
}

function badge(kind, text = labels[kind] || kind) {
  return element("span", { className: `badge badge-${kind}`, text });
}

function summaryBadges(summary) {
  const items = [];
  if (summary.waiting_human) items.push(badge("waiting_human", `判断待ち ${summary.waiting_human}`));
  if (summary.stuck) items.push(badge("stuck", `スタック ${summary.stuck}`));
  if (summary.errors) items.push(badge("error", `YAMLエラー ${summary.errors}`));
  if (summary.active) items.push(badge("active", `作業中 ${summary.active}`));
  if (summary.stale) items.push(badge("stale", `更新停止 ${summary.stale}`));
  if (summary.done) items.push(badge("done", `作業完了（AI報告） ${summary.done}`));
  return items;
}

function textOrPlaceholder(value, placeholder = NOT_RECORDED) {
  const text = typeof value === "string" ? value.trim() : "";
  return text || placeholder;
}

function isNonEmptyText(value) {
  return typeof value === "string" && Boolean(value.trim());
}

function requirementApprovalLabel(value) {
  return REQUIREMENT_APPROVAL_LABELS[value] || "出所はまだ記録されていません";
}

function taskRequirementContext(task) {
  if (task.requirement) {
    return element("p", {
      className: "task-requirement-context",
      text: `要件: ${task.requirement.id} ${task.requirement.title}`,
    });
  }
  if (task.requirement_id) {
    return element("p", {
      className: "task-requirement-context task-requirement-unknown",
      text: `要件: ${task.requirement_id}（要件一覧で確認できません）`,
    });
  }
  return element("p", {
    className: "task-requirement-context task-requirement-unlinked",
    text: "要件との対応: まだ記録されていません",
  });
}

function isValidTimestamp(value) {
  return isNonEmptyText(value) && Number.isFinite(Date.parse(value));
}

function describeEvidence(evidence) {
  if (evidence && typeof evidence === "object") {
    if (
      evidence.type === "observation" &&
      isNonEmptyText(evidence.subject) &&
      isNonEmptyText(evidence.observed_by) &&
      isValidTimestamp(evidence.observed_at)
    ) {
      return {
        status: "observed",
        text: `変更を観測: ${evidence.subject}（観測者 ${evidence.observed_by} / ${relativeTime(evidence.observed_at)}）`,
      };
    }
    if (
      evidence.type === "check" &&
      isNonEmptyText(evidence.success_criterion) &&
      isNonEmptyText(evidence.check) &&
      isNonEmptyText(evidence.result) &&
      isNonEmptyText(evidence.checked_by) &&
      isValidTimestamp(evidence.checked_at)
    ) {
      const successCriterion = evidence.success_criterion;
      if (evidence.result !== "passed") {
        return {
          status: "observed",
          text: `確認結果: ${successCriterion} - ${evidence.check} → ${evidence.result}（確認者 ${evidence.checked_by} / ${relativeTime(evidence.checked_at)}）`,
        };
      }
      return {
        status: "verified",
        text: `確認済み: ${successCriterion} - ${evidence.check} → passed（確認者 ${evidence.checked_by} / ${relativeTime(evidence.checked_at)}）`,
      };
    }
  }
  const type = evidence?.type || "note";
  const ref = evidence?.ref || "";
  return {
    status: "reported",
    text: `AI報告: ${type}${ref ? `: ${ref}` : ""}`,
  };
}

function historyPlainField(label, value) {
  return element("div", { className: "history-plain-field" }, [
    element("p", { className: "history-plain-label", text: label }),
    element("p", {
      className: "history-plain-value",
      text: value,
    }),
  ]);
}

function historyTechnicalDetails(event) {
  const details = element("details", { className: "history-technical" }, [
    element("summary", {
      className: "history-technical-toggle",
      text: "技術記録を開く",
    }),
    element("div", { className: "history-technical-body" }, [
      element("p", {
        className: "history-technical-truth",
        text: "技術記録（AIの記録・確認済みではありません）",
      }),
      isNonEmptyText(event.summary)
        ? historyPlainField("要約", event.summary)
        : null,
      isNonEmptyText(event.reason)
        ? historyPlainField("理由", event.reason)
        : null,
      isNonEmptyText(event.impact)
        ? historyPlainField("影響", event.impact)
        : null,
    ]),
  ]);
  const eventId = String(event.event_id);
  details.open = state.openHistoryEventIds.has(eventId);
  details.addEventListener("toggle", () => {
    if (details.open) state.openHistoryEventIds.add(eventId);
    else state.openHistoryEventIds.delete(eventId);
  });
  return details;
}

function hasPlainHistory(event) {
  return [
    event.plain_summary,
    event.plain_reason,
    event.plain_impact,
  ].some(isNonEmptyText);
}

function historyCard(event, compact = false) {
  const plainFields = [
    [
      HISTORY_PLAIN_SUMMARY_LABELS[event.type] || "起きたこと",
      event.plain_summary,
    ],
    ["これで防げること", event.plain_reason],
    ["あなたに起きる変化", event.plain_impact],
  ].filter(([, value]) => isNonEmptyText(value));
  return element("li", {
    className: compact ? "history-item history-item-compact" : "history-item",
  }, [
    element("span", {
      className: `history-type history-type-${event.type}`,
      text: HISTORY_TYPE_LABELS[event.type] || event.type,
    }),
    element("div", { className: "history-content" }, [
      plainFields.length > 0
        ? element("p", {
            className: "history-plain-truth",
            text: "平易な説明（AIの記録）",
          })
        : element("p", {
            className: "history-plain-empty",
            text: PLAIN_NOT_RECORDED,
          }),
      ...plainFields.map(([label, value]) => historyPlainField(label, value)),
      historyTechnicalDetails(event),
      element("small", {
        className: "history-meta",
        text: `${event.actor ? `${event.actor} · ` : ""}${relativeTime(event.at)}`,
      }),
    ]),
  ]);
}

function validHistory(task) {
  if (!Array.isArray(task.history)) return [];
  return task.history.filter(
    (event) =>
      event &&
      typeof event === "object" &&
      event.event_id &&
      event.type &&
      event.summary &&
      event.at,
  );
}

function historySection(label, events, { compact = false, emptyText = NOT_RECORDED } = {}) {
  return element("div", { className: "catchup-block history-section" }, [
    element("p", { className: "catchup-label", text: label }),
    events.length > 0
      ? element(
          "ul",
          { className: "history-list" },
          events.map((event) => historyCard(event, compact)),
        )
      : element("p", { className: "history-empty", text: emptyText }),
  ]);
}

function taskBackgroundDetails(task) {
  const fields = [
    ["ゴール（AIの記録）", task.plain_goal],
    ["技術テーマ", task.theme],
    ["技術的なゴール", task.goal],
    ["なぜ今", task.why_now],
    ["利用者への影響", task.user_impact],
    ["進捗記録", task.progress_note],
    ["次の行動", task.next_action],
    ["止まっている理由", task.stuck?.reason],
    ["人間に求める判断", task.stuck?.needs_human],
  ].filter(([, value]) => isNonEmptyText(value));
  const details = element("details", { className: "task-context-technical" }, [
    element("summary", {
      className: "task-context-toggle",
      text: "背景と技術記録を開く",
    }),
    element("div", { className: "task-context-body" }, [
      element("p", {
        className: "history-technical-truth",
        text: "技術記録（AIの記録・確認済みではありません）",
      }),
      ...fields.map(([label, value]) => historyPlainField(label, value)),
    ]),
  ]);
  details.open = state.openTaskContextIds.has(task.id);
  details.addEventListener("toggle", () => {
    if (details.open) state.openTaskContextIds.add(task.id);
    else state.openTaskContextIds.delete(task.id);
  });
  return details;
}

function stateTransitionBlock(label, value) {
  return element("div", { className: "state-transition-card" }, [
    element("p", { className: "catchup-label", text: label }),
    element("p", {
      className: "state-transition-value",
      text: textOrPlaceholder(value),
    }),
  ]);
}

function processSection(task) {
  const { roots, rootReasonById } = buildSubtaskForest(task.subtasks);
  const steps = roots.map((subtask) => {
    const stateText = SUBTASK_STATE_LABELS[subtask.state] || "状態未記録";
    return element("li", { className: "process-step" }, [
      element("div", { className: "process-step-heading" }, [
        element("strong", {
          className: "process-step-title",
          text: textOrPlaceholder(subtask.plain_title),
        }),
        element("span", { className: `process-step-state process-step-${subtask.state || "unknown"}`, text: stateText }),
      ]),
      element("p", {
        className: "process-step-gap",
        text: `この一歩で埋まるもの: ${textOrPlaceholder(subtask.plain_gap_step)}`,
      }),
      subtask.state === "doing"
        ? element("p", { className: "process-step-now", text: "いまここ" })
        : null,
      subtask.state === "done"
        ? element("p", { className: "process-step-done", text: "作業完了（AI報告）" })
        : null,
      rootReasonById.has(subtask.id)
        ? element("p", { className: "process-step-safety", text: rootReasonById.get(subtask.id) })
        : null,
    ]);
  });
  return element("div", { className: "catchup-block process-section" }, [
    element("p", { className: "catchup-label", text: "差分を埋めるプロセス（AIの作業計画）" }),
    steps.length > 0
      ? element("ol", { className: "process-list" }, steps)
      : element("p", { className: "catchup-value", text: NOT_RECORDED }),
    element("p", {
      className: "process-next",
      text: `次の一歩: ${textOrPlaceholder(task.plain_next_action)}`,
    }),
  ]);
}

function selectHistorySections(task) {
  const allHistory = validHistory(task);
  const important = allHistory
    .filter((event) => IMPORTANT_HISTORY_TYPES.has(event.type) && hasPlainHistory(event))
    .slice(-2)
    .reverse();
  const importantIds = new Set(important.map((event) => event.event_id));
  const recent = allHistory
    .filter((event) => !importantIds.has(event.event_id))
    .slice(-3)
    .reverse();
  return { important, recent };
}

function catchupSection(task) {
  const decisionNeeded =
    task.lifecycle === "waiting_human" || Boolean(task.stuck?.needs_human);
  const hasStatePair =
    isNonEmptyText(task.plain_current_state) &&
    isNonEmptyText(task.plain_target_state);
  const { important, recent } = selectHistorySections(task);

  return element("div", { className: "catchup" }, [
    element("div", { className: "state-transition-flow" }, [
      stateTransitionBlock("現在の状況（AIの記録）", task.plain_current_state),
      stateTransitionBlock("更新後の理想状況（AIの記録）", task.plain_target_state),
      stateTransitionBlock(
        "その差分・まだ足りないこと（AIの記録）",
        hasStatePair ? task.plain_gap : undefined,
      ),
    ]),
    processSection(task),
    element("div", {
      className: decisionNeeded
        ? "catchup-block catchup-block-decision"
        : "catchup-block",
    }, [
      element("p", { className: "catchup-label", text: "人間の判断" }),
      ["stuck", "waiting_human"].includes(task.lifecycle)
        ? element("p", {
            className: "catchup-value catchup-blocker",
            text: `止まっている理由: ${task.stuck?.plain_reason || PLAIN_NOT_RECORDED}`,
          })
        : null,
      element("p", {
        className: decisionNeeded
          ? "catchup-value catchup-decision"
          : "catchup-value",
        text: decisionNeeded
          ? task.stuck?.plain_needs_human || PLAIN_NOT_RECORDED
          : "いま判断は不要です",
      }),
    ]),
    historySection("重要な決定", important, {
      emptyText: "平易な説明がある重要な決定はまだ記録されていません",
    }),
    historySection("最近の動き", recent, { compact: true }),
    taskBackgroundDetails(task),
  ]);
}

function buildSubtaskForest(subtasks) {
  const nodes = Array.isArray(subtasks) ? subtasks : [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const cycleIds = new Set();

  for (const start of nodes) {
    const path = [];
    const positions = new Map();
    let current = start;
    while (current && current.parent_id && byId.has(current.parent_id)) {
      if (positions.has(current.id)) {
        for (const node of path.slice(positions.get(current.id))) cycleIds.add(node.id);
        break;
      }
      positions.set(current.id, path.length);
      path.push(current);
      current = byId.get(current.parent_id);
    }
  }

  const roots = [];
  const childrenByParent = new Map();
  const rootReasonById = new Map();
  for (const node of nodes) {
    const parentExists = node.parent_id && byId.has(node.parent_id);
    if (!parentExists || cycleIds.has(node.id)) {
      roots.push(node);
      if (node.parent_id && !parentExists) {
        rootReasonById.set(
          node.id,
          "親参照を確認できないため、安全に最上位へ表示しています",
        );
      } else if (cycleIds.has(node.id)) {
        rootReasonById.set(
          node.id,
          "循環する親参照を検出したため、安全に最上位へ表示しています",
        );
      }
      continue;
    }
    const children = childrenByParent.get(node.parent_id) || [];
    children.push(node);
    childrenByParent.set(node.parent_id, children);
  }
  return { roots, childrenByParent, byId, rootReasonById };
}

function currentSubtaskPath(task, byId) {
  const path = new Set();
  let current = byId.get(task.current_subtask);
  while (current && !path.has(current.id)) {
    path.add(current.id);
    current = current.parent_id ? byId.get(current.parent_id) : null;
  }
  return path;
}

function subtaskDetailRow(label, content, className = "") {
  return element("div", { className: `subtask-detail-row ${className}`.trim() }, [
    element("dt", { text: label }),
    element("dd", {}, Array.isArray(content) ? content : [
      element("span", { text: content }),
    ]),
  ]);
}

function renderSubtaskNode(
  task,
  subtask,
  childrenByParent,
  currentPath,
  rendered,
  depth = 0,
  rootReasonById = new Map(),
) {
  if (!subtask || rendered.has(subtask.id)) return null;
  rendered.add(subtask.id);
  const childNodes = (childrenByParent.get(subtask.id) || [])
    .filter((child) => !rendered.has(child.id));
  const key = `${task.id}:${subtask.id}`;
  const isCurrent = task.current_subtask === subtask.id;
  const hasActiveDescendant = currentPath.has(subtask.id) && !isCurrent;
  const stateLabel = hasActiveDescendant
    ? "配下を作業中"
    : SUBTASK_STATE_LABELS[subtask.state] || subtask.state || "状態不明";
  const technicalTitle = subtask.title || "";
  const plainTitle = subtask.plain_title || technicalTitle || "名称未設定";
  const summary = element("summary", { className: "subtask-summary" }, [
    element("span", {
      className: `subtask-state subtask-state-${hasActiveDescendant ? "descendant-doing" : subtask.state || "unknown"}`,
      text: stateLabel,
    }),
    element("span", { className: "subtask-summary-titles" }, [
      element("strong", { className: "subtask-plain-title", text: plainTitle }),
      technicalTitle && technicalTitle !== plainTitle
        ? element("small", { className: "subtask-technical-title", text: technicalTitle })
        : null,
    ]),
    childNodes.length
      ? element("span", { className: "subtask-child-count", text: `子 ${childNodes.length}件` })
      : null,
  ]);

  const rows = [];
  if (isNonEmptyText(subtask.purpose)) {
    rows.push(subtaskDetailRow("目的", subtask.purpose));
  }
  if (isNonEmptyText(subtask.activity)) {
    rows.push(subtaskDetailRow("やったこと", subtask.activity));
  }
  if (isNonEmptyText(subtask.technical_area)) {
    rows.push(subtaskDetailRow("技術領域", subtask.technical_area));
  }
  const technologies = Array.isArray(subtask.technologies)
    ? subtask.technologies.filter(isNonEmptyText)
    : [];
  if (technologies.length > 0) {
    rows.push(
      subtaskDetailRow(
        "使用技術",
        technologies.map((technology) =>
          element("span", { className: "technology-chip", text: technology }),
        ),
        "subtask-technologies",
      ),
    );
  }
  if (isNonEmptyText(subtask.deliverable)) {
    rows.push(subtaskDetailRow("成果物", subtask.deliverable));
  }
  if (isNonEmptyText(subtask.result)) {
    rows.push(subtaskDetailRow("結果（AI報告）", subtask.result));
  }
  const evidence = Array.isArray(subtask.evidence) ? subtask.evidence : [];
  if (evidence.length > 0) {
    rows.push(
      subtaskDetailRow(
        "根拠",
        evidence.map((item) => {
          const described = describeEvidence(item);
          return element("span", {
            className: `evidence-line evidence-${described.status}`,
            text: described.text,
          });
        }),
      ),
    );
  }
  if (depth >= 3) {
    rows.push(subtaskDetailRow("階層", `${depth + 1}階層目`, "subtask-depth-label"));
  }
  if (rootReasonById.has(subtask.id)) {
    rows.push(
      subtaskDetailRow(
        "階層",
        rootReasonById.get(subtask.id),
        "subtask-depth-label",
      ),
    );
  }

  const nested = childNodes
    .map((child) =>
      renderSubtaskNode(
        task,
        child,
        childrenByParent,
        currentPath,
        rendered,
        depth + 1,
        rootReasonById,
      ),
    )
    .filter(Boolean);
  const body = [];
  if (rows.length > 0) {
    body.push(element("dl", { className: "subtask-detail-list" }, rows));
  }
  if (nested.length > 0) {
    body.push(element("div", { className: "subtask-children" }, nested));
  }

  const details = element(
    "details",
    {
      className: `subtask-node subtask-${subtask.state || "unknown"}${depth >= 3 ? " subtask-node-deep" : ""}`,
    },
    [summary, ...body],
  );
  details.style.setProperty("--subtask-depth", String(Math.min(depth, 3)));
  details.dataset.depth = String(depth);
  details.open = state.openSubtaskKeys.has(key) || currentPath.has(subtask.id);
  details.addEventListener("toggle", () => {
    if (details.open) state.openSubtaskKeys.add(key);
    else state.openSubtaskKeys.delete(key);
  });
  return details;
}

function renderSubtaskHierarchy(task) {
  const { roots, childrenByParent, byId, rootReasonById } =
    buildSubtaskForest(task.subtasks);
  const currentPath = currentSubtaskPath(task, byId);
  const rendered = new Set();
  const nodes = roots
    .map((root) =>
      renderSubtaskNode(
        task,
        root,
        childrenByParent,
        currentPath,
        rendered,
        0,
        rootReasonById,
      ),
    )
    .filter(Boolean);

  for (const subtask of task.subtasks || []) {
    const fallback = renderSubtaskNode(
      task,
      subtask,
      childrenByParent,
      currentPath,
      rendered,
      0,
      rootReasonById,
    );
    if (fallback) nodes.push(fallback);
  }
  return element("div", { className: "subtask-tree" }, nodes);
}

function subtaskDetails(task, children = [], { defaultOpen = false } = {}) {
  if (defaultOpen && !state.initializedTaskDetailIds.has(task.id)) {
    state.openTaskIds.add(task.id);
    state.initializedTaskDetailIds.add(task.id);
  }
  const details = element("details", { className: "subtask-details" }, [
    element("summary", {
      className: "subtask-details-summary",
      text: "サブタスクと証拠を表示",
    }),
    ...children,
    element("p", {
      className: "subtask-truth-note",
      text: "作業内容・使用技術・結果はAIの報告です。確認状態は根拠欄で区別します。",
    }),
    renderSubtaskHierarchy(task),
  ]);
  details.open = state.openTaskIds.has(task.id);
  details.addEventListener("toggle", () => {
    if (details.open) state.openTaskIds.add(task.id);
    else state.openTaskIds.delete(task.id);
  });
  return details;
}

function technicalDetails(task, defaultOpen = false) {
  const percent = task.progress.total
    ? Math.round((task.progress.done / task.progress.total) * 100)
    : 0;

  const progress = element("div", { className: "progress-block" }, [
    element("div", { className: "progress-label" }, [
      element("span", {
        text: `${task.progress.done}/${task.progress.total} サブタスク作業完了（AI報告）`,
      }),
      element("strong", { text: `${percent}%` }),
    ]),
    element("div", { className: "progress-track" }, [
      element("span", { className: "progress-fill" }),
    ]),
  ]);
  progress.querySelector(".progress-fill").style.width = `${percent}%`;

  const children = [
    task.plain_title !== task.title
      ? element("p", { className: "technical-title", text: task.title })
      : null,
    progress,
    task.breakdown_progress
      ? element("p", {
          className: "breakdown-progress",
          text: `詳細な作業 ${task.breakdown_progress.done}/${task.breakdown_progress.total}`,
        })
      : null,
  ];

  if (task.issue?.url) {
    children.push(
      element("a", {
        className: "issue-link",
        text: `#${task.issue.number} ${task.issue.title}`,
        href: task.issue.url,
        target: "_blank",
        rel: "noreferrer",
      }),
    );
  } else if (task.issue_lookup?.status === "unknown") {
    children.push(
      element("p", { className: "issue-link issue-unknown", text: `Issue参照: ${NOT_CONFIRMED}` }),
    );
  }

  return subtaskDetails(task, children, { defaultOpen });
}

function fullTaskCard(task, defaultOpen = false) {
  if (task.parse_error) {
    return element("article", { className: "task-card task-error" }, [
      element("div", { className: "card-heading" }, [
        element("h3", { text: task.title }),
        badge("error", "YAMLエラー"),
      ]),
      element("p", { className: "error-text", text: task.parse_error }),
    ]);
  }

  const statusItems = [badge(task.lifecycle)];
  if (task.stale) statusItems.push(badge("stale", "更新停止"));

  const header = element("div", { className: "card-heading" }, [
    element("div", {}, [
      element("p", {
        className: "theme-label",
        text: task.plain_theme || "作業テーマの平易な説明は未記録",
      }),
      element("h3", {
        text: task.plain_title || "作業名の平易な説明は未記録",
      }),
    ]),
    element("div", { className: "badge-row" }, statusItems),
  ]);

  return element("article", { className: "task-card task-card-full" }, [
    header,
    taskRequirementContext(task),
    catchupSection(task),
    technicalDetails(task, defaultOpen),
  ]);
}

function taskCard(task, compact = false) {
  if (task.parse_error) {
    return element("article", { className: "task-card task-error" }, [
      element("div", { className: "card-heading" }, [
        element("h3", { text: task.title }),
        badge("error", "YAMLエラー"),
      ]),
      element("p", { className: "error-text", text: task.parse_error }),
    ]);
  }

  const current = task.subtasks.find((item) => item.id === task.current_subtask);
  const percent = task.progress.total
    ? Math.round((task.progress.done / task.progress.total) * 100)
    : 0;
  const statusItems = [badge(task.lifecycle)];
  if (task.stale) statusItems.push(badge("stale", "更新停止"));

  const header = element("div", { className: "card-heading" }, [
    element("div", {}, [
      element("p", {
        className: "theme-label",
        text: task.plain_theme || "作業テーマの平易な説明は未記録",
      }),
      element("h3", {
        text: task.plain_title || "作業名の平易な説明は未記録",
      }),
    ]),
    element("div", { className: "badge-row" }, statusItems),
  ]);

  const progress = element("div", { className: "progress-block" }, [
    element("div", { className: "progress-label" }, [
      element("span", {
        text: `${task.progress.done}/${task.progress.total} サブタスク作業完了（AI報告）`,
      }),
      element("strong", { text: `${percent}%` }),
    ]),
    element("div", { className: "progress-track" }, [
      element("span", { className: "progress-fill" }),
    ]),
  ]);
  progress.querySelector(".progress-fill").style.width = `${percent}%`;

  const body = [header, taskRequirementContext(task), progress];
  if (task.breakdown_progress) {
    body.push(
      element("p", {
        className: "breakdown-progress",
        text: `詳細な作業 ${task.breakdown_progress.done}/${task.breakdown_progress.total}`,
      }),
    );
  }
  if (task.issue?.url) {
    body.push(
      element("a", {
        className: "issue-link",
        text: `#${task.issue.number} ${task.issue.title}`,
        href: task.issue.url,
        target: "_blank",
        rel: "noreferrer",
      }),
    );
  }
  if (current) {
    body.push(
      element("div", { className: "current-work" }, [
        element("span", { className: "current-dot" }),
        element("div", {}, [
          element("small", { text: "現在の作業" }),
          element("strong", {
            text: current.plain_title || "現在の作業の平易な説明は未記録",
          }),
        ]),
      ]),
    );
  }
  if (["stuck", "waiting_human"].includes(task.lifecycle)) {
    body.push(
      element("div", { className: `attention attention-${task.lifecycle}` }, [
        element("strong", {
          text: task.lifecycle === "waiting_human" ? "人間の判断が必要" : "スタック中",
        }),
        element("p", {
          text: task.stuck?.plain_reason || PLAIN_NOT_RECORDED,
        }),
        task.stuck?.plain_needs_human
          ? element("p", {
              className: "needs-human",
              text: task.stuck.plain_needs_human,
            })
          : null,
      ]),
    );
  }
  if (task.plain_progress_note) {
    body.push(
      element("p", { className: "progress-note", text: task.plain_progress_note }),
    );
  }
  if (task.plain_next_action) {
    body.push(
      element("p", { className: "next-action" }, [
        element("span", { text: "次: " }),
        element("strong", { text: task.plain_next_action }),
      ]),
    );
  }

  body.push(
    element("div", { className: "card-footer" }, [
      element("span", { text: task.agent?.name || "agent不明" }),
      element("span", { text: `更新 ${relativeTime(task.updated_at)}` }),
    ]),
  );

  if (!compact) {
    body.push(subtaskDetails(task));
  }
  return element("article", { className: "task-card" }, body);
}

function renderSidebar() {
  const nav = document.querySelector("#project-nav");
  nav.replaceChildren();
  document.querySelector("#project-count").textContent = String(state.data.projects.length);
  document
    .querySelector("#overview-button")
    .classList.toggle("is-active", state.selectedProjectId === null);

  for (const project of state.data.projects) {
    const alertCount =
      project.summary.stuck +
      project.summary.waiting_human +
      project.summary.stale +
      project.summary.errors;
    const button = element("button", {
      className: `project-nav-item${state.selectedProjectId === project.id ? " is-active" : ""}`,
      type: "button",
    }, [
      element("span", { className: "folder-icon", text: "◇" }),
      element("span", { className: "project-nav-name", text: project.name }),
      alertCount
        ? element("span", { className: "alert-count", text: String(alertCount) })
        : null,
    ]);
    button.addEventListener("click", () => {
      state.selectedProjectId = project.id;
      state.selectedTaskId = null;
      location.hash = `project=${encodeURIComponent(project.id)}`;
      render();
    });
    nav.append(button);
  }
}

function onboardingCard() {
  return element("section", { className: "onboarding-card" }, [
    element("div", { className: "onboarding-badge", text: "SETUP COMPLETE" }),
    element("h2", { text: "Vibe Statusの準備ができました" }),
    element("p", {
      className: "onboarding-lead",
      text: "次は、追跡したいプロジェクトをCodexまたはClaude Codeで開いてください。",
    }),
    element("ol", { className: "onboarding-steps" }, [
      element("li", {}, [
        element("span", { text: "1" }),
        element("div", {}, [
          element("strong", { text: "CodexまたはClaude Codeでプロジェクトを開く" }),
          element("p", { text: "普段どおり、作業したいリポジトリを選びます。" }),
        ]),
      ]),
      element("li", {}, [
        element("span", { text: "2" }),
        element("div", {}, [
          element("strong", { text: "Skillを呼び出す" }),
          element("p", { text: "Codexなら $vibe-status、Claude Codeなら /vibe-status を入力します。" }),
        ]),
      ]),
    ]),
    element("code", { className: "onboarding-command", text: "$vibe-status このプロジェクトの作業を追跡して" }),
    element("div", { className: "onboarding-optional" }, [
      element("strong", { text: "GitHub Issue連携は任意です" }),
      element("p", {
        text: "Issue番号とタイトルも表示したい場合だけ、ターミナルで gh auth login を実行してください。",
      }),
    ]),
    element("p", {
      className: "onboarding-privacy",
      text: "プロジェクト名と進捗YAMLは、このコンピューター内だけに保存されます。",
    }),
  ]);
}

function selectTask(project, task) {
  state.selectedProjectId = project.id;
  state.selectedTaskId = task.id;
  const params = new URLSearchParams({ project: project.id, task: task.id });
  location.hash = params.toString();
  render();
}

function taskShortcut(project, task) {
  const card = taskCard(task, true);
  card.classList.add("task-card-link");
  card.tabIndex = 0;
  card.setAttribute("role", "button");
  card.setAttribute(
    "aria-label",
    `${task.plain_title || "平易な説明が未記録の作業"}の追いつく画面を開く`,
  );
  const open = (event) => {
    if (event.target.closest?.("a")) return;
    selectTask(project, task);
  };
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    open(event);
  });
  return card;
}

function renderOverview(content) {
  document.querySelector("#page-title").textContent = "全プロジェクト";
  if (state.data.projects.length === 0) {
    content.append(onboardingCard());
    return;
  }

  const actionTasks = state.data.projects.flatMap((project) =>
    project.tasks
      .filter((task) =>
        task.parse_error ||
        ["stuck", "waiting_human"].includes(task.lifecycle) ||
        task.stale,
      )
      .map((task) => ({ project, task })),
  );

  content.append(
    element("section", { className: "overview-section" }, [
      element("div", { className: "section-heading" }, [
        element("div", {}, [
          element("p", { className: "eyebrow", text: "ACTION NEEDED" }),
          element("h2", { text: "要対応" }),
        ]),
        element("span", { className: "section-count", text: String(actionTasks.length) }),
      ]),
      actionTasks.length
        ? element(
            "div",
            { className: "task-grid" },
            actionTasks.map(({ project, task }) => {
              const card = taskShortcut(project, task);
              card.prepend(element("p", { className: "project-kicker", text: project.name }));
              return card;
            }),
          )
        : element("div", { className: "empty-state", text: "現在、要対応のタスクはありません" }),
    ]),
  );

  content.append(
    element("section", { className: "overview-section" }, [
      element("div", { className: "section-heading" }, [
        element("div", {}, [
          element("p", { className: "eyebrow", text: "PROJECTS" }),
          element("h2", { text: "プロジェクト" }),
        ]),
      ]),
      element(
        "div",
        { className: "project-grid" },
        state.data.projects.map((project) => {
          const card = element("button", { className: "project-card", type: "button" }, [
            element("div", { className: "project-card-top" }, [
              element("span", { className: "project-symbol", text: project.name.slice(0, 1).toUpperCase() }),
              element("div", {}, [
                element("h3", { text: project.name }),
                element("p", { text: `${project.tasks.length} タスク` }),
              ]),
            ]),
            element("div", { className: "badge-row" }, summaryBadges(project.summary)),
          ]);
          card.addEventListener("click", () => {
            state.selectedProjectId = project.id;
            state.selectedTaskId = null;
            location.hash = `project=${encodeURIComponent(project.id)}`;
            render();
          });
          return card;
        }),
      ),
    ]),
  );

  const actionKeys = new Set(actionTasks.map(({ project, task }) => `${project.id}:${task.id}`));
  const otherTasks = state.data.projects.flatMap((project) =>
    project.tasks
      .filter((task) => !actionKeys.has(`${project.id}:${task.id}`))
      .map((task) => ({ project, task })),
  );
  content.append(
    element("section", { className: "overview-section" }, [
      element("div", { className: "section-heading" }, [
        element("div", {}, [
          element("p", { className: "eyebrow", text: "TASKS" }),
          element("h2", { text: "タスク" }),
        ]),
        element("span", { className: "section-count", text: String(otherTasks.length) }),
      ]),
      otherTasks.length
        ? element(
            "div",
            { className: "task-grid" },
            otherTasks.map(({ project, task }) => {
              const card = taskShortcut(project, task);
              card.prepend(element("p", { className: "project-kicker", text: project.name }));
              return card;
            }),
          )
        : element("div", { className: "empty-state", text: "その他のタスクはありません" }),
    ]),
  );
}

function requirementMapItem(requirement, activeRequirementId) {
  const status = requirement.derived_status || "not_started";
  const isCurrent = requirement.id === activeRequirementId;
  return element("li", {
    className: `requirement-map-item requirement-map-item-${status}${isCurrent ? " is-current" : ""}`,
  }, [
    element("span", {
      className: `requirement-map-status requirement-map-status-${status}`,
      text: REQUIREMENT_STATUS_LABELS[status] || status,
    }),
    element("div", { className: "requirement-map-item-body" }, [
      element("div", { className: "requirement-map-item-heading" }, [
        element("strong", {
          text: `${requirement.id} ${requirement.title}`,
        }),
        isCurrent
          ? element("span", { className: "requirement-map-now-marker", text: "◀ いまここ" })
          : null,
      ]),
      element("small", {
        className: `requirement-map-approval requirement-map-approval-${requirement.approval || "unknown"}`,
        text: requirementApprovalLabel(requirement.approval),
      }),
      isNonEmptyText(requirement.description)
        ? element("p", {
            className: "requirement-map-description",
            text: requirement.description,
          })
        : null,
    ]),
  ]);
}

function requirementCurrentLocation(project, requirements) {
  const location = requirements.active_location;
  if (!location) {
    return element("div", { className: "requirement-current-location" }, [
      element("p", { className: "requirement-map-label", text: "いまここ" }),
      element("p", {
        className: "requirement-map-empty",
        text: "現在作業中の要件はありません",
      }),
    ]);
  }
  const task = project.tasks.find((item) => item.id === location.task.id);
  const taskButton = element("button", {
    className: "requirement-current-task",
    type: "button",
    text: location.task.title,
  });
  if (task) {
    taskButton.addEventListener("click", () => selectTask(project, task));
  } else {
    taskButton.disabled = true;
  }
  return element("div", { className: "requirement-current-location" }, [
    element("p", { className: "requirement-map-label", text: "いまここ" }),
    location.scope_warning
      ? element("p", {
          className: "requirement-scope-warning",
          text: "注意: 「今回はやらない」要件に作業が関連付けられています",
        })
      : null,
    element("ol", { className: "requirement-location-chain" }, [
      element("li", {}, [
        element("span", { text: "要件" }),
        element("strong", {
          text: location.requirement
            ? `${location.requirement.id} ${location.requirement.title}`
            : "要件一覧で確認できない参照",
        }),
      ]),
      element("li", {}, [
        element("span", { text: "タスク" }),
        taskButton,
      ]),
      element("li", {}, [
        element("span", { text: "現在の一歩" }),
        element("strong", {
          text: location.subtask?.title || "現在の一歩はまだ記録されていません",
        }),
      ]),
    ]),
  ]);
}

function requirementMap(project) {
  const requirements = project.requirements || {
    configured: false,
    product_goal: null,
    items: [],
    progress: { done: 0, total: 0 },
    out_of_scope_count: 0,
    active_location: null,
    unlinked_active_tasks: [],
  };
  if (requirements.error) {
    return element("section", { className: "requirement-map requirement-map-error" }, [
      element("p", { className: "eyebrow", text: "PRODUCT MAP" }),
      element("h2", { text: "製品の地図" }),
      element("p", {
        className: "error-text",
        text: `要件記録を読み取れません: ${requirements.error}`,
      }),
    ]);
  }
  if (!requirements.configured) {
    return element("section", { className: "requirement-map requirement-map-empty-state" }, [
      element("p", { className: "eyebrow", text: "PRODUCT MAP" }),
      element("h2", { text: "製品の地図" }),
      element("p", {
        className: "requirement-map-empty",
        text: "製品ゴールと要件はまだ記録されていません",
      }),
      element("p", {
        className: "requirement-map-help",
        text: "CodexまたはClaude Codeに「製品ゴールと要件を登録して」と依頼できます。",
      }),
    ]);
  }

  const activeRequirementId = requirements.active_location?.requirement?.id;
  const inScope = requirements.items.filter((item) => item.scope === "in");
  const outOfScope = requirements.items.filter((item) => item.scope === "out");
  const goal = requirements.product_goal;
  const unlinkedTasks = requirements.unlinked_active_tasks || [];
  const outDetails = element("details", { className: "requirement-out-of-scope" }, [
    element("summary", {
      text: `今回はやらないこと ${outOfScope.length}件`,
    }),
    outOfScope.length
      ? element(
          "ul",
          { className: "requirement-out-list" },
          outOfScope.map((item) =>
            element("li", {}, [
              element("strong", { text: `${item.id} ${item.title}` }),
              element("p", {
                text: item.out_of_scope_reason || "対象外にした理由はまだ記録されていません",
              }),
              element("small", {
                text: requirementApprovalLabel(item.approval),
              }),
            ]),
          ),
        )
      : element("p", {
          className: "requirement-map-empty",
          text: "今回はやらないことは記録されていません",
        }),
  ]);

  return element("section", { className: "requirement-map" }, [
    element("div", { className: "requirement-map-heading" }, [
      element("div", {}, [
        element("p", { className: "eyebrow", text: "PRODUCT MAP" }),
        element("h2", { text: "製品の地図" }),
      ]),
      element("span", {
        className: "requirement-map-progress",
        text: `${requirements.progress.done}/${requirements.progress.total} 要件完了（AI報告）`,
      }),
    ]),
    element("div", { className: "requirement-goal" }, [
      element("p", { className: "requirement-map-label", text: "製品ゴール" }),
      element("p", {
        className: "requirement-goal-statement",
        text: goal?.statement || "製品ゴールはまだ記録されていません",
      }),
      goal
        ? element("small", {
            className: `requirement-map-approval requirement-map-approval-${goal.approval || "unknown"}`,
            text: requirementApprovalLabel(goal.approval),
          })
        : null,
    ]),
    element("div", { className: "requirement-in-scope" }, [
      element("div", { className: "requirement-section-heading" }, [
        element("p", { className: "requirement-map-label", text: "できるようにすること" }),
        element("span", { text: `${inScope.length}件` }),
      ]),
      inScope.length
        ? element(
            "ul",
            { className: "requirement-map-list" },
            inScope.map((item) => requirementMapItem(item, activeRequirementId)),
          )
        : element("p", {
            className: "requirement-map-empty",
            text: "できるようにすることはまだ記録されていません",
          }),
    ]),
    outDetails,
    requirementCurrentLocation(project, requirements),
    unlinkedTasks.length
      ? element("div", { className: "requirement-unlinked-warning" }, [
          element("strong", {
            text: `要件に対応づけられていない作業 ${unlinkedTasks.length}件`,
          }),
          element("p", {
            text: unlinkedTasks
              .map((task) => task.plain_title || task.title)
              .join(" / "),
          }),
        ])
      : null,
  ]);
}

function renderProject(content, project) {
  document.querySelector("#page-title").textContent = project.name;
  content.append(
    element("section", { className: "project-header-card" }, [
      element("div", {}, [
        element("p", { className: "eyebrow", text: "PROJECT STATUS" }),
        element("h2", { text: project.name }),
        element("p", { className: "project-path", text: project.path }),
      ]),
      element("div", { className: "badge-row" }, summaryBadges(project.summary)),
    ]),
  );

  if (project.error) {
    content.append(element("div", { className: "error-banner", text: project.error }));
    return;
  }
  content.append(requirementMap(project));
  if (project.tasks.length === 0) {
    content.append(element("div", { className: "empty-state", text: "このプロジェクトにタスクはありません" }));
    return;
  }
  const selectedTask = project.tasks.find((task) => task.id === state.selectedTaskId);
  const visibleTasks = selectedTask ? [selectedTask] : project.tasks;
  if (state.selectedTaskId && !selectedTask) state.selectedTaskId = null;
  content.append(
    element(
      "div",
      { className: "task-grid task-grid-single" },
      visibleTasks.map((task) => fullTaskCard(task, Boolean(selectedTask))),
    ),
  );
}

function render() {
  if (!state.data) return;
  renderSidebar();
  const content = document.querySelector("#content");
  content.replaceChildren();
  const project = state.data.projects.find((item) => item.id === state.selectedProjectId);
  if (project) renderProject(content, project);
  else {
    state.selectedProjectId = null;
    state.selectedTaskId = null;
    renderOverview(content);
  }
  document.querySelector("#updated-label").textContent =
    `最終取得 ${relativeTime(state.data.generated_at)} · ${state.data.stale_after_minutes}分で更新停止表示`;
}

async function refresh() {
  const errorBanner = document.querySelector("#error-banner");
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    state.data = await response.json();
    errorBanner.hidden = true;
    document.querySelector("#connection-label").textContent = "ローカル記録を取得済み";
    render();
  } catch (error) {
    errorBanner.textContent = `状態を取得できません: ${error.message}`;
    errorBanner.hidden = false;
    document.querySelector("#connection-label").textContent = "ローカル記録の取得エラー";
  }
}

document.querySelector("#overview-button").addEventListener("click", () => {
  state.selectedProjectId = null;
  state.selectedTaskId = null;
  history.replaceState(null, "", location.pathname);
  render();
});

const hashParams = new URLSearchParams(location.hash.slice(1));
const hashProject = hashParams.get("project");
const hashTask = hashParams.get("task");
if (hashProject) state.selectedProjectId = hashProject;
if (hashTask) state.selectedTaskId = hashTask;
document.querySelector("#refresh-explanation").textContent = REFRESH_EXPLANATION;
await refresh();
setInterval(refresh, REFRESH_INTERVAL_MS);
