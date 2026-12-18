"use strict";
(() => {
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const labels = {
    planned: "Не начат",
    in_progress: "В работе",
    pending_approval: "На согласовании",
    changes_requested: "На доработку",
    approved: "Согласован",
    completed: "Завершён",
  };
  const active = (project) => !["Архив", "Завершён"].includes(project.status);
  const awaitsMaterialDecision = (project, file) =>
    active(project) && project.clientId !== null && file.review?.isCurrent && !file.review.reopenedNoteId &&
    (file.review.status === "pending_approval" || file.review.canApproveAfterCorrection);
  // Editorial artwork is independent of uploaded project files and stage order.
  const stageArtwork = (stage) => {
    const title = String(stage?.title || "")
      .toLocaleLowerCase("ru-RU").replace(/ё/g, "е").replace(/\s+/g, " ").trim();
    const patterns = [
      [/^обмер/, "01"],
      [/^планировоч/, "02"],
      [/^концепц/, "03"],
      [/^визуализац/, "04"],
      [/^(?:техническое описание|техническая документация|рабочая документация)/, "05"],
      [/^(?:спецификац|комплектац|ведомость материалов)/, "06"],
      [/^(?:авторский надзор|авторское сопровождение)/, "07"],
    ];
    return patterns.find(([pattern]) => pattern.test(title))?.[1] || null;
  };
  const materialTitle = (value) =>
    String(value || "Материал").replace(
      /\.(pdf|jpe?g|png|webp|gif|svg|dwg|dxf|docx?|xlsx?|pptx?|txt|zip|rar|7z)$/i,
      "",
    );
  function button(text, action, cls = "text-button") {
    const b = node("button", text, cls);
    b.type = "button";
    b.addEventListener("click", () =>
      Promise.resolve()
        .then(action)
        .catch((error) => {
          const message = document.getElementById("status-message");
          message.textContent = error.message;
          message.classList.add("is-error");
        }),
    );
    return b;
  }
  function date(value) {
    if (!value) return "";
    const [y, m, d] = value.slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("ru-RU", {
      day: "numeric",
      month: "long",
    });
  }
  function progress(project) {
    const state = window.ITDProjectState.progress(project.stages);
    const box = node("div", undefined, "route-progress");
    const meta = node("div", undefined, "route-progress-meta");
    meta.append(
      node("span", "Согласовано или завершено"),
      node("strong", state.total ? `${state.percent}%` : "—"),
    );
    const bar = node("progress");
    bar.max = state.total || 1;
    bar.value = state.accepted;
    bar.setAttribute("aria-label", state.label);
    box.append(
      meta,
      bar,
      node(
        "p",
        `${state.accepted} из ${state.total} этапов`,
        "route-progress-count",
      ),
      node("p", state.detail, "route-progress-detail"),
    );
    return box;
  }
  function journey(project, actions, selectedStageId = null) {
    const root = node("div", undefined, "project-journey"),
      stages = project.stages || [];
    const underway = stages.filter((s) =>
      ["in_progress", "pending_approval", "changes_requested"].includes(
        s.status,
      ),
    );
    // Selecting a card is a view-only action, not a workflow state change.
    const currentStage = window.ITDProjectState.currentStage(stages);
    const stage = window.ITDProjectState.selectedStage(stages, selectedStageId);
    const isPreview = !!stage && stage.id !== currentStage?.id;
    const stageFiles = window.ITDProjectFiles.select(window.ITDProjectFiles.entries(project),
      { stage: stage ? String(stage.id) : "unassigned", sort: "oldest" });
    const waiting = stageFiles.filter(({ file }) => awaitsMaterialDecision(project, file)).length;
    const state = window.ITDProjectState.progress(stages);
    const strip = node("div", undefined, "route-strip");
    strip.setAttribute("aria-label", "Маршрут проекта");
    stages.forEach((s, i) => {
      const b = button("", () => actions.openStage(s.id), "route-step");
      b.dataset.status = s.status;
      b.classList.toggle("is-current", s.id === stage?.id);
      b.dataset.workflowCurrent = String(s.id === currentStage?.id);
      b.setAttribute("aria-pressed", String(s.id === stage?.id));
      b.append(node("strong", String(i + 1).padStart(2, "0")));
      b.title = `${s.title} — ${labels[s.status] || s.status}`;
      const text = node("span");
      text.append(node("span", s.title, "route-step-title"));
      text.append(node("small", labels[s.status] || s.status));
      b.append(text);
      strip.append(b);
    });
    if (stages.length) root.append(strip);
    else
      root.append(
        node(
          "p",
          "Этапы проекта появятся после подготовки плана студией.",
          "empty-note",
        ),
      );
    const card = node("section", undefined, "route-feature"),
      head = node("div", undefined, "route-feature-head");
    const stageHeading = node("div", undefined, "route-stage-heading");
    stageHeading.append(
      node(
        "span",
        stage ? String(stages.indexOf(stage) + 1).padStart(2, "0") : "—",
        "route-stage-number",
      ),
    );
    const title = node("div");
    title.append(
      node(
        "p",
        isPreview ? "Просмотр этапа" : active(project) ? "Сейчас в проекте" : "История проекта",
        "eyebrow",
      ),
      node(
        "h2",
        stage?.title || (state.approved ? "Этапы согласованы" : project.status),
      ),
    );
    stageHeading.append(title);
    head.append(stageHeading);
    const openReviews = () => actions.openTab("review", { stageId: stage?.id ?? null });
    if (!active(project)) {
      head.append(node("span", project.status, "badge"));
    } else if (waiting) {
      head.append(actions.admin
        ? button(`Ожидают решения клиента · ${waiting} →`, openReviews, "text-button badge")
        : node("span", `Ждут вашего решения · ${waiting}`, "badge"));
    } else if (stage?.status === "pending_approval") {
      head.append(button("Согласования этапа →", openReviews, "text-button badge"));
    }
    card.append(head);
    const body = node("div", undefined, "route-feature-body");
    const artwork = stageArtwork(stage);
    const visual = node("div");
    const showPlaceholder = () => {
      visual.classList.add("route-feature-placeholder");
      visual.append(
        node("span", stage ? String(stages.indexOf(stage) + 1).padStart(2, "0") : "ITD"),
        node("p", "От идеи — к пространству"),
      );
    };
    if (artwork) {
      visual.className = "route-feature-image route-stage-artwork";
      const image = node("img");
      image.addEventListener("error", () => {
        image.hidden = true;
        showPlaceholder();
      }, { once: true });
      image.src = `/assets/stages/${artwork}.webp`;
      image.alt = `Условная иллюстрация этапа «${stage.title}»`;
      image.decoding = "async";
      image.loading = "lazy";
      visual.append(image);
    } else {
      showPlaceholder();
    }
    body.append(visual);
    const links = node("div", undefined, "route-links");
    const scope = stage ? "этапа" : "без этапа";
    const shortcuts = [
      [`Материалы ${scope}`, "results", "Все форматы", stageFiles.filter(({ file }) => file.category === "result")],
      [`Документы ${scope}`, "documents", "Документов", stageFiles.filter((entry) => entry.document)],
    ];
    for (const [title, tab, label, entries] of shortcuts) {
      const drafts = actions.admin && active(project) ? entries.filter(({ file }) => !file.review).length : 0;
      const description = `${label} · ${entries.length}` + (drafts ? ` · Черновиков ${drafts}` : "");
      const item = node("section", undefined, "panel");
      const heading = node("h2");
      const open = button("", () => actions.openTab(tab, { stageId: stage?.id ?? null }), "route-shortcut");
      open.setAttribute("aria-label", `Открыть: ${title}`);
      open.setAttribute("aria-description", description);
      const arrow = node("span", "→", "route-shortcut-arrow");
      arrow.setAttribute("aria-hidden", "true");
      open.append(node("span", title), node("small", description), arrow);
      heading.append(open);
      item.append(heading);
      links.append(item);
    }
    body.append(links);
    card.append(body);
    const description = stage?.description?.trim();
    if (description || stage?.plannedEndDate) {
      const details = node("div", undefined, "route-feature-details");
      const copy = node("div", undefined, "route-feature-copy");
      if (description) {
        copy.append(node("p", "Описание этапа", "eyebrow"), node("p", description, "muted"));
      }
      if (stage.plannedEndDate) {
        copy.append(node("p", "Срок этапа — " + date(stage.plannedEndDate), "route-deadline"));
      }
      details.append(copy);
      card.append(details);
    }
    root.append(card);
    for (const s of underway.filter((s) => s.id !== stage?.id)) {
      const parallel = button(
        "",
        () => actions.openStage(s.id),
        "route-parallel",
      );
      parallel.append(
        node("span", String(stages.indexOf(s) + 1).padStart(2, "0")),
        node("strong", s.title),
        node(
          "small",
          (underway.length > 1 ? "Параллельно · " : "") +
            (labels[s.status] || s.status),
        ),
      );
      root.append(parallel);
    }

    return root;
  }
  function projectCover(project) {
    const cover = node("div", undefined, "project-photo");
    cover.setAttribute("aria-hidden", "true");
    const image = window.ITDProjectFiles.entries({ ...project, stages: project.stages || [] }).find(entry =>
      entry.file.contentType?.startsWith("image/") && window.ITDViewer.supported(entry.file) && entry.file.size <= 2 * 1024 * 1024);
    if (image) {
      cover.append(window.ITDApprovalThumbnails.mount(image.file, { width: 680, height: 320 }));
    } else {
      cover.classList.add("cover-neutral");
      const logo = node("img");
      logo.alt = "";
      logo.src = "/assets/brand/itd-logo.svg";
      cover.append(logo);
    }
    return cover;
  }
  const decisionLabels = {pending_approval:"Ждёт решения", approved:"Согласовано", changes_requested:"На доработке", published:"Опубликовано"};
  function fileCardContent(file, { preview, actionLabel, meta, title } = {}) {
    const fragment = document.createDocumentFragment();
    const type = window.ITDProjectFiles.format(file);
    const format = /^[a-z0-9]{1,8}$/i.test(type) ? type : "Файл";
    const icon = preview || node("span", format, "itd-file-icon");
    icon.setAttribute("aria-hidden", "true");
    const copy = node("span", undefined, "itd-file-copy");
    const parts = [format];
    if (Number.isFinite(file.size)) parts.push(window.ITDProjectFiles.size(file.size));
    if (meta) parts.push(meta);
    const separateTitle = title && title !== file.name && title !== file.name.replace(/\.[^.]+$/, "");
    copy.append(node("strong", separateTitle ? title : file.name));
    if (separateTitle) copy.append(node("small", file.name));
    copy.append(node("small", parts.join(" · ")));
    if (actionLabel) copy.append(node("span", actionLabel, "itd-file-action"));
    fragment.append(icon, copy);
    return fragment;
  }
  function historyRows(project, stageId) {
    const events = [];
    for (const entry of window.ITDProjectFiles.entries(project)) {
      if (stageId !== undefined && (entry.file.stageId ?? 0) !== stageId) continue;
      for (const file of entry.versions) {
        for (const event of file.review?.decisionHistory || []) {
          const label = {approved:"Согласовано", changes_requested:"Запрошены правки", approval_cancelled:"Согласование отменено"}[event.type];
          if (label) events.push({time:Number(event.createdAt), title:entry.title, text:label, version:file.review.versionNumber});
        }
      }
    }
    return events.sort((a,b) => b.time - a.time);
  }
  function historyList(events, limit = events.length) {
    const list = node("ul", undefined, "project-events");
    for (const event of events.slice(0,limit)) {
      const li = node("li");
      li.append(node("strong", event.text + " · " + event.title),
        node("small", new Date(event.time).toLocaleString("ru-RU") + " · Версия " + event.version));
      list.append(li);
    }
    if (!events.length) list.append(node("li", "Здесь появятся отправленные решения.", "muted"));
    return list;
  }
  function projectOverview(project, actions, selectedId) {
    const root = node("div", undefined, "overview-board");
    const stages = project.stages || [], stage = window.ITDProjectState.selectedStage(stages, selectedId);
    const scope = stage?.id ?? 0;
    const entries = window.ITDProjectFiles.select(window.ITDProjectFiles.entries(project), {stage: stage ? String(scope) : "unassigned"});
    const materials = entries.filter(e => !e.document);
    const title = node("div", undefined, "overview-stage-title");
    const copy = node("div");
    copy.append(node("small", stage ? "Этап " + (stages.indexOf(stage)+1) + " из " + stages.length : "Материалы проекта", "eyebrow"),
      node("h2", stage?.title || "Без привязки к этапу"));
    title.append(copy);
    if (stages.length) {
      const field = node("label", "Сменить этап", "overview-picker");
      const select = node("select");
      select.setAttribute("aria-label","Сменить этап");
      for (const s of stages) select.add(new Option(s.title,String(s.id)));
      select.add(new Option("Без привязки к этапу","0"));
      select.value = String(scope);
      select.onchange = () => { actions.openStage(Number(select.value)); document.querySelector(".overview-picker select")?.focus({preventScroll:true}); };
      field.append(select);
      title.append(field);
    }
    title.append(button("Альбом этапа ↗", () => actions.openTab("results",{stageId:scope}), "text-button"));
    root.append(title);
    const feature = node("div", undefined,"overview-feature");
    root.append(feature);
    if (actions.featured) feature.append(actions.featured);
    const materialBox = node("section", undefined, "overview-card overview-materials");
    const heading = node("div", undefined, "section-title");
    heading.append(node("h2","Материалы этапа · " + materials.length));
    if (actions.admin && active(project)) heading.append(button("Добавить материалы", () => actions.upload(scope || null),"secondary"));
    materialBox.append(heading);
    const breakdown = new Map();
    for (const item of materials) {
      const label = decisionLabels[item.status] || (item.file.review ? "Без решения" : "Черновики");
      breakdown.set(label,(breakdown.get(label)||0)+1);
    }
    if (breakdown.size) materialBox.append(node("p", [...breakdown].map(([label,count])=>label + " · " + count).join("　"), "muted"));
    const tiles = node("div",undefined,"overview-tiles");
    for (const item of materials.slice(0,3)) {
      const tile = button("",()=>actions.openFile(item), "itd-file-card overview-tile");
      const preview = window.ITDApprovalThumbnails.mount(item.file,{width:160,height:112});
      tile.append(fileCardContent(item.file, {
        preview,
        title: item.title,
        meta: item.file.review ? "v" + item.file.review.versionNumber : "",
        actionLabel: item.file.review || window.ITDViewer.supported(item.file) ? "Открыть файл" : "К файлам этапа",
      }));
      const badge = node("span",decisionLabels[item.status] || (item.file.review ? "Без решения" : "Черновик"), "badge");
      badge.dataset.status = item.status || "";
      tile.append(badge);
      tiles.append(tile);
    }
    if (materials.length) materialBox.append(tiles);
    else materialBox.append(node("p",actions.admin ? "В этот этап ещё не добавили материалы." : "Студия пока не опубликовала материалы этапа.","muted"));
    const links = node("div",undefined,"overview-links");
    links.append(button("Все материалы →",()=>actions.openTab("results",{stageId:scope})),
      button("Документы этапа · " + entries.filter(e=>e.document).length + " →",()=>actions.openTab("documents",{stageId:scope})),
      button("Согласования этапа →",()=>actions.openTab("review",{stageId:scope})));
    materialBox.append(links); root.append(materialBox);
    const side = node("div", undefined,"overview-side");
    if (actions.admin) {
      const taskBox = node("section",undefined,"overview-card");
      taskBox.append(node("h2","Ближайшие задачи"));
      const taskList = node("div", "Загрузка задач…", "project-task-list");
      taskBox.append(taskList,button("Все задачи проекта →",()=>actions.openTab("project-tasks")));
      actions.loadTasks(taskList,scope);
      side.append(taskBox);
    }
    const activity = node("section",undefined,"overview-card");
    activity.append(node("h2","Последние решения"),historyList(historyRows(project,scope),3),
      button("Вся история →",()=>actions.openTab("project-history")));
    side.append(activity); root.append(side);
    if (stage?.description || stage?.plannedEndDate) {
      const details=node("details",undefined,"overview-stage-details");
      details.append(node("summary","Сведения об этапе"));
      if (stage.description) details.append(node("p",stage.description));
      if (stage.plannedEndDate) details.append(node("p","Срок этапа — " + date(stage.plannedEndDate)));
      root.append(details);
    }
    if (entries.some(e=>e.file.review)) {
      actions.loadAttention(feature, links, scope);
    }
    return root;
  }
  let shellUser = null,
    shellTab = null,
    selectTab = null;
  function closeMenu() {
    document.body.classList.remove("menu-open");
    document
      .getElementById("mobile-menu-button")
      ?.setAttribute("aria-expanded", "false");
  }
  function placeNavigation() {
    const nav = document.getElementById("studio-navigation"),
      host = document.getElementById("shell-navigation-host"),
      sidebar = document.querySelector(".project-sidebar");
    if (!nav || !host) return;
    const horizontal =
      shellUser?.role === "client" && matchMedia("(min-width: 1101px)").matches;
    if (horizontal) host.append(nav);
    else sidebar.insertBefore(nav, sidebar.querySelector(".sidebar-bottom"));
    nav.setAttribute(
      "aria-orientation",
      horizontal ? "horizontal" : "vertical",
    );
  }
  const iconPaths = {
    activeProjects: "M2 6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v10H2ZM2 10h20",
    pendingApproval: "M5 3h10l4 4v14H5ZM14 3v5h5M8 14l3 3 5-6",
    attention: "M12 3 1.8 20h20.4ZM12 9v5M12 17v.2",
    todayTasks: "M3 5h18v16H3ZM7 3v4M17 3v4M3 10h18M7 14h2M12 14h2M7 17h2",
    download: "M12 3v12M7 10l5 5 5-5M4 16v4h16v-4",
    settings: "M3 7h3m5 0h10M3 17h10m5 0h3M6 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0",
    home: "M3 10 12 3l9 7v10H15v-7H9v7H3Z",
    projects: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    tasks: "M3 6l1.5 1.5L7 4M10 6h11M3 12l1.5 1.5L7 10M10 12h11M3 18l1.5 1.5L7 16M10 18h11",
    more: "M4 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0M11 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0M18 12a1 1 0 1 0 2 0 1 1 0 1 0-2 0",
    profile: "M8 7a4 4 0 1 0 8 0 4 4 0 1 0-8 0M4 21v-2a6 6 0 0 1 6-5h4a6 6 0 0 1 6 5v2Z",
    decisions: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6",
    notifications: "M4 17h16l-2-3V9a6 6 0 1 0-12 0v5ZM10 20q2 2 4 0",
    recovery: "M6 10h12v11H6zM8 10V7a4 4 0 0 1 8 0M12 14v3",
  };
  function icon(name) {
    const holder = node("span", undefined, "itd-icon");
    holder.setAttribute("aria-hidden", "true");
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", iconPaths[name]);
    svg.append(path);
    holder.append(svg);
    return holder;
  }
  for (const placeholder of document.querySelectorAll("#studio-navigation [data-icon]")) {
    placeholder.replaceWith(icon(placeholder.dataset.icon));
  }
  function syncShell(user, tab, inProject, select) {
    shellUser = user;
    shellTab = tab;
    selectTab = select;
    document.body.dataset.role = user?.role || "guest";
    document.body.dataset.section = tab || "";
    document.body.classList.toggle("authenticated", !!user);
    placeNavigation();
    const bottom = document.getElementById("mobile-bottom-nav");
    if (!bottom) return;
    bottom.replaceChildren();
    if (!user) return;
    const items =
      user.role === "admin"
        ? [
            ["Главная", "workspace", "home"],
            ["Проекты", "projects", "projects"],
            ["Задачи", "tasks", "tasks"],
            ["Ещё", "more", "more"],
          ]
        : [
            ["Главная", "client-home", "home"],
            ["Проекты", "client-projects", "projects"],
            ["Решения", "client-review", "decisions"],
            ["Профиль", "profile", "profile"],
          ];
    for (const [label, key, symbol] of items) {
      const b = button("", () => key === "more" ? toggleMenu() : select(key));
      if (key === "more") b.setAttribute("aria-controls","studio-navigation");
      b.dataset.shellTab = key;
      b.setAttribute(
        "aria-current",
        tab === key || (inProject && key.endsWith("projects"))
          ? "page"
          : "false",
      );
      b.append(icon(symbol), node("small", label));
      bottom.append(b);
    }
  }
  function toggleMenu() {
    const open = !document.body.classList.contains("menu-open");
    document.body.classList.toggle("menu-open", open);
    document
      .getElementById("mobile-menu-button")
      .setAttribute("aria-expanded", String(open));
    if (open)
      document
        .querySelector("#studio-navigation button:not([hidden])")
        ?.focus();
  }
  document.addEventListener("keydown", (e) => {
    if (!document.body.classList.contains("menu-open")) return;
    if (e.key === "Escape") {
      closeMenu();
      document.getElementById("mobile-menu-button")?.focus();
    }
    if (e.key === "Tab") {
      const controls = [
          ...document.querySelectorAll(
            ".project-sidebar a,.project-sidebar button,#mobile-menu-button",
          ),
        ].filter((n) => n.getClientRects().length && !n.disabled),
        first = controls[0],
        last = controls.at(-1);
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });
  window.addEventListener("resize", () => {
    placeNavigation();
    if (innerWidth > 1100) closeMenu();
  });
  document.addEventListener("DOMContentLoaded", () =>
    document
      .getElementById("shell-menu-backdrop")
      ?.addEventListener("click", () => {
        closeMenu();
        document.getElementById("mobile-menu-button").focus();
      }),
  );
  window.ITDUI = {
    node,
    icon,
    button,
    active,
    awaitsMaterialDecision,
    materialTitle,
    materialLabel: window.ITDProjectState.materialLabel,
    date,
    progress,
    journey,
    projectOverview, projectCover, historyList, historyRows, fileCardContent,
    syncShell,
    toggleMenu,
  };
})();
