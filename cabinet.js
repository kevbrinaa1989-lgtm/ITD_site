"use strict";
(() => {
  const $ = (id) => document.getElementById(id);
  let registrationAllowed = false;
  const statuses = {
    planned: "Не начат",
    in_progress: "В работе",
    pending_approval: "Ожидает согласования",
    changes_requested: "На доработку",
    approved: "Согласован",
    completed: "Завершён",
  };
  let user = null,
    projects = [],
    selectedId = null;
  const projectTabs = new Map();
  const adminTabs = [
    "workspace",
    "tasks",
    "management",
    "project-tasks",
    "recovery",
    "clients",
    "projects",
    "settings",
    "create-project",
  ];
  const clientTabs = [
    "client-home",
    "client-projects",
    "client-review",
    "profile",
  ];
  const projectTabNames = [
    "overview",
    "project-history",
    "project-tasks",
    "files",
    "results",
    "review",
    "documents",
    "settings",
    "management",
  ];
  let returnClientId = null,
    routeStageId = null;
  let activeTab = "overview";
  const node = (tag, text, className) => {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  };
  let messageTimer;
  const message = (text, error = false) => {
    clearTimeout(messageTimer);
    const el = $("status-message");
    if ($("library-upload-message"))
      $("library-upload-message").textContent =
        error && $("library-upload-dialog")?.open ? text : "";
    el.textContent = text;
    el.classList.toggle("is-error", error);
    el.setAttribute("role", error ? "alert" : "status");
    if (text && !error)
      messageTimer = setTimeout(() => {
        el.textContent = "";
      }, 5000);
  };
  const showAuth = () => {
    onboarding.close();
    delete document.body.dataset.cabinetReady;
    window.ITDUploads?.reset();
    $("library-upload-dialog")?.close();
    window.ITDLibrary?.reset();
    clearRecovery();
    window.ITDWorkspace?.reset();
    window.ITDInvitations?.reset();
    window.ITDAdmin?.reset();
    window.ITDReview?.reset();
    window.ITDClientWorkspace?.reset();
    returnClientId = null;
    routeStageId = null;
    document.body.classList.remove("menu-open");
    window.ITDViewer?.invalidate();
    clearTimeout(messageTimer);
    user = null;
    window.ITDUI?.syncShell(null, null, false, selectTab);
    projects = [];
    selectedId = null;
    projectTabs.clear();
    activeTab = "overview";
    for (const id of [
      "user-avatar",
      "project-count",
      "overview-stage-count",
      "overview-file-count",
      "overview-progress-text",
      "overview-next-stage",
      "overview-next-action",
    ])
      if ($(id)) $(id).textContent = "";
    if ($("project-progress")) {
      $("project-progress").value = 0;
      $("project-progress").setAttribute("aria-label", "Готовность проекта");
    }
    for (const id of ["project-cover","project-route"]) window.ITDApprovalThumbnails.clear($(id));
    $("project-details").open = false;
    for (const id of ["overview-stage-preview", "overview-recent-files","project-route","project-cover","project-history-list","project-task-list","project-description","project-actions"])
      $(id)?.replaceChildren();
    document.querySelectorAll("[data-tab-panel]").forEach((el) => {
      el.hidden = true;
    });
    $("admin-panel").hidden = true;
    $("status-message").textContent = "";
    $("login-view").hidden = false;
    $("app-view").hidden = true;
    $("user-name").textContent = "";
    $("user-role").textContent = "";
    for (const id of ["stage-list", "library-content"])
      $(id).replaceChildren();
    for (const id of ["project-title", "project-client", "project-status"])
      $(id).textContent = "";
    $("create-project-form")
      .elements.namedItem("clientId")
      .replaceChildren(new Option("Без клиента — назначить позже", ""));
    $("upload-file-form")
      .elements.namedItem("stageId")
      .replaceChildren(new Option("Без привязки к этапу", ""));
    for (const id of [
      "create-project-form",
      "add-stage-form",
      "upload-file-form",
    ])
      $(id).reset();
  };
  async function api(path, method = "GET", data) {
    const requestUser = user;
    const response = await fetch(path, {
      method,
      credentials: "same-origin",
      headers:
        method === "GET"
          ? {}
          : { "Content-Type": "application/json", "X-ITD-Request": "1" },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
    });
    const result = await response.json().catch(() => ({}));
    if (user !== requestUser)
      throw new Error("Сессия изменилась. Повторите действие.");
    if (!response.ok) {
      if (response.status === 401 && user) showAuth();
      const error = new Error(
        result.error || result.message || `Ошибка запроса (${response.status})`,
      );
      error.status = response.status;
      throw error;
    }
    return result;
  }
  async function busy(container, action) {
    if (container.dataset.busy) return;
    container.dataset.busy = "true";
    container.setAttribute("aria-busy", "true");
    const controls = [
      ...container.querySelectorAll("button, input, select, textarea"),
    ].map((el) => [el, el.disabled]);
    controls.forEach(([el]) => {
      el.disabled = true;
    });
    try {
      await action();
    } catch (error) {
      message(error.message || "Не удалось выполнить действие", true);
    } finally {
      controls.forEach(([el, disabled]) => {
        el.disabled = disabled;
      });
      delete container.dataset.busy;
      container.removeAttribute("aria-busy");
    }
  }
  function bindForm(id, action) {
    const form = $(id);
    if (form)
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        busy(form, () => action(values, form));
      });
  }
  function empty(list, text) {
    list.replaceChildren(node("p", text, "empty-note"));
  }
  function showStageOverview(id) {
    routeStageId = id;
    activeTab = "overview";
    return render();
  }
  function selectTab(tab, options = {}) {
    const project = projects.find((item) => item.id === selectedId);
    let reviewStage;
    if (tab === "review" && project) {
      if (Object.hasOwn(options, "stageId"))
        reviewStage = options.stageId ?? 0;
      else if (activeTab === "overview")
        reviewStage = window.ITDProjectState.selectedStage(project.stages, routeStageId)?.id ?? 0;
      else if (activeTab === "files")
        reviewStage = window.ITDLibrary?.stageId();
    }
    // Compatibility: old stage links now land on the overview timeline.
    if (tab === "stages") tab = "overview";
    if (tab === "results" || tab === "documents") {
      const category = tab === "documents" ? "document" : "result";
      options = { ...options, fileCategory: category };
      if (Object.hasOwn(options,"stageId")) routeStageId = options.stageId ?? 0;
      if (Object.hasOwn(options, "stageId"))
        window.ITDLibrary?.showScope(category, options.stageId);
      else window.ITDLibrary?.category(category);
      tab = "files";
    } else if (tab === "files" && project && options.openFileTab) {
      const scope = activeTab === "files" ? window.ITDLibrary.stageId() :
        window.ITDProjectState.selectedStage(project.stages, routeStageId)?.id;
      window.ITDLibrary.showScope("all", scope);
    }
    if (tab === "files") $("library-unassigned").hidden = !window.ITDLibrary?.stageId();
    const admin = user?.role === "admin";
    const home = admin ? "workspace" : "client-home";
    const hasProject = !!project;
    if (
      (adminTabs.includes(tab) && !admin) ||
      (clientTabs.includes(tab) && admin)
    )
      tab = home;
    if (projectTabNames.includes(tab) && !hasProject) tab = home;
    const keepMenu = options.preserveMenu && tab === activeTab;
    activeTab = tab;
    const inProject = projectTabNames.includes(tab) && hasProject;
    if (inProject) projectTabs.set(selectedId, tab);
    if (inProject && ["overview","files","review","project-history","project-tasks"].includes(tab)) {
      const currentScope = tab === "files" ? window.ITDLibrary.stageId() : tab === "review" && reviewStage !== undefined ? reviewStage :
        window.ITDProjectState.selectedStage(project.stages,routeStageId)?.id ?? 0;
      const hash = "#project=" + project.id + "&stage=" + currentScope + "&section=" + tab +
        (tab === "files" && options.fileCategory ? "&category=" + options.fileCategory : "");
      history.replaceState(null,"",hash);
    } else if (location.hash.startsWith("#project=")) history.replaceState(null,"",location.pathname + location.search);
    if (tab === "overview" && project) renderProjectOverview(project,admin);
    if (tab === "project-tasks") loadProjectTasks($("project-task-list"),project.id);
    if (tab === "project-history") $("project-history-list").replaceChildren(window.ITDUI.historyList(window.ITDUI.historyRows(project)));
    document.querySelectorAll("[data-tab]").forEach((button) => {
      const value = button.dataset.tab;
      button.hidden =
        value === "management" ||
        (adminTabs.includes(value) && !admin) ||
        (clientTabs.includes(value) && admin) ||
        (projectTabNames.includes(value) && !inProject);
      const selected =
        value === tab ||
        (inProject && value === (admin ? "projects" : "client-projects"));
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex =
        selected || button.closest("#studio-navigation") ? 0 : -1;
      button.classList.toggle("is-active", selected);
    });
    document.querySelectorAll("[data-tab-panel]").forEach((panel) => {
      panel.hidden = panel.dataset.tabPanel !== tab;
    });
    $("project-content").hidden = !inProject;
    $("project-heading").hidden = !inProject;
    $("project-navigation").hidden = !inProject;
    $("admin-panel").hidden = tab !== "management" || !admin;
    $("empty-state").hidden = true;
    $("shell-back").hidden = !inProject && tab !== "create-project";
    $("shell-back").textContent =
      inProject && returnClientId ? "← К карточке клиента" : "← К проектам";
    const titles = {
      workspace: "Главная",
      projects: "Проекты",
      clients: "Клиенты",
      tasks: "Задачи",
      recovery: "Запросы на восстановление",
      notifications: "Уведомления",
      "create-project": "Новый проект",
      "client-home": "Главная",
      "client-projects": "Мои проекты",
      "client-review": "Решения",
      profile: "Мой профиль",
    };
    $("shell-location").textContent = inProject
      ? "Проекты / " + project.title
      : titles[tab] || "Главная";
    $("shell-role-label").textContent = admin
      ? "Рабочее пространство студии"
      : "Личный кабинет";
    if (!keepMenu) {
      document.body.classList.remove("menu-open");
      $("mobile-menu-button")?.setAttribute("aria-expanded", "false");
    }
    if (tab === "recovery" && admin) refreshRecovery();
    if (tab === "settings" && admin)
      window.ITDAdmin?.openSettings(selectedId, options);
    window.ITDWorkspace?.onTab(tab);
    window.ITDInvitations?.onTab(tab);
    window.ITDAdmin?.onTab(tab);
    const reviewReady = options.keepReview && tab === "review"
      ? undefined
      : window.ITDReview?.onTab(tab, reviewStage);
    window.ITDLibrary?.onTab(tab);
    window.ITDClientWorkspace?.onTab(tab);
    window.ITDUI?.syncShell(user, tab, inProject, selectTab);
    return reviewReady;
  }
  async function openProject(id, options = {}) {
    id = Number(id);
    if (!(await window.ITDUploads.allowSwitch(id)))
      throw new Error("Переход отменён. Подготовленная загрузка сохранена.");
    const currentUser = user;
    await refresh();
    if (!user || user !== currentUser) throw new Error("Сессия изменилась.");
    const project = projects.find((p) => p.id === id);
    if (!project) throw new Error("Проект недоступен.");
    if (options.stageId != null && options.stageId !== 0 && !project.stages.some((s) => s.id === options.stageId))
      throw new Error("Выбранный этап больше недоступен.");
    if (Object.hasOwn(options, "stageId")) routeStageId = options.stageId ?? 0;
    else if (selectedId !== id) routeStageId = null;
    selectedId = id;
    returnClientId = options.clientId || null;
    activeTab = options.tab || "overview";
    return render(options);
  }
  window.addEventListener("itd-stage-opened", ({detail}) => {
    const project = projects.find(p=>p.id === selectedId);
    if (!project || activeTab !== "review" || detail?.projectId !== project.id) return;
    if (detail.stageId !== 0 && !project.stages.some(s=>s.id === detail.stageId)) return;
    routeStageId = detail.stageId;
    history.replaceState(null,"","#project=" + project.id + "&stage=" + detail.stageId + "&section=review");
  });
  async function openProjectMaterial(pid, mid, vid, options) {
    await openProject(pid, { tab: "overview" });
    return window.ITDReview.open(mid, vid, undefined, options);
  }
  function projectAction(label, action) {
    const button = node("button", label, "text-button");
    button.type = "button";
    button.addEventListener("click", () =>
      Promise.resolve()
        .then(action)
        .catch((error) => message(error.message, true)),
    );
    return button;
  }
  function openUpload(stageId = null, category = "result") {
    const form = $("upload-file-form"),
      dialog = $("library-upload-dialog");
    const prepared = form.querySelector('input[type="file"]').files.length;
    if (
      prepared &&
      (form.elements.stageId.value !== String(stageId ?? "") ||
        form.elements.category.value !== category)
    ) {
      if (
        !window.confirm(
          "Выбраны файлы для другого раздела. Отменить подготовленную очередь и открыть новую загрузку?",
        )
      )
        return;
      window.ITDUploads.discard(form);
    }
    if (!form.elements.file.files.length) form.elements.review.checked = false;
    $("library-upload-message").textContent = "";
    form.elements.stageId.value = String(stageId ?? "");
    form.elements.category.value = category;
    form.elements.category.dispatchEvent(new Event("change"));
    if (!dialog.open) dialog.showModal();
    form.querySelector('input[type="file"]').focus({ preventScroll: true });
  }
  function download(file, label = "Скачать") {
    const link = node("a", label, "file-download");
    link.href = `/api/files/${encodeURIComponent(file.id)}/download`;
    link.download = file.name;
    link.setAttribute("aria-label", `${label}: ${file.name}`);
    return link;
  }
  function fileRow(file, project) {
    const item = node("div", undefined, "file-item");
    const document =
      file.category === "document"
        ? (file.document ?? {
            title: file.name.replace(/\.[^.]+$/, ""),
            kind: "Документ",
            number: "",
            date: "",
          })
        : null;
    if (document) item.classList.add("document-card");
    const ext = file.name.split(".").pop().toUpperCase();
    const icon = node("span", ext.length <= 5 ? ext : "FILE", "file-icon");
    icon.setAttribute("aria-hidden", "true");
    const info = node("div", undefined, "file-info");
    const stage = project.stages.find((s) => s.id === file.stageId);
    const size =
      file.size >= 1024 * 1024
        ? `${(file.size / (1024 * 1024)).toFixed(1)} МБ`
        : `${(file.size / 1024).toFixed(1)} КБ`;
    info.append(
      node("span", document?.title || file.name, "file-name"),
      node(
        "span",
        `${size}${stage ? ` · ${stage.title}` : " · Без привязки к этапу"}`,
        "file-meta",
      ),
    );
    if (document) {
      const requisites = [
        document.kind || "Документ",
        document.number ? `№ ${document.number}` : "",
        document.date
          ? `от ${new Date(document.date + "T00:00:00").toLocaleDateString("ru-RU")}`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");
      info.append(
        node("span", requisites, "document-card-requisites"),
        node("span", `Файл: ${file.name}`, "document-card-filename"),
      );
    }
    item.append(icon, info);
    if (window.ITDViewer?.supported(file))
      item.append(
        window.ITDViewer.control(
          file,
          project.files.filter(
            (candidate) =>
              candidate.category === "result" &&
              candidate.stageId === file.stageId &&
              (!candidate.review || candidate.review.isCurrent),
          ),
        ),
      );
    item.append(download(file));
    if (file.review) item.append(window.ITDReview.reviewControl(file));
    return item;
  }
  function deleteFileButton(file, container) {
    if (file.review) return document.createDocumentFragment();
    const button = node("button", "Удалить", "file-delete");
    button.type = "button";
    button.setAttribute("aria-label", `Удалить файл ${file.name}`);
    button.addEventListener("click", () => {
      if (window.confirm(`Удалить файл «${file.name}»?`))
        busy(container, async () => {
          await api(
            `/api/projects/${file.projectId ?? selectedId}/files/${file.id}`,
            "DELETE",
            { expectedStageId: file.stageId ?? null },
          );
          await refresh();
          message("Файл удалён");
        });
    });
    return button;
  }
  function displayStageDate(value) {
    if (!value) return "Без срока";
    const [y, m, d] = value.split("-").map(Number);
    return new Date(y, m - 1, d).toLocaleDateString("ru-RU");
  }
  function localCalendarToday() {
    const parts = new Intl.DateTimeFormat("en-US", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const values = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );
    return `${values.year}-${values.month}-${values.day}`;
  }
  function stageEditor(stage) {
    const details = node("details", undefined, "stage-edit");
    details.append(node("summary", "Редактировать этап"));
    const form = node("form", undefined, "stage-edit-form");
    const title = node("input");
    title.name = "title";
    title.value = stage.title;
    title.required = true;
    title.maxLength = 200;
    title.setAttribute("aria-label", "Название этапа");
    const status = node("select");
    status.name = "status";
    status.setAttribute("aria-label", "Статус этапа");
    for (const [value, label] of Object.entries(statuses))
      status.add(new Option(label, value));
    status.value = stage.status;
    const description = node("textarea");
    description.name = "description";
    description.value = stage.description;
    description.maxLength = 10000;
    description.setAttribute("aria-label", "Описание этапа");
    const save = node("button", "Сохранить этап");
    save.type = "submit";
    form.append(title, status, description);
    for (const [name, label, value] of [
      ["startDate", "Дата начала", stage.startDate],
      ["plannedEndDate", "Плановая дата завершения", stage.plannedEndDate],
    ]) {
      const caption = node("label", label),
        field = node("input");
      field.type = "date";
      field.name = name;
      field.value = value || "";
      field.setAttribute("aria-label", label);
      caption.append(field);
      form.append(caption);
    }
    form.append(
      node(
        "p",
        "«Согласован» — решения клиента получены. «Завершён» — студия выполнила все работы по этапу. Для завершения выберите этот статус и сохраните этап; процент согласованных или завершённых этапов при этом не удваивается.",
        "stage-status-help",
      ),
      save,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      busy(form, async () => {
        await api(`/api/stages/${stage.id}`, "PATCH", {
          ...values,
          startDate: values.startDate || null,
          plannedEndDate: values.plannedEndDate || null,
        });
        await refresh();
        message("Этап обновлён");
      });
    });
    details.append(form);
    return details;
  }
  async function loadProjectTasks(host, pid, scope) {
    if (user?.role !== "admin") return;
    const requestedUser = user;
    const ticket = String(Number(host.dataset.ticket || 0) + 1);
    host.dataset.ticket = ticket;
    host.replaceChildren(node("p","Загрузка задач…","muted"));
    const valid = () => requestedUser === user && pid === selectedId && host.isConnected && host.dataset.ticket === ticket;
    try {
      const result = await api("/api/admin/tasks?projectId=" + pid + "&status=active");
      if (!valid()) return;
      const visible = result.tasks.filter(task => scope === undefined || (task.stageId ?? 0) === scope);
      host.replaceChildren();
      for (const task of visible.slice(0,scope === undefined ? visible.length : 3)) {
        const b = projectAction(task.title, () => window.ITDWorkspace.openTask(task.id));
        b.append(node("small",task.dueDate ? "Срок — " + window.ITDUI.date(task.dueDate) : "Без срока"));
        host.append(b);
      }
      if (!visible.length) host.append(node("p","Открытых задач пока нет.","muted"));
      if (scope === undefined && window.ITDUI.active(projects.find(p=>p.id === pid))) host.append(projectAction("Создать задачу",()=>window.ITDWorkspace.newTask(pid)));
    } catch (error) { if (valid()) host.replaceChildren(node("p",error.message,"error")); }
  }
  function renderProjectOverview(project, admin) {
    const host = $("project-route"), requestedUser = user;
    window.ITDApprovalThumbnails.clear(host);
    const openFile = (entry, panel) => entry.file.review
      ? openProjectMaterial(project.id,entry.file.review.materialId,entry.file.review.versionId,{panel})
      : window.ITDViewer.supported(entry.file)
        ? window.ITDViewer.control(entry.file,[entry.file],"Открыть файл").click()
        : selectTab("results",{stageId:entry.file.stageId});
    async function loadAttention(feature, links, scope) {
      const valid = () => feature.isConnected && selectedId === project.id && user === requestedUser && activeTab === "overview";
      try {
        const data = await api("/api/approval-center/projects/" + project.id + "/stages/" + scope);
        if (!valid()) return;
        const latest = data.packages[0];
        if (latest) links.append(projectAction("Последняя ведомость →", async () => {
          await selectTab("review",{stageId:scope});
          if (selectedId === project.id && activeTab === "review") await window.ITDApprovalCenter.showPackage(latest.id);
        }));
        if (!admin || !window.ITDUI.active(project)) return;
        let m = data.materials.find(item => item.currentVersion.file.review.reopenedNoteId ||
          (item.currentVersion.status === "changes_requested" && !item.canApproveAfterCorrection));
        let thread;
        if (!m) {
          const dashboard = await api("/api/admin/workspace?timeZone=" + encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"));
          if (!valid()) return;
          thread = dashboard.attention.find(item => item.projectId === project.id && (item.stageId ?? 0) === scope && item.reasons.includes("unanswered_comment"));
          if (thread) m = data.materials.find(item => item.id === thread.materialId);
        }
        if (!m) return;
        const v = thread ? m.versions.find(version=>version.id === thread.versionId) : m.currentVersion;
        if (!v) return;
        const notes = [...m.notes.filter(n => n.versionId === v.id && ["open","reopened"].includes(n.status)),
          ...m.returnComments.filter(c=>c.versionId === v.id)];
        const card = node("section", undefined, "project-action-card");
        if (!thread) card.dataset.reason = "changes_requested";
        const copy = node("div");
        copy.append(node("h2",thread ? "Клиент ждёт ответа" : "Нужны исправления"), node("p",window.ITDUI.materialLabel({title:m.title,file:v.file}) + " · Версия " + v.versionNumber));
        const returned = m.notes.find(n => n.id === v.file.review.reopenedNoteId);
        const quote = thread?.lastClientMessage?.body ?? returned?.history.findLast(e => e.type === "reopened")?.body ?? notes[0]?.body;
        if (quote) copy.append(node("blockquote",quote));
        const actions = node("div",undefined,"overview-links");
        actions.append(projectAction(thread ? "Открыть обсуждение" : "Открыть замечания",async () => {
          const opened = await openProjectMaterial(project.id,m.id,v.id,{panel:"notes"});
          if (thread && opened) window.ITDReview.openDiscussion();
        }));
        if (!thread) actions.append(projectAction("Загрузить исправление",()=>openProjectMaterial(project.id,m.id,v.id,{panel:"revision"})));
        copy.append(actions);
        const fileCard = projectAction("", () => openProjectMaterial(project.id,m.id,v.id,{panel:"viewer"}));
        fileCard.className = "itd-file-card project-action-file";
        fileCard.setAttribute("aria-label", "Открыть файл: " + v.file.name);
        fileCard.append(window.ITDUI.fileCardContent(v.file, {
          preview: window.ITDApprovalThumbnails.mount(v.file,{width:320,height:180}),
          actionLabel: "Открыть файл",
        }));
        card.append(copy,fileCard);
        feature.replaceChildren(card);
      } catch (error) {
        if (valid()) links.append(node("p","Сведения о согласовании недоступны. " + error.message,"error"));
      }
    }
    host.replaceChildren(window.ITDUI.projectOverview(project,{
      admin, featured: !admin && window.ITDClientWorkspace.projectDecision(project,routeStageId),
      openStage:showStageOverview, openTab:selectTab, upload:openUpload, openFile,
      loadTasks:(target, scope)=>loadProjectTasks(target,project.id,scope), loadAttention,
    },routeStageId));
  }
  function render(navigation = {}) {
    const admin = user.role === "admin";
    if ($("user-avatar"))
      $("user-avatar").textContent = user.name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((part) => part[0])
        .join("")
        .toUpperCase();
    $("user-name").textContent = user.name;
    const project = projects.find((p) => p.id === selectedId);
    window.ITDUploads?.reconcile();
    $("empty-state").hidden = !!project || admin;
    $("project-content").hidden = !project;
    for (const id of ["add-stage-form", "upload-file-form"])
      $(id).hidden = !project;
    if (!project) {
      window.ITDReview?.setProject(null);
      window.ITDLibrary?.setProject(null);
      return selectTab(activeTab, navigation);
    }
    $("project-title").textContent = project.title;
    $("project-client").replaceChildren();
    if (admin && project.clientId !== null)
      $("project-client").append(
        projectAction(`${project.clientName} · ${project.clientEmail}`, () =>
          window.ITDAdmin.openClient(project.clientId),
        ),
      );
    else
      $("project-client").textContent =
        project.clientId === null
          ? "Без клиента"
          : `${project.clientName} · ${project.clientEmail}`;
    $("project-actions").replaceChildren();
    if (admin) {
      const selectedStage = window.ITDProjectState.selectedStage(project.stages, routeStageId);
      if (project.clientId === null)
        $("project-actions").append(
          projectAction("Назначить клиента", () =>
            selectTab("settings", { assign: true }),
          ),
        );
      $("project-actions").append(
        projectAction("Добавить этап", () => {
          selectTab("management");
          $("add-stage-form").closest("details").open = true;
          $("stage-title").focus();
        }),
        projectAction("Загрузить материал", () => openUpload(selectedStage?.id)),
        projectAction("Добавить документ", () => openUpload(selectedStage?.id, "document")),
        projectAction("Создать задачу", () =>
          window.ITDWorkspace.newTask(project.id),
        ),
      );
    }
    $("project-status").textContent = project.status;
    $("project-description").textContent = project.description || "";
    const cover = $("project-cover");
    window.ITDApprovalThumbnails.clear(cover);
    cover.replaceChildren(window.ITDUI.projectCover(project));
    $("project-details").append($("project-heading").querySelector(".project-heading-progress"));
    const state = window.ITDProjectState.progress(project.stages);
    const completed = state.completed,
      progress = state.percent;
    $("project-header-progress").value = progress;
    $("project-header-progress").hidden = !state.total;
    $("project-header-progress").setAttribute("aria-label", state.label);
    $("project-header-progress-text").textContent = state.total
      ? `${progress}% · ${state.label}. ${state.detail}`
      : state.label;
    const current = window.ITDProjectState.currentStage(project.stages);
    const setText = (id, value) => {
      if ($(id)) $(id).textContent = value;
    };
    setText("overview-stage-count", `${completed} из ${project.stages.length}`);
    setText("overview-file-count", String(project.files.length));
    setText(
      "overview-progress-text",
      project.stages.length ? `${progress}%` : "Нет этапов",
    );
    if ($("project-progress")) {
      $("project-progress").value = progress;
      $("project-progress").setAttribute("aria-label", state.label);
    }
    setText(
      "overview-next-stage",
      current?.title ||
        (project.stages.length
          ? state.approved
            ? "Согласованные этапы ожидают завершения студией"
            : "Все этапы завершены"
          : "Этапы ещё не добавлены"),
    );
    setText(
      "overview-next-action",
      current
        ? admin
          ? "Следите за решениями в разделе «Согласования». Добавляйте материалы из этапа проекта."
          : "Посмотрите материалы этапа. Решения и комментарии доступны в разделе «Согласования»."
        : project.stages.length
          ? state.approved
            ? "Согласование не меняет этап на «Завершён» автоматически. Завершение отмечает администратор после выполнения работ."
            : "Все этапы завершены. Доступные результаты и документы можно скачать в соответствующих разделах."
          : admin
            ? "Нажмите «Добавить этап», чтобы составить план проекта."
            : "Новые этапы и материалы появятся здесь после публикации студией.",
    );
    const preview = $("overview-stage-preview");
    if (preview) {
      preview.replaceChildren();
      if (current)
        preview.append(
          node("span", statuses[current.status], "stage-status"),
          node("p", current.description || "Описание этапа пока не добавлено."),
        );
    }
    const recent = $("overview-recent-files");
    if (recent) {
      recent.replaceChildren();
      for (const file of project.files.slice(-3).reverse())
        recent.append(fileRow(file, project));
      if (!project.files.length) empty(recent, "Материалы пока не загружены.");
    }
    const stageList = $("stage-list");
    stageList.replaceChildren();
    const stageSelect = $("upload-file-form").elements.namedItem("stageId");
    const previousStage = stageSelect.value;
    stageSelect.replaceChildren(new Option("Без привязки к этапу", ""));
    project.stages.forEach((stage, index) => {
      stageSelect.add(new Option(stage.title, String(stage.id)));
      const item = node(
        "article",
        undefined,
        `stage-card stage-${stage.status}`,
      );
      item.dataset.stageId = String(stage.id);
      const number = node("span", String(index + 1), "stage-number");
      number.setAttribute("aria-hidden", "true");
      const content = node("div", undefined, "stage-body");
      content.append(
        node("h3", stage.title),
        node("p", statuses[stage.status] || stage.status, "stage-status"),
        node("p", stage.description || "Описание этапа пока не добавлено."),
      );
      content.append(
        node(
          "p",
          `Начало: ${displayStageDate(stage.startDate)} · Срок: ${displayStageDate(stage.plannedEndDate)}`,
          "stage-dates",
        ),
      );
      if (
        stage.plannedEndDate &&
        stage.plannedEndDate < localCalendarToday() &&
        stage.status !== "completed" &&
        !["Архив", "Завершён"].includes(project.status)
      )
        content.append(node("span", "Срок этапа прошёл", "deadline-warning"));
      const stageFiles = window.ITDProjectFiles.entries(project).filter(
        (e) => e.file.stageId === stage.id,
      );
      content.append(
        projectAction(`Файлы этапа · ${stageFiles.length}`, () => {
          window.ITDLibrary.filterStage(stage.id);
          selectTab("files");
        }),
      );
      if (admin)
        content.append(
          projectAction("Загрузить материал в этап", () =>
            openUpload(stage.id),
          ),
        );
      if (stage.status === "approved")
        content.append(
          node(
            "p",
            "Материалы согласованы. Завершение этапа отмечает студия после выполнения всех работ.",
            "stage-status-help",
          ),
        );
      if (admin) content.append(stageEditor(stage));
      item.append(number, content);
      if (admin) stageList.append(item);
    });
    if (admin && !project.stages.length)
      empty(stageList, "Рабочий план пока не заполнен.");
    if (
      [...stageSelect.options].some((option) => option.value === previousStage)
    )
      stageSelect.value = previousStage;
    window.ITDLibrary?.setProject(project);
    window.ITDReview?.setProject(project);
    const tabReady = selectTab(activeTab, navigation);
    window.ITDUploads?.reconcile();
    return tabReady;
  }
  async function refresh({ versionProjectId } = {}) {
    if (versionProjectId == null) window.ITDViewer?.invalidate();
    const currentUser = user;
    const result = await api("/api/projects");
    if (!user || user !== currentUser) return;
    if (versionProjectId == null) projects = result.projects;
    else {
      const updated = result.projects.find((item) => item.id === versionProjectId);
      projects = projects.map((item) => item.id === versionProjectId ? updated : item).filter(Boolean);
      if (selectedId !== versionProjectId) return;
    }
    if (!projects.some((item) => item.id === selectedId)) selectedId = null;
    return render({ preserveMenu: true, keepReview: versionProjectId != null });
  }
  async function refreshClients() {
    if (user?.role !== "admin") return;
    const currentUser = user;
    const { clients, stageTemplates } = await api("/api/clients");
    if (!user || user !== currentUser) return;
    const select = $("create-project-form").elements.namedItem("clientId");
    const previous = select.value;
    select.replaceChildren(new Option("Без клиента — назначить позже", ""));
    if (stageTemplates) {
      const checked = new Set(
        [...$("create-project-stages").querySelectorAll("input:checked")].map(
          (input) => input.value,
        ),
      );
      $("create-project-stages").replaceChildren(
        node("legend", "Этапы проекта"),
        node(
          "p",
          "Отметьте только нужные этапы. Остальные можно добавить позже.",
          "muted",
        ),
      );
      for (const template of stageTemplates) {
        const label = node("label", undefined, "stage-template-option"),
          input = node("input");
        input.type = "checkbox";
        input.name = "stages";
        input.value = template.key;
        input.checked = checked.has(template.key);
        label.append(input, node("span", template.title));
        $("create-project-stages").append(label);
      }
    }
    for (const client of clients) {
      const option = new Option(
        `${client.name} (${client.email})${client.isActive === false ? " — доступ отключён" : ""}`,
        String(client.id),
      );
      option.disabled = client.isActive === false;
      select.add(option);
    }
    if (
      clients.some(
        (client) => String(client.id) === previous && client.isActive !== false,
      )
    )
      select.value = previous;
  }

  // Guided onboarding, scoped to the signed-in client and stored per account.
  const onboarding = (() => {
    // Account IDs can be reused after a database reset. Pair the ID with
    // the account creation time so a new client never inherits an old
    // browser's "already completed" marker.
    const key = (account, mode) =>
      `itd-client-tour-v5:${account.id}:${account.createdAt ?? "legacy"}:${mode}`;

    // Global navigation is at the top on desktop and in the opened menu on mobile.
    // The tour always highlights the navigation button, not empty page content.
    const emptySteps = [
      {
        title: "Главная",
        text: "Когда студия назначит вам проект, здесь появятся его название, текущий этап и прогресс. Сейчас проект ещё не назначен — это нормально.",
        tab: "client-home",
        target: "#tab-client-home",
      },
      {
        title: "Мои проекты",
        text: "Все назначенные студией проекты появятся в этом разделе. Здесь вы сможете открыть проект и посмотреть этапы, материалы и документы.",
        tab: "client-projects",
        target: "#tab-client-projects",
      },
      {
        title: "Решения",
        text: "Здесь появятся материалы студии. Вы сможете согласовать их, попросить правки и вернуться к отправленным замечаниям.",
        tab: "client-review",
        target: "#tab-client-review",
      },
      {
        title: "Уведомления",
        text: "Здесь появятся сообщения о новых материалах и событиях проекта. Пока раздел может быть пустым.",
        tab: "notifications",
        target: "#tab-notifications",
      },
      {
        title: "Мой профиль",
        text: "Здесь можно проверить и обновить контактные данные. Когда проект появится, вы сможете пройти отдельный обзор работы с ним.",
        tab: "profile",
        target: "#tab-profile",
      },
    ];
    const projectSteps = [
      {
        title: "Главная",
        text: "На главной странице видно текущее состояние проекта, его этапы и общий прогресс работы.",
        tab: "client-home",
        target: "#tab-client-home",
      },
      {
        title: "Мои проекты",
        text: "Здесь собраны ваши проекты. Откройте нужный, чтобы посмотреть его этапы, материалы и документы.",
        tab: "client-projects",
        target: "#tab-client-projects",
      },
      {
        title: "Решения",
        text: "Здесь можно согласовать материал, открыть отправленное замечание и посмотреть, что исправила студия.",
        tab: "client-review",
        target: "#tab-client-review",
      },
      {
        title: "Уведомления",
        text: "Здесь отображаются события и обновления по проекту.",
        tab: "notifications",
        target: "#tab-notifications",
      },
      {
        title: "Мой профиль",
        text: "Здесь можно изменить контактные данные и проверить сведения своей учётной записи.",
        tab: "profile",
        target: "#tab-profile",
      },
    ];
    let steps = [],
      mode = null;
    let layer = null,
      panel = null,
      frame = null,
      owner = null;
    let activeStep = -1,
      target = null,
      busy = false,
      session = 0,
      previousFocus = null;
    const hasSeen = (account, journey) => {
      try {
        return window.localStorage.getItem(key(account, journey)) === "done";
      } catch {
        return false;
      }
    };
    const markSeen = (account, journey) => {
      try {
        window.localStorage.setItem(key(account, journey), "done");
      } catch {
        /* Private browsing can disable storage. */
      }
    };
    const makeButton = (label, onClick, className) => {
      const el = node("button", label, className);
      el.type = "button";
      el.addEventListener("click", onClick);
      return el;
    };
    const onKeys = (event) => {
      if (!layer) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        finish(true);
      } else if (event.key === "Tab") {
        const items = [...panel.querySelectorAll("button:not([disabled])")];
        if (!items.length) return;
        const first = items[0],
          last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    function mount() {
      previousFocus = document.activeElement;
      layer = node("div", undefined, "itd-tour-layer is-intro");
      layer.id = "itd-tour-layer";
      layer.setAttribute("role", "dialog");
      layer.setAttribute("aria-modal", "true");
      layer.setAttribute("aria-label", "Знакомство с личным кабинетом");
      frame = node("div", undefined, "itd-tour-focus");
      frame.setAttribute("aria-hidden", "true");
      panel = node("section", undefined, "itd-tour-panel");
      layer.append(frame, panel);
      document.body.append(layer);
      document.addEventListener("keydown", onKeys, true);
      window.addEventListener("resize", position);
      window.addEventListener("scroll", position, true);
    }
    function position() {
      if (!layer || activeStep < 0 || !target || !target.isConnected) return;
      const rect = target.getBoundingClientRect();
      const pad = 8,
        vw = innerWidth,
        vh = innerHeight;
      const left = Math.max(8, rect.left - pad);
      const top = Math.max(8, rect.top - pad);
      frame.style.left = left + "px";
      frame.style.top = top + "px";
      frame.style.width = Math.min(vw - left - 8, rect.width + 2 * pad) + "px";
      frame.style.height = Math.min(vh - top - 8, rect.height + 2 * pad) + "px";
      if (vw < 720) {
        panel.style.left = "12px";
        panel.style.right = "12px";
        panel.style.top = "auto";
        panel.style.bottom = "12px";
      } else {
        const width = Math.min(410, vw - 32);
        const height = panel.offsetHeight || 260;
        const below = rect.bottom + 20;
        const above = rect.top - height - 20;
        const y =
          below + height <= vh - 14
            ? below
            : above >= 14
              ? above
              : Math.max(14, vh - height - 14);
        panel.style.width = width + "px";
        panel.style.left =
          Math.max(14, Math.min(vw - width - 14, rect.left)) + "px";
        panel.style.top = y + "px";
        panel.style.right = "auto";
        panel.style.bottom = "auto";
      }
    }
    const notice = (text, klass) => node("p", text, klass);
    function showWelcome() {
      activeStep = -1;
      target = null;
      layer.classList.add("is-intro");
      panel.removeAttribute("style");
      frame.hidden = true;
      panel.replaceChildren();
      const brand = node("img");
      brand.src = "/assets/brand/itd-logo.svg";
      brand.alt = "ITD Studio";
      brand.className = "itd-tour-logo";
      const name = String(owner.name || "")
        .trim()
        .split(/\s+/)[0];
      panel.append(
        brand,
        notice("ВАШЕ ПРОСТРАНСТВО ПРОЕКТА", "itd-tour-eyebrow"),
        node("h2", name ? `Добро пожаловать, ${name}!` : "Добро пожаловать!"),
        notice(
          mode === "empty"
            ? "Вы получили доступ к кабинету ITD Studio. Проект пока не назначен — покажем, где он появится и как следить за новостями студии."
            : "Ваш проект уже доступен. Покажем, где смотреть его этапы, материалы, согласования и документы.",
          "itd-tour-description",
        ),
        notice(
          `${steps.length} коротких шагов · меньше минуты`,
          "itd-tour-caption",
        ),
      );
      const actions = node("div", undefined, "itd-tour-actions");
      actions.append(
        makeButton("Пропустить", () => finish(true), "itd-tour-secondary"),
        makeButton(
          "Начать обзор →",
          () => void showStep(0),
          "itd-tour-primary",
        ),
      );
      panel.append(actions);
      actions.lastElementChild.focus();
    }
    async function navigate(step) {
      selectTab(step.tab);
      // At <= 1100px global navigation moves to the mobile sidebar.
      // Open the menu after switching tabs so the highlighted button is visible.
      const mobile = matchMedia("(max-width: 1100px)").matches;
      document.body.classList.toggle("menu-open", mobile);
      document
        .getElementById("mobile-menu-button")
        ?.setAttribute("aria-expanded", String(mobile));
      const candidate = document.querySelector(step.target);
      if (!candidate || candidate.hidden || !candidate.getClientRects().length)
        throw new Error("Пункт меню недоступен: " + step.tab);
      return candidate;
    }
    async function showStep(index) {
      if (!layer || busy) return;
      if (index >= steps.length) {
        finish(true);
        return;
      }
      if (index < 0) {
        showWelcome();
        return;
      }
      busy = true;
      const ticket = session;
      const step = steps[index];
      try {
        const found = await navigate(step);
        if (!layer || ticket !== session || user !== owner) return;
        activeStep = index;
        target = found;
        layer.classList.remove("is-intro");
        frame.hidden = false;
        panel.replaceChildren();
        panel.removeAttribute("style");
        panel.append(
          notice(
            `ШАГ ${String(index + 1).padStart(2, "0")} / ${String(steps.length).padStart(2, "0")}`,
            "itd-tour-eyebrow",
          ),
          node("h2", step.title),
          notice(step.text, "itd-tour-description"),
        );
        const bar = node("div", undefined, "itd-tour-progress");
        bar.style.gridTemplateColumns = `repeat(${steps.length}, minmax(0, 1fr))`;
        for (let i = 0; i < steps.length; i++) {
          const dash = node("span");
          if (i <= index) dash.className = "is-done";
          bar.append(dash);
        }
        const actions = node("div", undefined, "itd-tour-actions");
        actions.append(
          makeButton("Пропустить", () => finish(true), "itd-tour-secondary"),
          makeButton(
            "← Назад",
            () => void showStep(index - 1),
            "itd-tour-secondary",
          ),
          makeButton(
            index === steps.length - 1 ? "Завершить ✓" : "Далее →",
            () => void showStep(index + 1),
            "itd-tour-primary",
          ),
        );
        panel.append(bar, actions);
        const back = actions.children[1];
        back.disabled = index === 0;
        target?.scrollIntoView({
          behavior: "instant",
          block: "nearest",
          inline: "nearest",
        });
        requestAnimationFrame(() => {
          if (layer && ticket === session) position();
        });
        actions.lastElementChild.focus();
      } catch (error) {
        if (layer && ticket === session) {
          message(
            "Не удалось открыть шаг экскурсии: " + (error.message || "ошибка"),
            true,
          );
          finish(false);
        }
      } finally {
        busy = false;
      }
    }
    function finish(save) {
      session++;
      if (save && owner) markSeen(owner, mode);
      if (!layer) return;
      layer.remove();
      layer = panel = frame = target = null;
      activeStep = -1;
      busy = false;
      owner = null;
      mode = null;
      steps = [];
      document.removeEventListener("keydown", onKeys, true);
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
      if (user?.role === "client") selectTab("client-home");
      document.body.classList.remove("menu-open");
      document
        .getElementById("mobile-menu-button")
        ?.setAttribute("aria-expanded", "false");
      if (previousFocus?.isConnected)
        previousFocus.focus({ preventScroll: true });
      previousFocus = null;
    }
    function start(force = false) {
      if (user?.role !== "client" || layer) return;
      const nextMode = projects.length ? "project" : "empty";
      if (!force && hasSeen(user, nextMode)) return;
      mode = nextMode;
      steps = nextMode === "empty" ? emptySteps : projectSteps;
      owner = user;
      session++;
      mount();
      showWelcome();
    }
    return { start, close: () => finish(false) };
  })();
  async function enter(nextUser) {
    window.ITDUploads?.reset();
    $("library-upload-dialog")?.close();
    window.ITDLibrary?.reset();
    window.ITDWorkspace?.reset();
    window.ITDInvitations?.reset();
    window.ITDAdmin?.reset();
    window.ITDReview?.reset();
    clearRecovery();
    window.ITDClientWorkspace?.reset();
    user = nextUser;
    selectedId = null;
    routeStageId = null;
    returnClientId = null;
    activeTab = user.role === "admin" ? "workspace" : "client-home";
    $("project-overview-label").textContent =
      user.role === "admin" ? "Обзор проекта" : "Обзор";
    if (user.role === "admin")
      recoveryTimer = setInterval(() => {
        if (activeTab !== "recovery") return;
        const current = recoveryCurrent?.request;
        if (
          current &&
          current.status === "approved" &&
          recoveryStatus(current) === "expired"
        ) {
          current.status = "expired";
          const listed = recoveryRequests.find(
            (item) => item.id === current.id,
          );
          if (listed) listed.status = "expired";
          recoveryLinks.delete(current.id);
          renderRecoveryList();
          renderRecoveryDetail();
        }
      }, 1000);
    $("login-view").hidden = true;
    $("app-view").hidden = false;
    $("user-name").textContent = user.name;
    $("user-role").textContent =
      user.role === "admin" ? "Администратор" : "Клиент";
    const deepLink = new URLSearchParams(location.hash.slice(1));
    await refresh();
    const requestedProject = projects.find(p=>p.id === Number(deepLink.get("project")));
    if (requestedProject && deepLink.has("stage")) {
      const scope = Number(deepLink.get("stage"));
      const target = deepLink.get("section");
      if (Number.isSafeInteger(scope) && (scope === 0 || requestedProject.stages.some(s=>s.id === scope))
          && ["overview","files","review","project-history","project-tasks"].includes(target)) {
        selectedId = requestedProject.id;
        routeStageId = scope;
        activeTab = target;
        if (target === "files") {
          window.ITDLibrary.setProject(requestedProject);
          const category = deepLink.get("category");
          window.ITDLibrary.showScope(["document","result"].includes(category) ? category : "all",scope);
        }
        await render({stageId:scope, fileCategory:deepLink.get("category")});
      } else message("Выбранный раздел или этап больше недоступен.",true);
    }
    await refreshClients();
    window.ITDReview?.start();
    $("client-guide-trigger").hidden = user.role !== "client";
    document.body.dataset.cabinetReady = "true";
    onboarding.start();
  }
  function authTab(register) {
    if (register && !registrationAllowed) register = false;
    $("recovery-auth").hidden = true;
    $("login-form").hidden = register;
    $("register-form").hidden = !register;
    $("show-login").setAttribute("aria-pressed", String(!register));
    $("show-register").setAttribute("aria-pressed", String(register));
    $("auth-heading").textContent = register
      ? "Создать аккаунт"
      : "Вход в проект";
    $("login-error").textContent = "";
    $("register-error").textContent = "";
  }
  const recoveryStatuses = {
    new: "Новый",
    approved: "Одобрен",
    used: "Использован",
    expired: "Истёк",
    rejected: "Отклонён",
  };
  const recoveryEvents = {
    requested: "Запрос получен",
    viewed: "Просмотрен",
    approved: "Запрос одобрен",
    issued: "Ссылка создана",
    reissued: "Создана новая ссылка",
    rejected: "Отклонён",
    copied: "Ссылка скопирована",
    used: "Пароль изменён",
    expired: "Срок ссылки истёк",
    superseded: "Прежняя ссылка аннулирована",
  };
  let recoveryEpoch = 0,
    recoverySelection = null,
    recoveryDetailVersion = 0;
  let recoveryRequests = [],
    recoveryCurrent = null,
    recoveryTimer;
  const recoveryLinks = new Map();
  const recoveryBase = "/api/admin/password-recovery/requests";
  const recoveryDate = (value) =>
    value ? new Date(value).toLocaleString("ru-RU") : "—";
  const recoveryStatus = (request) =>
    request.status === "approved" &&
    request.expiresAt &&
    Date.parse(request.expiresAt) <= Date.now()
      ? "expired"
      : request.status;
  function clearRecovery() {
    recoveryEpoch++;
    recoveryDetailVersion++;
    recoverySelection = null;
    recoveryCurrent = null;
    recoveryRequests = [];
    recoveryLinks.clear();
    clearInterval(recoveryTimer);
    $("recovery-list").replaceChildren();
    $("recovery-detail").replaceChildren(
      node("p", "Выберите запрос, чтобы посмотреть подробности.", "muted"),
    );
    $("recovery-admin-message").textContent = "";
    $("recovery-request-message").textContent = "";
    $("recovery-request-form").reset();
    $("recovery-auth").hidden = true;
  }
  function renderRecoveryList() {
    const list = $("recovery-list");
    list.replaceChildren();
    if (!recoveryRequests.length) {
      empty(list, "Запросов на восстановление пока нет.");
      return;
    }
    for (const request of recoveryRequests) {
      const button = node("button", undefined, "recovery-request");
      button.type = "button";
      button.setAttribute(
        "aria-pressed",
        String(request.id === recoverySelection),
      );
      button.append(
        node("strong", request.clientName || "Аккаунт не найден"),
        node("span", request.email, "recovery-email"),
        node(
          "span",
          `${recoveryStatuses[recoveryStatus(request)] || request.status} · ${recoveryDate(request.createdAt)}`,
          "recovery-meta",
        ),
      );
      button.addEventListener("click", () => loadRecoveryDetail(request.id));
      list.append(button);
    }
  }
  async function refreshRecovery() {
    if (user?.role !== "admin") return;
    const epoch = recoveryEpoch;
    $("recovery-admin-message").textContent = "Загрузка запросов…";
    try {
      const result = await api(recoveryBase);
      if (epoch !== recoveryEpoch || user?.role !== "admin") return;
      recoveryRequests = result.requests;
      renderRecoveryList();
      $("recovery-admin-message").textContent = "";
      if (recoverySelection !== null)
        await loadRecoveryDetail(recoverySelection);
    } catch (error) {
      if (epoch === recoveryEpoch && user?.role === "admin")
        $("recovery-admin-message").textContent = error.message;
    }
  }
  async function loadRecoveryDetail(id) {
    const epoch = recoveryEpoch,
      version = ++recoveryDetailVersion;
    recoverySelection = id;
    renderRecoveryList();
    $("recovery-detail").replaceChildren(
      node("p", "Загрузка запроса…", "muted"),
    );
    try {
      const result = await api(`${recoveryBase}/${encodeURIComponent(id)}`);
      if (
        epoch !== recoveryEpoch ||
        version !== recoveryDetailVersion ||
        user?.role !== "admin"
      )
        return;
      recoveryCurrent = result;
      renderRecoveryDetail();
    } catch (error) {
      if (
        epoch === recoveryEpoch &&
        version === recoveryDetailVersion &&
        user?.role === "admin"
      )
        $("recovery-detail").replaceChildren(node("p", error.message, "error"));
    }
  }
  function renderRecoveryDetail() {
    if (!recoveryCurrent || user?.role !== "admin") return;
    const { request, events } = recoveryCurrent;
    const detail = $("recovery-detail");
    detail.replaceChildren();
    const status = recoveryStatus(request),
      cached = recoveryLinks.get(request.id);
    if (
      cached &&
      (status !== "approved" || cached.expiresAt !== request.expiresAt)
    )
      recoveryLinks.delete(request.id);
    detail.append(
      node("h3", request.clientName || "Аккаунт не найден"),
      node("p", request.email, "recovery-email"),
    );
    const fields = node("dl", undefined, "recovery-fields");
    for (const [label, value] of [
      ["Статус", recoveryStatuses[status] || status],
      ["Создан", recoveryDate(request.createdAt)],
      ["Обработал", request.processedByName || "—"],
      ["Обработан", recoveryDate(request.processedAt)],
      ["Ссылка действует до", recoveryDate(request.expiresAt)],
    ])
      fields.append(node("dt", label), node("dd", value));
    detail.append(fields);
    const actions = node("div", undefined, "recovery-actions");
    if (["new", "approved"].includes(status)) {
      if (request.userId) {
        const identity = node("label", undefined, "recovery-identity"),
          check = node("input");
        check.type = "checkbox";
        identity.append(
          check,
          node(
            "span",
            "Я проверил(а) личность клиента по известному каналу связи.",
          ),
        );
        const approve = node(
          "button",
          status === "approved"
            ? "Создать новую ссылку"
            : "Одобрить и создать ссылку",
          "primary",
        );
        approve.type = "button";
        approve.disabled = true;
        check.addEventListener("change", () => {
          approve.disabled = !check.checked;
        });
        approve.addEventListener("click", () => {
          if (!check.checked) return;
          if (
            status === "approved" &&
            !window.confirm(
              "Создать новую ссылку? Предыдущая ссылка сразу перестанет работать.",
            )
          )
            return;
          recoveryAction(request, "approve");
        });
        actions.append(identity, approve);
      } else
        actions.append(
          node(
            "p",
            "Для этого email нет доступного клиентского аккаунта. Одобрение невозможно.",
            "muted",
          ),
        );
      const reject = node("button", "Отклонить запрос", "text-button");
      reject.type = "button";
      reject.addEventListener("click", () => {
        if (
          window.confirm(
            "Отклонить этот запрос? Выданная ссылка, если она есть, перестанет работать.",
          )
        )
          recoveryAction(request, "reject");
      });
      actions.append(reject);
    }
    const linkState = recoveryLinks.get(request.id);
    if (status === "approved" && linkState) {
      const linkBox = node("div", undefined, "recovery-link-box");
      linkBox.append(
        node(
          "p",
          "Передайте ссылку только проверенному клиенту. Она одноразовая и не сохраняется в этом браузере.",
          "muted",
        ),
      );
      const copy = node("button", "Скопировать ссылку", "primary");
      copy.type = "button";
      copy.addEventListener("click", () =>
        copyRecoveryLink(request, linkState, linkBox),
      );
      linkBox.append(copy);
      actions.append(linkBox);
    } else if (status === "approved")
      actions.append(
        node(
          "p",
          "Ссылка была выдана ранее и не доступна после обновления страницы. Если нужно, создайте новую — прежняя перестанет работать.",
          "muted",
        ),
      );
    detail.append(actions);
    detail.append(node("h4", "История действий"));
    const history = node("ol", undefined, "recovery-history");
    for (const event of events || [])
      history.append(
        node(
          "li",
          `${recoveryEvents[event.type] || "Действие"} · ${event.actorName || "Система"} · ${recoveryDate(event.createdAt)}`,
        ),
      );
    if (!history.childElementCount)
      history.append(node("li", "Действий пока нет."));
    detail.append(history);
  }
  async function recoveryAction(request, action) {
    const epoch = recoveryEpoch,
      version = recoveryDetailVersion;
    const controls = [...$("recovery-detail").querySelectorAll("button,input")];
    controls.forEach((el) => (el.disabled = true));
    try {
      const result = await api(
        `${recoveryBase}/${encodeURIComponent(request.id)}/${action}`,
        "POST",
        {},
      );
      if (epoch !== recoveryEpoch || user?.role !== "admin") return;
      recoveryLinks.delete(request.id);
      if (action === "approve") {
        const path = result.resetPath;
        if (
          typeof path !== "string" ||
          !/^\/reset-password\/#(?:[a-f0-9]{64})$/.test(path)
        )
          throw new Error("Не удалось получить ссылку. Обновите запрос.");
        recoveryLinks.set(request.id, {
          url: new URL(path, location.origin).href,
          expiresAt: result.request.expiresAt,
        });
      }
      if (version === recoveryDetailVersion) await refreshRecovery();
    } catch (error) {
      if (
        epoch === recoveryEpoch &&
        version === recoveryDetailVersion &&
        user?.role === "admin"
      ) {
        $("recovery-admin-message").textContent = error.message;
        renderRecoveryDetail();
      }
    }
  }
  async function copyRecoveryLink(request, state, box) {
    const epoch = recoveryEpoch,
      version = recoveryDetailVersion;
    const stillCurrent = () =>
      epoch === recoveryEpoch &&
      version === recoveryDetailVersion &&
      user?.role === "admin" &&
      recoveryLinks.get(request.id) === state &&
      Date.parse(state.expiresAt) > Date.now();
    if (!stillCurrent()) return;
    const copied = async () => {
      if (!stillCurrent()) return;
      try {
        await api(
          `${recoveryBase}/${encodeURIComponent(request.id)}/copied`,
          "POST",
          {},
        );
        if (stillCurrent())
          $("recovery-admin-message").textContent =
            "Копирование подтверждено. Передайте ссылку клиенту лично.";
      } catch (error) {
        if (stillCurrent())
          $("recovery-admin-message").textContent = error.message;
      }
    };
    try {
      if (!navigator.clipboard?.writeText)
        throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(state.url);
      await copied();
    } catch {
      if (!stillCurrent() || box.querySelector("input")) return;
      const label = node("label", "Ссылка для ручного копирования"),
        input = node("input");
      input.type = "text";
      input.readOnly = true;
      input.value = state.url;
      input.autocomplete = "off";
      input.setAttribute("aria-label", "Одноразовая ссылка для клиента");
      const confirm = node("button", "Я скопировал(а) ссылку", "text-button");
      confirm.type = "button";
      confirm.addEventListener("click", copied);
      box.append(
        label,
        input,
        node(
          "p",
          "Выделите ссылку и скопируйте её через меню браузера.",
          "muted",
        ),
        confirm,
      );
      input.focus();
      input.select();
    }
  }
  $("recovery-refresh").addEventListener("click", refreshRecovery);
  $("show-recovery").addEventListener("click", () => {
    $("login-form").hidden = true;
    $("register-form").hidden = true;
    $("recovery-auth").hidden = false;
    $("auth-heading").textContent = "Забыли пароль?";
    $("show-login").setAttribute("aria-pressed", "false");
    $("show-register").setAttribute("aria-pressed", "false");
    $("recovery-request-message").textContent = "";
    $("recovery-email").value = $("login-email").value;
    $("recovery-email").focus();
  });
  $("recovery-back").addEventListener("click", () => {
    authTab(false);
    $("login-email").focus();
  });
  bindForm("recovery-request-form", async (values, form) => {
    const epoch = recoveryEpoch;
    $("recovery-request-message").textContent = "";
    try {
      const result = await api("/api/password-recovery/requests", "POST", {
        email: values.email,
      });
      if (epoch === recoveryEpoch && !user) {
        $("recovery-request-message").textContent = result.message;
        form.reset();
      }
    } catch (error) {
      if (epoch === recoveryEpoch && !user)
        $("recovery-request-message").textContent = error.message;
    }
  });

  window.ITDUploads.init({
    api,
    getUser: () => user,
    getProject: () => projects.find((p) => p.id === selectedId),
    encodeFile: encodeUploadFile,
    message,
  });
  window.ITDUploads.register($("upload-file-form"), {
    context: () => ({
      ...window.ITDUploads.contextOf(projects.find((p) => p.id === selectedId)),
      stageId: Number($("upload-stage").value) || null,
    }),
    receiver: $("upload-recipient"),
  });
  window.ITDLibrary.init({
    getUser: () => user,
    api,
    refresh,
    selectTab,
    backToStage: showStageOverview,
    openUpload,
    deleteControl: deleteFileButton,
    message,
    openMaterial: (file, back) =>
      window.ITDReview.open(
        file.review.materialId,
        file.review.versionId,
        back,
      ),
  });
  const closeUpload = () => {
    if ($("upload-file-form").dataset.busy) {
      message("Дождитесь завершения загрузки.", true);
      return;
    }
    $("library-upload-dialog").close();
  };
  $("library-upload-close").addEventListener("click", closeUpload);
  $("library-upload-dialog").addEventListener("cancel", (event) => {
    event.preventDefault();
    closeUpload();
  });
  window.ITDAdmin?.init({
    api,
    getUser: () => user,
    selectTab,
    refresh: async () => {
      await refresh();
      await refreshClients();
    },
    openProject,
    onClientOpen: (id) => {
      returnClientId = id;
    },
  });
  window.ITDReview?.init({
    api,
    getUser: () => user,
    selectTab,
    backToStage: showStageOverview,
    encodeFile: encodeUploadFile,
    refresh,
    refreshAfterVersion: (projectId) => {
      if (selectedId === projectId) refreshOnWindowReturn = false;
      return refresh({ versionProjectId: projectId });
    },
    leaveRestrictedProject: async (projectId) => {
      if (!user || selectedId !== projectId) return;
      const currentUser = user;
      projects = projects.filter((item) => item.id !== projectId);
      projectTabs.delete(projectId);
      selectedId = routeStageId = returnClientId = null;
      activeTab = user.role === "admin" ? "projects" : "client-projects";
      render();
      const reason = "Доступ к материалам изменился. Выберите доступный проект.";
      message(reason, true);
      try {
        await refresh();
      } catch (error) {
        if (user === currentUser && selectedId === null) message(reason + " " + error.message, true);
      }
    },
    openProject: (id) => openProject(id, { tab: "overview" }),
  });
  window.ITDViewer.onDiscuss(async (file) => {
    const owner = projects.find((p) => p.files.some((f) => f.id === file.id));
    if (!owner || !file.review) return;
    if (activeTab === "files" && owner.id === selectedId) {
      if (await window.ITDLibrary.openReview(file)) window.ITDReview.openDiscussion();
      return;
    }
    if (await openProjectMaterial(owner.id, file.review.materialId, file.review.versionId))
      window.ITDReview.openDiscussion();
  });
  window.addEventListener("itd-viewer-error", (e) => message(e.detail));
  const openWorkspaceProject = (id, tab) => openProject(id, { tab });
  window.ITDClientWorkspace?.init({
    api,
    getUser: () => user,
    getProjects: () => projects,
    refresh,
    selectTab,
    openProject,
    openStage: async (pid, sid) => {
      await openProject(pid, { tab: "overview", stageId: Number(sid) });
    },
    message,
    openMaterial: openProjectMaterial,
    updateUser: (next) => {
      if (user && next.id === user.id) {
        Object.assign(user, next);
        $("user-name").textContent = user.name;
        render();
      }
    },
  });
  $("client-guide-trigger")?.addEventListener("click", () =>
    onboarding.start(true),
  );
  $("mobile-menu-button")?.addEventListener("click", () => {
    window.ITDUI.toggleMenu();
  });
  $("shell-back").addEventListener("click", () => {
    if (returnClientId && user?.role === "admin")
      window.ITDAdmin.openClient(returnClientId);
    else selectTab(user?.role === "admin" ? "projects" : "client-projects");
  });
  window.ITDWorkspace?.init({
    api,
    getUser: () => user,
    selectTab,
    getProjects: () => projects,
    openProject: (id) => openWorkspaceProject(id, "overview"),
    openMaterial: openProjectMaterial,
    openStage: async (pid, sid) => {
      await openProject(pid, { tab: "overview", stageId: Number(sid) });
      document
        .querySelector("#project-route")
        ?.scrollIntoView({ block: "start" });
    },
  });
  window.ITDInvitations?.init({ api, getUser: () => user });
  const mobileTabs = window.matchMedia("(max-width: 760px)");
  function orientTabs() {
    document
      .querySelectorAll('[role="tablist"]')
      .forEach((list) =>
        list.setAttribute(
          "aria-orientation",
          list.id === "project-navigation" ? "horizontal" : "vertical",
        ),
      );
  }
  orientTabs();
  $("library-unassigned").addEventListener("click", () => {
    window.ITDLibrary.showScope("all", 0);
    selectTab("files");
    $("tab-files").focus();
  });
  mobileTabs.addEventListener("change", orientTabs);
  document.querySelectorAll("[data-open-tab]").forEach((button) =>
    button.addEventListener("click", () => {
      selectTab(button.dataset.openTab);
      document.querySelector(`[data-tab="${button.dataset.openTab}"]`)?.focus();
    }),
  );
  document.querySelectorAll("[data-tab]").forEach((button) => {
    button.addEventListener("click", () =>
      selectTab(button.dataset.tab, {
        openFileTab: button.id === "tab-files",
      }),
    );
    button.addEventListener("keydown", (event) => {
      if (
        ![
          "ArrowLeft",
          "ArrowRight",
          "ArrowUp",
          "ArrowDown",
          "Home",
          "End",
        ].includes(event.key)
      )
        return;
      const tabs = [
        ...button.closest('[role="tablist"]').querySelectorAll("[data-tab]"),
      ].filter((tab) => !tab.hidden);
      const index = tabs.indexOf(button);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? tabs.length - 1
            : (index +
                (["ArrowRight", "ArrowDown"].includes(event.key) ? 1 : -1) +
                tabs.length) %
              tabs.length;
      event.preventDefault();
      tabs[next].focus();
      selectTab(tabs[next].dataset.tab, {
        openFileTab: tabs[next].id === "tab-files",
      });
    });
  });
  try {
    const invitedEmail = sessionStorage.getItem("itd-invitation-login-email");
    if (invitedEmail) {
      $("login-email").value = invitedEmail;
      sessionStorage.removeItem("itd-invitation-login-email");
    }
  } catch {
    // Storage can be disabled; standard login remains available.
  }
  $("show-login").addEventListener("click", () => authTab(false));
  $("show-register").addEventListener("click", () => authTab(true));
  for (const [id, endpoint] of [
    ["login-form", "/api/login"],
    ["register-form", "/api/register"],
  ])
    bindForm(id, async (values, form) => {
      const errorElement = $(
        id === "register-form" ? "register-error" : "login-error",
      );
      errorElement.textContent = "";
      try {
        const result = await api(endpoint, "POST", values);
        form.reset();
        await enter(result.user);
        message("Вы вошли в личный кабинет");
      } catch (error) {
        errorElement.textContent = error.message;
        throw error;
      }
    });
  $("refresh-button")?.addEventListener("click", () =>
    busy($("app-view"), async () => {
      await refresh();
      await refreshClients();
      if (activeTab === "recovery") await refreshRecovery();
      message("Данные обновлены");
    }),
  );
  $("logout-button").addEventListener("click", () =>
    busy($("app-view"), async () => {
      await api("/api/logout", "POST", {});
      showAuth();
      message("Вы вышли из кабинета");
    }),
  );
  bindForm("create-project-form", async (values, form) => {
    if (!(await window.ITDUploads.allowSwitch(null))) return;
    const result = await api("/api/projects", "POST", {
      title: values.title,
      clientId: values.clientId ? Number(values.clientId) : null,
      status: values.status,
      description: values.description || null,
      stageTemplates: [
        ...form.querySelectorAll('input[name="stages"]:checked'),
      ].map((input) => input.value),
    });
    selectedId = result.id;
    routeStageId = null;
    returnClientId = null;
    activeTab = "overview";
    form.reset();
    await refresh();
    message("Проект создан");
  });
  bindForm("add-stage-form", async (values, form) => {
    if (!selectedId) throw new Error("Выберите проект");
    await api(`/api/projects/${selectedId}/stages`, "POST", {
      ...values,
      startDate: values.startDate || null,
      plannedEndDate: values.plannedEndDate || null,
    });
    form.reset();
    await refresh();
    message("Этап добавлен");
  });
  async function encodeUploadFile(file) {
    if (!(file instanceof File) || !file.size)
      throw new Error("Выберите непустой файл");
    const { maxUploadBytes } = await import('/upload-limits.mjs');
    if (file.size > maxUploadBytes)
      throw new Error("Размер файла не должен превышать 10 МБ");
    const types = {
      pdf: "application/pdf",
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      webp: "image/webp",
      txt: "text/plain",
      docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      zip: "application/zip",
    };
    const contentType = types[file.name.split(".").pop().toLowerCase()];
    if (!contentType)
      throw new Error(
        "Допустимые форматы: PDF, PNG, JPG, WEBP, TXT, DOCX, XLSX, ZIP",
      );
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(",")[1]);
      reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
      reader.readAsDataURL(file);
    });
    return { name: file.name, contentType, data };
  }
  bindForm("upload-file-form", async (values, form) => {
    if (!selectedId) throw new Error("Выберите проект");
    const uploadUser = user, uploadProject = selectedId;
    const uploadStage = Number(values.stageId) || null;
    const result = await window.ITDUploads.send(form, {
      category: values.category,
      ...(values.review ? { review: true } : {}),
      stageId: uploadStage,
    });
    if (!result || user !== uploadUser || selectedId !== uploadProject) return;
    let listUpdated = true;
    try {
      await refresh();
    } catch {
      listUpdated = false;
    }
    if (user !== uploadUser || selectedId !== uploadProject) return;
    $("library-upload-dialog").close();
    if (listUpdated)
      selectTab(values.category === "document" ? "documents" : "results", { stageId: uploadStage });
    const count = result.count || 1;
    const receipt = count === 1 ? "Файл загружен" : `Загружено файлов: ${count}`;
    message(receipt + (values.review ? ". Отправлено клиенту на согласование." : ". До отправки файлы видны только студии.")
      + (listUpdated ? "" : " Чтобы обновить список, нажмите «Обновить»."));
  });
  let refreshOnWindowReturn = false;
  function refreshOpenPanel() {
    if (!refreshOnWindowReturn || document.hidden || document.querySelector("dialog[open]")) return;
    refreshOnWindowReturn = false;
    if (activeTab === "workspace" && user?.role === "admin") window.ITDWorkspace?.onTab("workspace");
    if (activeTab === "files") window.ITDLibrary?.onTab("files");
    if (activeTab === "review" && user?.role === "admin")
      window.ITDApprovalCenter?.onTab("review").catch((e) => message(e.message, true));
  }
  window.addEventListener("blur", () => { refreshOnWindowReturn = true; });
  window.addEventListener("focus", refreshOpenPanel);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) refreshOnWindowReturn = true;
    else refreshOpenPanel();
  });
  document.addEventListener("close", (event) => {
    if (event.target.matches(".ac-version-dialog") && event.target.returnValue === "version-updated")
      refreshOnWindowReturn = false;
    else refreshOpenPanel();
  }, true);
  window.addEventListener("itd-preview-session-expired", () => {
    if (user) {
      showAuth();
      message("Сессия завершилась. Войдите повторно.", true);
    }
  });
  window.addEventListener("pagehide", () => {
    onboarding.close();
    window.ITDUploads?.reset();
    $("library-upload-dialog")?.close();
    window.ITDLibrary?.reset();
    clearRecovery();
    window.ITDWorkspace?.reset();
    window.ITDInvitations?.reset();
    window.ITDAdmin?.reset();
    window.ITDReview?.reset();
    window.ITDClientWorkspace?.reset();
  });
  window.addEventListener("pageshow", (event) => {
    if (!event.persisted) return;
    showAuth();
    api("/api/me")
      .then((result) => enter(result.user))
      .catch(() => showAuth());
  });
  fetch("/api/runtime", { credentials: "same-origin", cache: "no-store" })
    .then(async (response) => {
      if (!response.ok) throw new Error("runtime unavailable");
      return response.json();
    })
    .then((runtime) => {
      registrationAllowed = runtime.registrationAllowed === true;
      $("show-register").hidden = !registrationAllowed;
      $("registration-note").hidden = registrationAllowed;
      if (!registrationAllowed) {
        $("registration-note").textContent =
          "Новые клиенты регистрируются по приглашению студии.";
        $("auth-intro").textContent =
          "Войдите с данными вашего аккаунта. Для регистрации обратитесь в студию.";
        if (!$("register-form").hidden) authTab(false);
      }
    })
    .catch(() => {
      $("show-register").hidden = true;
      $("registration-note").hidden = false;
      $("registration-note").textContent =
        "Регистрация временно недоступна. Для получения доступа обратитесь в студию.";
    });
  api("/api/me")
    .then((result) => enter(result.user))
    .catch((error) => {
      showAuth();
      if (error.message !== "Войдите в кабинет") message(error.message, true);
    });
})();
