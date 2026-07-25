const state = {
  data: null,
  selectedProjectId: null,
  openTaskIds: new Set(),
};

const labels = {
  active: "作業中",
  stuck: "スタック",
  waiting_human: "判断待ち",
  planned: "予定",
  done: "完了",
  abandoned: "中止",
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
  if (summary.done) items.push(badge("done", `完了 ${summary.done}`));
  return items;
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
      element("p", { className: "theme-label", text: task.theme || "default" }),
      element("h3", { text: task.plain_title || task.title }),
      task.plain_title !== task.title
        ? element("p", { className: "technical-title", text: task.title })
        : null,
    ]),
    element("div", { className: "badge-row" }, statusItems),
  ]);

  const progress = element("div", { className: "progress-block" }, [
    element("div", { className: "progress-label" }, [
      element("span", { text: `${task.progress.done}/${task.progress.total} サブタスク完了` }),
      element("strong", { text: `${percent}%` }),
    ]),
    element("div", { className: "progress-track" }, [
      element("span", { className: "progress-fill" }),
    ]),
  ]);
  progress.querySelector(".progress-fill").style.width = `${percent}%`;

  const body = [header, progress];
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
          element("strong", { text: current.plain_title || current.title }),
        ]),
      ]),
    );
  }
  if (task.stuck?.reason) {
    body.push(
      element("div", { className: `attention attention-${task.lifecycle}` }, [
        element("strong", {
          text: task.lifecycle === "waiting_human" ? "人間の判断が必要" : "スタック中",
        }),
        element("p", { text: task.stuck.reason }),
        task.stuck.needs_human
          ? element("p", { className: "needs-human", text: task.stuck.needs_human })
          : null,
      ]),
    );
  }
  if (task.progress_note) {
    body.push(
      element("p", { className: "progress-note", text: task.progress_note }),
    );
  }
  if (task.next_action) {
    body.push(
      element("p", { className: "next-action" }, [
        element("span", { text: "次: " }),
        element("strong", { text: task.next_action }),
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
    const details = element("details", { className: "subtask-details" }, [
      element("summary", { text: "サブタスクと証拠を表示" }),
      element(
        "ol",
        { className: "subtask-list" },
        task.subtasks.map((subtask) =>
          element("li", { className: `subtask subtask-${subtask.state}` }, [
            element("span", { className: "subtask-state", text: subtask.state }),
            element("div", {}, [
              element("strong", { text: subtask.plain_title || subtask.title }),
              ...(subtask.evidence || []).map((evidence) =>
                element("small", {
                  text: `${evidence.type}: ${evidence.ref}`,
                }),
              ),
            ]),
          ]),
        ),
      ),
    ]);
    details.open = state.openTaskIds.has(task.id);
    details.addEventListener("toggle", () => {
      if (details.open) state.openTaskIds.add(task.id);
      else state.openTaskIds.delete(task.id);
    });
    body.push(details);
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
      text: "次は、追跡したいプロジェクトをCodexで開いてください。",
    }),
    element("ol", { className: "onboarding-steps" }, [
      element("li", {}, [
        element("span", { text: "1" }),
        element("div", {}, [
          element("strong", { text: "Codexでプロジェクトを開く" }),
          element("p", { text: "普段どおり、作業したいリポジトリを選びます。" }),
        ]),
      ]),
      element("li", {}, [
        element("span", { text: "2" }),
        element("div", {}, [
          element("strong", { text: "Skillを呼び出す" }),
          element("p", { text: "Codexの入力欄へ、次の1行を入力します。" }),
        ]),
      ]),
    ]),
    element("code", {
      className: "onboarding-command",
      text: "$vibe-status このプロジェクトの作業を追跡して",
    }),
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
              const card = taskCard(task, true);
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
            location.hash = `project=${encodeURIComponent(project.id)}`;
            render();
          });
          return card;
        }),
      ),
    ]),
  );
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
  if (project.tasks.length === 0) {
    content.append(element("div", { className: "empty-state", text: "このプロジェクトにタスクはありません" }));
    return;
  }
  content.append(
    element("div", { className: "task-grid task-grid-single" }, project.tasks.map((task) => taskCard(task))),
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
    document.querySelector("#connection-label").textContent = "接続中";
    render();
  } catch (error) {
    errorBanner.textContent = `状態を取得できません: ${error.message}`;
    errorBanner.hidden = false;
    document.querySelector("#connection-label").textContent = "接続エラー";
  }
}

document.querySelector("#overview-button").addEventListener("click", () => {
  state.selectedProjectId = null;
  history.replaceState(null, "", location.pathname);
  render();
});

const hashProject = new URLSearchParams(location.hash.slice(1)).get("project");
if (hashProject) state.selectedProjectId = hashProject;
await refresh();
setInterval(refresh, 10_000);
