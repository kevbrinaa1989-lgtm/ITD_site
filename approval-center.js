"use strict";
(() => {
  const el = (t, text, cls) => {
    const n = document.createElement(t);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const labels = {
    pending_approval: "Ожидает решения",
    approved: "Согласовано",
    changes_requested: "На доработку",
    open: "Открыто",
    fixed: "Исправлено дизайнером",
    confirmed: "Подтверждено клиентом",
    reopened: "Повторная доработка",
  };
  const draftLabels = {
    approved: "К отправке: согласование",
    changes_requested: "К отправке: правки",
  };
  const revisionSaved = "Правки сохранены в черновик. Дизайнер увидит их после отправки пакета";
  const maxMarkers = 100;
  const compactLayout = matchMedia("(max-width: 767px), (max-width: 950px) and (max-height: 500px) and (orientation: landscape)");
  compactLayout.addEventListener("change", () => {
    if (active && comparison && version()) {
      const settings = viewHost.querySelector(".ac-compare-settings");
      if (settings) settings.open = !compactLayout.matches;
      const slider = viewHost.querySelector(".ac-comparison-slider");
      if (slider) {
        slider.hidden = compactLayout.matches;
        resetOverlay(viewHost.querySelector(".ac-compare"));
      }
      updateCorrectionChecks(version());
      updateFooter();
    }
  });
  const date = (n) => new Date(n).toLocaleString("ru-RU");
  const decisionForms = { one: "решение", few: "решения", many: "решений" };
  const plurals = new Intl.PluralRules("ru");
  let hooks,
    project,
    scope = 0,
    data,
    root,
    listHost,
    viewHost,
    rail,
    notice,
    saveStatus,
    footer,
    stagePicker,
    stageApproval,
    summaryHost,
    packageButton,
    bulk,
    bulkToggle,
    selectAll, selectionCount, clearSelection, approveSelected, selectionNotice,
    incompleteVersion = null,
    confirmationError = null,
    lastViewContext = null,
    queueProgress,
    queueCount,
    selectionMode = false,
    busy = false,
    advanceAfterSave = null,
    pinRequest = null,
    filter = "all",
    query = "",
    selected = new Set(),
    mid,
    vid,
    viewer,
    comparison,
    epoch = 0,
    scopeRequest = null,
    openSeq = 0,
    saveTimer,
    dirty = 0,
    saved = 0,
    saveChain = Promise.resolve(),
    saveError = null,
    operation = null,
    submittingDraft = null,
    active = false,
    pendingOpen = null,
    waitingVersionChoice = null,
    localKey = null,
    returnToLibrary = null;
  const historyByMaterial = new Map();
  const pendingVersionReads = new Map();
  const discussionDrafts = new Map();
  const admin = () => hooks?.getUser()?.role === "admin";
  function newOperationId() {
    if (crypto.randomUUID) return crypto.randomUUID();
    // Local Wi-Fi previews have getRandomValues even on an HTTP origin.
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
  }
  const route = (stage = scope) =>
    `/api/approval-center/projects/${project.id}/stages/${stage}`;
  const displayTitle = (m) =>
    window.ITDUI.materialLabel({
      title: m.title,
      file: m.currentVersion.file,
      originalName: m.versions[0]?.file.name,
    });
  function versionLabel(m, v) {
    const kind = v.id === m.currentVersion.id ? "Актуальная" : "Архивная";
    return m.versions.length > 1 ? `${kind} · v${v.versionNumber}` : `v${v.versionNumber}`;
  }
  function historyVersion(m, event) {
    const v = m.versions.find(x => x.versionNumber === event.versionNumber);
    return v && m.versions.length > 1 ? `${versionLabel(m, v)} · ${v.file.name}` : `v${event.versionNumber}`;
  }
  const current = () => data?.materials.find((m) => m.id === mid);
  const version = () =>
    current()?.versions.find((v) => v.id === vid) || current()?.currentVersion;
  const correctionStatus = () => admin() ? "Ожидает проверки клиента" : "Проверить исправления";
  const materialStatus = (m) => {
    if (m.currentVersion.file.review.reopenedNoteId) return labels.reopened;
    if (m.canApproveAfterCorrection || m.currentVersion.file.review.correctionsConfirmed)
      return admin() ? "Ожидает согласования клиента" : "Можно согласовать";
    const v = m.currentVersion;
    return v.status === "pending_approval" && v.versionNumber > 1 ? correctionStatus() : labels[v.status];
  };
  const fileFormat = (file) => {
    const type = file.contentType || file.type || "";
    return type === "application/pdf" ? "PDF" : type === "image/jpeg" ? "JPG"
      : file.name.match(/\.([^.]+)$/)?.[1].toUpperCase() || type.split("/")[1]?.toUpperCase() || "Файл";
  };
  const say = (s) => {
    if (notice) notice.textContent = s;
  };
  function button(label, action, cls = "") {
    const b = el("button", label, cls);
    b.type = "button";
    b.addEventListener("click", async () => {
      try {
        await action();
      } catch (e) {
        say(e.message);
        const dialog = b.closest("dialog");
        if (dialog) {
          let msg = dialog.querySelector(".ac-dialog-error");
          if (!msg) {
            msg = el("p", undefined, "ac-dialog-error");
            msg.setAttribute("role", "alert");
            dialog.append(msg);
          }
          msg.textContent = e.message;
        }
      }
    });
    return b;
  }
  function input(label, type = "text", value = "") {
    const wrap = el("label", label),
      field = el(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") field.type = type;
    field.value = value;
    field.setAttribute("aria-label", label);
    wrap.append(field);
    return { wrap, field };
  }
  function select(label, items, value, onChange) {
    const l = el("label", label),
      s = el("select");
    s.setAttribute("aria-label", label);
    for (const [v, t] of items) {
      const o = el("option", t);
      o.value = v;
      s.append(o);
    }
    s.value = value;
    s.addEventListener("change", () => onChange(s.value));
    l.append(s);
    return l;
  }
  function modal(title, build) {
    const opener = document.activeElement;
    const sourceFooter = opener?.closest(".ac-footer");
    const sourceMaterial = mid;
    const sourceVersion = vid;
    const d = el("dialog", undefined, "ac-dialog"),
      top = el("div", undefined, "ac-dialog-top");
    d.setAttribute("aria-label", title);
    top.append(
      el("h2", title),
      button("Закрыть", () => d.close()),
    );
    d.append(top);
    build(d);
    document.body.append(d);
    d.addEventListener("close", () => {
      d.remove();
      if (document.querySelector("dialog[open]")) return;
      if (opener?.isConnected) opener.focus();
      else if (sourceFooter?.isConnected && mid === sourceMaterial && vid === sourceVersion) {
        // Autosave rebuilds the footer. Its primary action can also change after a remark.
        const actions = [...sourceFooter.querySelectorAll("button:not(:disabled)")];
        const target = actions.find(b => b.textContent === opener.textContent)
          || sourceFooter.querySelector(".ac-approve:not(:disabled)");
        target?.focus({preventScroll:true});
      }
    });
    d.showModal();
    return d;
  }
  function entry(create = false) {
    let e = data?.draft.entries.find((e) => e.materialId === mid);
    const v = version();
    if (!e && create && v) {
      e = {
        materialId: mid,
        versionId: v.id,
        expectedRevision: v.revision,
        decision: null,
        comment: "",
        markers: [],
      };
      data.draft.entries.push(e);
    }
    return e;
  }
  function change() {
    dirty++;
    try {
      localStorage.setItem(
        localKey,
        JSON.stringify({
          revision: data.draft.revision,
          entries: data.draft.entries,
          position: data.draft.position,
        }),
      );
    } catch {}
    saveStatus.textContent = "Сохраняем";
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => flush().catch((e) => say(e.message)), 500);
    updateFooter();
  }
  function flush() {
    clearTimeout(saveTimer);
    if (admin() || !data || dirty === saved) return saveChain;
    const generation = epoch;
    saveChain = saveChain
      .catch(() => {})
      .then(async () => {
        if (generation !== epoch || dirty === saved) return;
        const seq = dirty,
          payload = {
            expectedRevision: data.draft.revision,
            entries: structuredClone(data.draft.entries),
            position: structuredClone(data.draft.position),
          };
        for (const e of payload.entries)
          for (const remark of [e, ...e.markers])
            if (remark.attachments) remark.attachments = attachmentRefs(remark.attachments);
        try {
          const result = await hooks.api(route() + "/draft", "PUT", payload);
          if (generation !== epoch) return;
          data.draft.revision = result.revision;
          saved = seq;
          saveError = null;
          if (dirty === seq) {
            try {
              localStorage.removeItem(localKey);
            } catch {}
          }
          saveStatus.textContent = dirty === saved ? "Сохранено" : "Сохраняем";
          updateFooter();
        } catch (e) {
          if (generation !== epoch) return;
          saveError = e;
          saveStatus.textContent = "Не удалось сохранить";
          updateFooter();
          throw e;
        }
      });
    return saveChain;
  }
  function recoverDraft() {
    modal("Восстановление черновика", (d) => {
      let backup;
      try {
        backup = localStorage.getItem(localKey + ":recovery");
      } catch {}
      const text = backup || JSON.stringify(data.draft, null, 2);
      const box = el("textarea");
      box.value = text;
      box.readOnly = true;
      box.setAttribute("aria-label", "Сохранённый черновик для копирования");
      d.append(
        el(
          "p",
          "Скопируйте локальные изменения перед загрузкой серверного черновика. При конфликте версия сервера не перезаписывается автоматически.",
        ),
        box,
        button("Загрузить серверный черновик", async () => {
          if (
            !window.confirm(
              "Локальные несохранённые изменения заменятся серверным черновиком. Вы сохранили нужный текст?",
            )
          )
            return;
          try {
            localStorage.removeItem(localKey);
            localStorage.removeItem(localKey + ":recovery");
          } catch {}
          dirty = saved;
          saveError = null;
          d.close();
          await loadScope(scope);
        }),
      );
      for (const e of data.draft.entries.filter(
        (e) => !data.materials.some((m) => m.id === e.materialId),
      ))
        d.append(
          button(
            `Убрать черновик перемещённого материала №${e.materialId}`,
            () => {
              data.draft.entries = data.draft.entries.filter((x) => x !== e);
              change();
              d.close();
            },
          ),
        );
    });
  }
  function stopPreview() {
    viewer?.dispose();
    comparison?.dispose();
    viewer = comparison = null;
  }
  function reset() {
    discussionDrafts.clear();
    historyByMaterial.clear();
    pendingVersionReads.clear();
    waitingVersionChoice = null;
    for (const dialog of document.querySelectorAll("dialog.ac-dialog[open]")) dialog.close();
    lastViewContext = incompleteVersion = confirmationError = null;
    window.ITDApprovalThumbnails?.clear(root || document.createElement("div"));
    window.ITDApprovalViewer.clearPrefetch();
    epoch++;
    openSeq++;
    clearTimeout(saveTimer);
    stopPreview();
    window.ITDViewer.releaseWithin(root || document.createElement("div"));
    document.getElementById("app-view").inert = false;
    root?.remove();
    root = null;
    project = null;
    busy = selectionMode = false;
    advanceAfterSave = pinRequest = null;
    filter = "all";
    query = "";
    data = null;
    active = false;
    scopeRequest = null;
    pendingOpen = null;
    returnToLibrary = null;
    dirty = saved = 0;
    selected.clear();
    saveChain = Promise.resolve();
    saveError = null;
    operation = null;
    submittingDraft = null;
  }
  function setProject(p) {
    if (project?.id !== p?.id) {
      reset();
      project = p;
    } else project = p;
  }
  function iconButton(label, glyph, action) {
    const b = button(glyph, action, "ac-icon");
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  }
  function panel(name) {
    root.dataset.mobile = name;
    root.querySelector(".ac-menu")?.removeAttribute("open");
    root.querySelectorAll("[data-open-notes]").forEach(syncNotesButton);
    if (name === "notes")
      rail.querySelector("button")?.focus({ preventScroll: true });
    if (name === "list")
      listHost
        .querySelector(".is-selected button")
        ?.focus({ preventScroll: true });
  }
  function syncNotesButton(b) {
    const open = root.dataset.mobile === "notes";
    b.textContent = open ? "Закрыть замечания" : b.dataset.openNotes;
    b.setAttribute("aria-expanded", String(open));
  }
  function notesButton(label, cls) {
    const b = button(label, () => panel(root.dataset.mobile === "notes" ? "viewer" : "notes"), cls);
    b.dataset.openNotes = label;
    b.setAttribute("aria-controls", rail.id);
    syncNotesButton(b);
    return b;
  }
  async function leave() {
    await flush();
    if (returnToLibrary) {
      const back = returnToLibrary;
      returnToLibrary = null;
      back();
    } else hooks.backToStage(scope);
  }
  function build() {
    if (root) return;
    root = el("section", undefined, "approval-center");
    root.id = "approval-center";
    root.setAttribute("aria-label", "Центр согласования");
    const parent = document.getElementById("panel-review");
    parent.classList.add("ac-enabled");
    document.body.append(root);
    document.getElementById("app-view").inert = true;
    const head = el("header", undefined, "ac-head"),
      brand = button("", leave, "ac-brand"),
      logo = el("img"),
      intro = el("div", undefined, "ac-intro"),
      context = el("div", undefined, "ac-head-tools");
    logo.src = "/assets/brand/itd-logo.svg";
    logo.alt = "ITD Studio";
    brand.setAttribute("aria-label", "Личный кабинет");
    brand.append(logo, el("span", "Личный кабинет"));
    stagePicker = select(
      "Этап",
      [[0, "Без этапа"], ...project.stages.map((s) => [s.id, s.title])],
      scope,
      (s) => changeScope(+s),
    );
    stagePicker.className = "ac-stage";
    stagePicker.append(el("span", "", "ac-stage-name"));
    stageApproval = el("span", "", "ac-stage-approved");
    stageApproval.hidden = true;
    stageApproval.setAttribute("role", "status");
    context.append(el("span", project.title), el("span", "·"), stagePicker, stageApproval);
    intro.append(el("h2", "Центр согласования"), context);
    packageButton = button(
      admin() ? "Ведомости" : "К отправке",
      admin() ? showPackages : submit,
      "ac-package",
    );
    packageButton.disabled = true;
    head.append(brand, intro, packageButton);
    notice = el("p", "", "ac-notice");
    notice.setAttribute("role", "status");
    saveStatus = el("strong", admin() ? "Режим студии" : "Сохранено");
    saveStatus.setAttribute("role", "status");
    const work = el("div", undefined, "ac-work"),
      left = el("aside", undefined, "ac-list-pane"),
      top = el("div", undefined, "ac-list-top"),
      title = el("h3", "Материалы");
    queueCount = el("span");
    title.append(queueCount);
    top.append(
      title,
      iconButton("Закрыть очередь", "×", () => panel("viewer")),
    );
    summaryHost = el("span");
    queueProgress = el("progress");
    const search = input("Найти материал", "search");
    search.field.placeholder = "Найти материал";
    search.wrap.className = "ac-search";
    search.field.oninput = () => {
      const value = search.field.value.trim().toLocaleLowerCase("ru-RU");
      if (query !== value) {
        query = value;
        resetFilteredSelection();
      }
    };
    const filters = el("div", undefined, "ac-filters");
    filters.append(
      select(
        "Показывать",
        [
          ["all", "Все материалы"],
          ["pending_approval", "Ожидают решения"],
          ["draft", "К отправке"],
          ["approved", "Согласованы"],
          ["changes_requested", "На доработке"],
          ["new", correctionStatus()],
          ["notes", "С замечаниями"],
          ["fixed", "Исправлено дизайнером"],
          ["open", "Открытые замечания"],
        ],
        filter,
        (value) => {
          filter = value;
          resetFilteredSelection();
        },
      ),
    );
    bulk = el("div", undefined, "ac-bulk");
    bulkToggle = button("Выбрать", () => {
      selectionMode = !selectionMode;
      selectionNotice.textContent = "";
      selected.clear();
      renderList();
    });
    selectionNotice = el("small", "", "ac-selection-notice");
    selectionNotice.setAttribute("role", "status");
    if (!admin()) {
      filters.append(bulkToggle);
      selectAll = button("", () => {
        selected = new Set(visible().map((m) => m.id));
        selectionNotice.textContent = "";
        renderList();
      });
      clearSelection = button("Снять выбор", () => {
        selected.clear();
        renderList();
      });
      selectionCount = el("strong");
      selectionCount.setAttribute("role", "status");
      approveSelected = button("", bulkApprove, "ac-group-approve");
      bulk.append(selectAll, selectionCount, clearSelection, approveSelected,
        el("small", "Выбор охватывает все материалы текущего фильтра."), selectionNotice);
    }
    listHost = el("div", undefined, "ac-list");
    left.append(
      top,
      summaryHost,
      queueProgress,
      search.wrap,
      filters,
      bulk,
      listHost,
    );
    viewHost = el("section", undefined, "ac-view-pane");
    let touch;
    viewHost.addEventListener(
      "touchstart",
      (event) => {
        touch =
          event.touches.length === 1 &&
          !pinRequest &&
          event.target.closest(".ac-viewport")
            ? { x: event.touches[0].clientX, y: event.touches[0].clientY }
            : null;
      },
      { passive: true },
    );
    viewHost.addEventListener(
      "touchend",
      (event) => {
        if (
          touch &&
          !event.touches.length &&
          viewer?.zoom === 1 &&
          !comparison &&
          !pinRequest
        ) {
          const dx = event.changedTouches[0].clientX - touch.x,
            dy = event.changedTouches[0].clientY - touch.y;
          if (Math.abs(dx) > 80 && Math.abs(dx) > 2 * Math.abs(dy))
            navigate(dx < 0 ? 1 : -1);
        }
        touch = null;
      },
      { passive: true },
    );
    viewHost.addEventListener(
      "touchcancel",
      () => {
        touch = null;
      },
      { passive: true },
    );
    rail = el("aside", undefined, "ac-rail");
    rail.id = "ac-material-notes";
    rail.setAttribute("aria-label", "Замечания и история");
    footer = el("footer", undefined, "ac-footer");
    work.append(left, viewHost, rail, footer);
    root.append(head, notice, work);
    root.dataset.mobile = "viewer";
    root.addEventListener("click", (event) => {
      if (
        !event.target.closest(".ac-menu") ||
        event.target.closest(".ac-menu button,.ac-menu a")
      )
        root.querySelector(".ac-menu")?.removeAttribute("open");
    });
    root.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (root.querySelector(".ac-menu[open]"))
          root.querySelector(".ac-menu").open = false;
        else if (pinRequest) cancelPin();
        else panel("viewer");
        return;
      }
      if (
        e.target.closest("input,textarea,select,dialog,button,summary") ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey
      )
        return;
      if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
        e.preventDefault();
        navigate(e.key === "ArrowRight" ? 1 : -1);
      }
    });
  }
  function showStageName(id) {
    const picker = stagePicker.querySelector("select");
    picker.value = String(id);
    stagePicker.querySelector(".ac-stage-name").textContent = picker.selectedOptions[0]?.textContent || "";
  }
  function beginScope(s) {
    if ((data && s === scope) || root.dataset.openingStage === String(s)) return;
    root.dataset.openingStage = String(s);
    showStageName(s);
    say("Открываем материалы выбранного раздела…");
  }
  function finishScope(s, displayed) {
    if (root?.dataset.openingStage !== String(s)) return;
    delete root.dataset.openingStage;
    showStageName(displayed);
    say("");
  }
  async function changeScope(s) {
    build();
    const center = root;
    const opening = center.dataset.openingStage;
    if (opening === String(s) || (data && s === scope && opening == null && !pendingOpen)) return;
    // A stage selected by the user supersedes an unfinished link from the library.
    pendingOpen = null;
    scopeRequest = null;
    center.querySelector(".ac-work").inert = false;
    packageButton.disabled = !data;
    if (data && s === scope) {
      if (opening != null) finishScope(opening, scope);
      return;
    }
    beginScope(s);
    try {
      await flush();
      if (active && !pendingOpen && root === center && center.dataset.openingStage === String(s))
        await loadScope(s);
    } catch (error) {
      if (root !== center || !active) return;
      if (center.dataset.openingStage === String(s)) finishScope(s, data ? scope : s);
      else if (scope !== s || center.hasAttribute("data-opening-stage")) return;
      say(error.message);
    }
  }
  async function loadScope(s, target) {
    const pid = project.id,
      generation = ++epoch;
    scopeRequest = generation;
    const context = target?.context;
    const changing = !data || s !== scope;
    build();
    beginScope(s);
    const work = root.querySelector(".ac-work");
    work.hidden = false;
    work.inert = true;
    packageButton.disabled = true;
    if (changing && !admin()) packageButton.textContent = "К отправке";
    let result;
    try {
      result = await hooks.api(route(s));
      if (target?.requireMaterial && !result.materials.some((m) => m.id === target.mid))
        throw Error("Материал перемещён или больше недоступен в этом этапе.");
    } catch (error) {
      if (active && project?.id === pid && scopeRequest === generation && (!changing || root?.dataset.openingStage === String(s))) {
        if (error.status === 403) {
          await hooks.leaveRestrictedProject(pid);
          return;
        }
        finishScope(s, data ? scope : s);
        if (data) await showMaterial(mid, vid);
        else
          viewHost.replaceChildren(
            button("Повторить загрузку", () => loadScope(s, target)),
          );
        say(context ? `Не удалось обновить данные. Показано предыдущее состояние. ${error.message}` : error.message);
      }
      return;
    } finally {
      if (scopeRequest === generation) {
        work.inert = false;
        packageButton.disabled = !data;
      }
    }
    if (scopeRequest !== generation || project?.id !== pid || !active ||
        (changing && root.dataset.openingStage !== String(s))) return;
    scope = s;
    window.dispatchEvent(new CustomEvent("itd-stage-opened", { detail: {projectId: pid, stageId: s} }));
    dirty = saved = 0;
    saveError = null;
    saveChain = Promise.resolve();
    operation = null;
    if (!context) {
      selected.clear();
      selectionMode = false;
      selectionNotice.textContent = "";
    }
    busy = false;
    advanceAfterSave = pinRequest = null;
    stopPreview();
    finishScope(s, scope);
    saveStatus.textContent = admin() ? "Режим студии" : "Загрузка черновика…";
    data = result;
    packageButton.disabled = false;
    localKey = `itd.approval.draft:${hooks.getUser().id}:${pid}:${scope}`;
    try {
      const local = JSON.parse(localStorage.getItem(localKey) || "null");
      if (local && !admin()) {
        if (local.revision === data.draft.revision) {
          data.draft.entries = local.entries;
          data.draft.position = local.position;
          change();
        } else if (
          JSON.stringify(local.entries) !== JSON.stringify(data.draft.entries)
        ) {
          localStorage.setItem(localKey + ":recovery", JSON.stringify(local));
        }
      }
    } catch {}
    data.materials.forEach((m) => {
      m.currentVersion = m.versions.find((v) => v.id === m.currentVersion.id);
      const pending = pendingVersionReads.get(m.id);
      if (pending && m.versions.some((v) => v.id === pending.versionId)) pendingVersionReads.delete(m.id);
    });
    mid =
      target?.mid || data.draft.position.materialId || data.materials[0]?.id;
    vid = target?.mid ? target.vid : undefined;
    if (!target?.mid && !admin() && current() && data.draft.position.versionId) {
      // An older saved page may have been current before the studio uploaded a replacement.
      const positionVersion = data.draft.position.versionId;
      try {
        if (sessionStorage.getItem(localKey + ":archive") === `${mid}/${positionVersion}/${current().currentVersion.id}`)
          vid = positionVersion;
      } catch {}
    }
    if (!data.materials.some((m) => m.id === mid)) {
      mid = data.materials[0]?.id;
      vid = null;
    }
    saveStatus.textContent = admin()
      ? "Режим студии"
      : dirty === saved
        ? "Сохранено"
        : "Сохраняем";
    renderList();
    const viewContext = target?.panel === "notes" && target.mid === mid
      ? { ...context, panel: "notes" }
      : context;
    const shown = await showMaterial(mid, vid, viewContext);
    if (generation !== epoch) return;
    if (context && active) {
      if (context.versionId === vid) {
        const filter = rail.querySelector(".ac-notes select");
        if (filter && context.noteFilter) {
          filter.closest("details").open = true;
          filter.value = context.noteFilter;
          filter.dispatchEvent(new Event("change"));
        }
        const discussion = rail.querySelector(".ac-discussion");
        if (discussion) discussion.open = context.discussionOpen;
        for (const cls of context.openSections || []) {
          const section = rail.querySelector("." + cls);
          if (section) section.open = true;
        }
        const history = rail.querySelector(".ac-history");
        if (history) history.open = context.historyOpen;
      }
      if (context.properties && target.mid === mid) {
        const room = rail.querySelector('input[aria-label="Помещение"]');
        const required = rail.querySelector('input[type="checkbox"]');
        if (room && required) {
          room.value = context.properties.room;
          required.checked = context.properties.required;
          room.dataset.revision = context.properties.revision;
        }
      }
      listHost.scrollTop = context.scroll;
      const body = rail.querySelector(".ac-rail-body");
      if (body) body.scrollTop = context.railScroll;
    }
    if (result.conflicts.length)
      say(
        "Есть изменения после подготовки решения. Проверьте замечания и актуальную версию перед отправкой.",
      );
    updateFooter();
    return shown;
  }
  const visible = () =>
    !data
      ? []
      : data.materials.filter((m) => {
          const d = data.draft.entries.find((e) => e.materialId === m.id),
            v = m.currentVersion;
          return (
            (!query ||
              [m.title, m.room, ...m.versions.map((v) => v.file.name)]
                .join(" ")
                .toLocaleLowerCase("ru-RU")
                .includes(query)) &&
            (filter === "all" ||
              (filter === (v.file.review.reopenedNoteId ? "changes_requested" : m.canApproveAfterCorrection ? "pending_approval" : v.status) &&
                (filter !== "pending_approval" ||
                  !d?.decision ||
                  data.conflicts.includes(m.id))) ||
              (filter === "draft" && !!d?.decision) ||
              (filter === "new" &&
                v.versionNumber > 1 &&
                v.status === "pending_approval" && !v.file.review.reopenedNoteId && !v.file.review.correctionsConfirmed) ||
              (filter === "notes" && feedbackFor(m, v).count > 0) ||
              (filter === "fixed" &&
                m.notes.some((n) => n.status === "fixed")) ||
              (filter === "open" &&
                m.notes.some((n) => ["open", "reopened"].includes(n.status))))
          );
        });
  function renderSummary() {
    if (!data || !summaryHost) return;
    const count = data.draft.entries.filter((e) => e.decision).length,
      total = data.materials.length;
    const stageStatus = data.stage.acceptedSeparately ? "Этап согласован отдельным действием" :
      data.stage.approved ? (data.stage.status === "completed" ? "Этап завершён" : "Этап согласован") : "";
    if (stageApproval.textContent !== stageStatus) stageApproval.textContent = stageStatus;
    stageApproval.hidden = !stageStatus;
    queueCount.textContent = total;
    if (!admin()) packageButton.textContent = `К отправке · ${count}`;
    const progress = admin()
      ? data.materials.filter(
          (m) => m.currentVersion.status !== "pending_approval" && !m.canApproveAfterCorrection,
        ).length
      : count;
    summaryHost.textContent = `${admin() ? "Решений получено" : "Подготовлено"} ${progress} из ${total}`;
    queueProgress.max = total || 1;
    queueProgress.value = progress;
    queueProgress.setAttribute("aria-label", summaryHost.textContent);
  }
  function resetFilteredSelection() {
    if (selected.size) {
      selected.clear();
      selectionNotice.textContent = "Выбор снят после изменения поиска или фильтра.";
    }
    renderList();
  }
  function updateSelection(total) {
    if (admin() || !selectionMode) return;
    selectAll.textContent = `Выбрать все · ${total}`;
    selectAll.disabled = !total;
    selectionCount.textContent = `Выбрано: ${selected.size}`;
    clearSelection.disabled = approveSelected.disabled = !selected.size;
    approveSelected.textContent = `Согласовать выбранные · ${selected.size}`;
  }
  function renderList() {
    if (!data || !listHost) return;
    renderSummary();
    bulk.hidden = !selectionMode;
    bulkToggle.textContent = selectionMode ? "Отмена" : "Выбрать";
    const materials = visible(),
      ids = new Set(materials.map((m) => m.id));
    // A draft or status filter can change membership as decisions are edited.
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    updateSelection(materials.length);
    const rows = new Map();
    for (const row of Array.from(listHost.children)) {
      const id = Number(row.dataset.materialId);
      if (!ids.has(id)) {
        window.ITDApprovalThumbnails.clear(row);
        row.remove();
      } else rows.set(id, row);
    }
    for (const [i, m] of materials.entries()) {
      const v = m.currentVersion,
        draft = data.draft.entries.find((e) => e.materialId === m.id);
      let row = rows.get(m.id);
      if (!row || row.dataset.version !== String(v.id)) {
        if (row) {
          window.ITDApprovalThumbnails.clear(row);
          row.remove();
        }
        row = el("article", undefined, "ac-material");
        row.dataset.materialId = m.id;
        row.dataset.version = v.id;
        const check = el("input");
        check.type = "checkbox";
        check.setAttribute("aria-label", `Выбрать ${displayTitle(m)}`);
        check.onchange = () => {
          if (check.checked) selected.add(m.id);
          else selected.delete(m.id);
          selectionNotice.textContent = "";
          updateSelection(visible().length);
        };
        const open = button("", () => showMaterial(m.id), "ac-material-open"),
          copy = el("span", undefined, "ac-row-copy");
        const heading = el("span");
        heading.append(el("strong"), el("span", "", "ac-row-version"));
        copy.append(heading, el("span", "", "ac-row-status"));
        open.append(window.ITDApprovalThumbnails.mount(v.file), copy);
        row.append(check, open);
      }
      row.querySelector("input").hidden = !selectionMode;
      row.querySelector("input").checked = selected.has(m.id);
      row.classList.toggle("is-selected", m.id === mid);
      row
        .querySelector("button")
        .setAttribute("aria-current", m.id === mid ? "true" : "false");
      row.querySelector("strong").textContent =
        `${data.materials.indexOf(m) + 1}. ${displayTitle(m)}`;
      row.querySelector(".ac-row-version").textContent = m.versions.length > 1 ? " · v" + v.versionNumber : "";
      row.querySelector("button").title = `${versionLabel(m, v)} · ${v.file.name}`;
      const status = row.querySelector(".ac-row-status");
      status.dataset.decision = draft?.decision || (v.file.review.reopenedNoteId ? "changes_requested" : v.status);
      status.classList.toggle(
        "is-ready",
        !!draft?.decision && !data.conflicts.includes(m.id),
      );
      status.textContent = data.conflicts.includes(m.id)
        ? (draft?.versionId === v.id ? "Проверьте замечания" : "Проверьте новую версию")
        : draft?.decision
          ? draftLabels[draft.decision]
          : materialStatus(m);
      if (listHost.children[i] !== row)
        listHost.insertBefore(row, listHost.children[i] || null);
    }
    if (!materials.length)
      listHost.append(el("p", "Материалов в этой выборке нет."));
    updateNavigation(viewHost, materials);
  }
  async function showMaterial(id, requested, context) {
    if (busy) return false;
    root.querySelector(".ac-intro h2").textContent = "Центр согласования";
    waitingVersionChoice = null;
    if (!id) {
      panel("viewer");
      viewHost.replaceChildren(
        el("p", "В этом разделе ещё нет материалов для согласования."),
      );
      rail.replaceChildren();
      viewHost.append(
        button("История и ведомости", showPackages),
        button("Готовность этапа", showStage),
      );
      if (admin())
        viewHost.append(
          button("Направить материалы на согласование", publishFiles),
        );
      return;
    }
    const m = data?.materials.find(item => item.id === id);
    if (!m) return false;
    const unread = pendingVersionReads.get(id);
    if (unread && !m.versions.some((v) => v.id === unread.versionId)) {
      const choice = waitingVersionChoice = { id }, generation = epoch;
      try {
        if (!await retryVersionRead(unread) || waitingVersionChoice !== choice || epoch !== generation || !active)
          return false;
      } finally {
        if (waitingVersionChoice === choice) waitingVersionChoice = null;
      }
      return showMaterial(id, requested, context);
    }
    pinRequest = advanceAfterSave = null;
    incompleteVersion = confirmationError = null;
    say(context?.notice || "");
    mid = id;
    vid = m.versions.find((v) => v.id === requested)?.id || m.currentVersion.id;
    if (!admin()) {
      try {
        if (vid === m.currentVersion.id) sessionStorage.removeItem(localKey + ":archive");
        else sessionStorage.setItem(localKey + ":archive", `${mid}/${vid}/${m.currentVersion.id}`);
      } catch {}
    }
    const seq = ++openSeq;
    const work = root.querySelector(".ac-work");
    const displayed = () => seq === openSeq && current() === m && active &&
      !work.inert && !root.hasAttribute("data-opening-stage");
    stopPreview();
    viewHost.replaceChildren();
    rail.replaceChildren();
    renderList();
    root.dataset.mobile = "viewer";
    const v = version(),
      heading = el("div", undefined, "ac-view-heading"),
      title = el("div", undefined, "ac-title"),
      nav = el("div", undefined, "ac-material-nav");
    const meta = el(
      "p",
      `Материал ${data.materials.indexOf(m) + 1} из ${data.materials.length} · ${fileFormat(v.file)} · ${versionLabel(m, v)}`,
    );
    meta.title = v.file.name;
    const download = el("a", "Скачать оригинал");
    download.href = `/api/files/${v.file.id}/download`;
    download.download = v.file.name;
    if (m.versions.length > 1) {
      const fileLink = download.cloneNode(true);
      fileLink.textContent = "Скачать файл этой версии";
      fileLink.id = "ac-version-download";
      fileLink.hidden = true;
      const filename = button(v.file.name, () => {
        fileLink.hidden = !fileLink.hidden;
        filename.setAttribute("aria-expanded", String(!fileLink.hidden));
      }, "ac-version-filename");
      filename.setAttribute("aria-expanded", "false");
      filename.setAttribute("aria-controls", fileLink.id);
      filename.setAttribute("aria-label", `Полное имя файла: ${v.file.name}`);
      filename.title = v.file.name;
      meta.append(filename, fileLink);
    }
    title.append(el("h3", displayTitle(m)), meta);
    const mobile = button("Материалы", () => panel("list"), "ac-mobile-queue");
    mobile.setAttribute("aria-label", "Материалы");
    title.prepend(mobile);
    const prev = iconButton("Предыдущий материал", "‹", () => navigate(-1)),
      next = iconButton("Следующий материал", "›", () => navigate(1));
    prev.dataset.materialStep = "-1";
    next.dataset.materialStep = "1";
    const menu = el("details", undefined, "ac-menu"),
      trigger = el("summary", "•••"),
      tools = el("div", undefined, "ac-menu-items");
    trigger.setAttribute("aria-label", "Действия с материалом");
    trigger.title = "Действия с материалом";
    if (returnToLibrary) {
      const back = button(window.ITDLibrary?.stageId() ? "← Файлы этапа" : "← Файлы проекта", leave, "review-library-back");
      back.dataset.libraryReturn = "true";
      title.prepend(back);
    }
    tools.append(
      button("Замечания и история", () => panel("notes")),
      download,
      select(
        "Версия",
        m.versions.map((x) => [
          x.id,
          `${versionLabel(m, x)} · ${date(x.createdAt)} · ${x.file.name}`,
        ]),
        vid,
        (value) => showMaterial(mid, +value),
      ),
    );
    if (v.versionNumber > 1) tools.append(button("Было / Стало", compare));
    tools.append(
      button("Сетка / список очереди", () => {
        listHost.classList.toggle("ac-grid");
        if (compactLayout.matches) panel("list");
      }),
      button("История и ведомости", showPackages),
      button("Готовность этапа", showStage),
      button("Обновить данные", async () => {
        if (saveError?.status === 409) return recoverDraft();
        await flush();
        await refreshView();
      }),
    );
    if (admin()) {
      tools.append(button("Очередь замечаний", showNoteQueue));
      if (vid === m.currentVersion.id) tools.append(button("Направить материалы на согласование", publishFiles));
    }
    else tools.append(button("Восстановление черновиков", recoverDraft));
    menu.append(trigger, tools);
    if (!admin()) nav.append(notesButton(`Замечания · ${feedbackFor(m, v).count}`, "ac-remarks-link"));
    nav.append(prev, next, menu);
    updateNavigation(nav, visible());
    heading.append(title, nav);
    viewHost.append(heading);
    const selectedRow = listHost.querySelector(".is-selected");
    if (selectedRow) selectedRow.scrollIntoView({ block: "nearest" });
    const host = el("div", undefined, "ac-media-host");
    viewHost.append(host);
    lastViewContext = null;
    const markers = markersForViewer(m, vid, entry());
    const position = context?.versionId === vid ? context.position :
      data.draft.position.materialId === mid &&
      data.draft.position.versionId === vid
        ? data.draft.position
        : {};
    viewer = window.ITDApprovalViewer.mount(host, v, {
      markers,
      position,
      onRetry: () => { if (displayed()) return showMaterial(m.id, v.id, captureView()); },
      showProgress: !admin(),
      onDisplay: () => {
        if (!displayed()) return;
        updateFooter();
        updateCorrectionChecks(v);
      },
      onPage: (page) => recordView(v, page),
      onMarker: (n) => {
        if (busy || !displayed()) return;
        if (n.id) {
          focusNote(m, n, `ac-note-${n.id}`);
          return;
        }
        if (!canDecide()) return;
        if (n.draft) {
          compose(n.index);
          return;
        }
        if (!pinRequest) return;
        const request = pinRequest;
        cancelPin();
        compose(request.index, n);
      },
      onPosition: (pos) => {
        if (!displayed() || admin() || data === submittingDraft || operation) return;
        const updated = { materialId: mid, versionId: vid, ...pos };
        if (
          Object.keys(updated).some(
            (key) => updated[key] !== data.draft.position[key],
          )
        ) {
          data.draft.position = updated;
          change();
        }
      },
    });
    if (
      !admin() &&
      (data.draft.position.materialId !== mid ||
        data.draft.position.versionId !== vid)
    ) {
      data.draft.position = { materialId: mid, versionId: vid, ...position };
      change();
    }
    renderRail();
    updateFooter();
    if (context?.panel) panel(context.panel);
    viewer.ready.then(() => {
      if (seq === openSeq) {
        window.ITDApprovalViewer.prefetch(adjacentMaterial(1)?.currentVersion.file);
      }
    });
    let detail;
    try {
      detail = await hooks.api(`/api/materials/${m.id}`);
    } catch (error) {
      if (!displayed()) return false;
      if (error.status === 403) {
        await hooks.leaveRestrictedProject(project.id);
        return false;
      }
      throw error;
    }
    if (!displayed()) return false;
    historyByMaterial.set(m.id, detail.events);
    if (admin() && v.id !== m.currentVersion.id && !rail.querySelector(".ac-discussion")) renderRail();
    else renderHistory();
    return true;
  }
  function renderHistory() {
    rail.querySelector(".ac-history")?.remove();
    const events = historyByMaterial.get(mid);
    const body = rail.querySelector(".ac-rail-body");
    if (!events || !body) return;
    const history = el("details", undefined, "ac-history");
    history.append(el("summary", "Комментарии и история решений"));
    for (const e of events) {
      const item = el("article", undefined, "ac-history-event");
      item.append(el("strong", window.ITDReview.eventName(e.type)),
        el("small", `${e.actorName} · ${date(e.createdAt)} · ${historyVersion(current(), e)}`));
      if (e.body) item.append(el("p", e.body));
      showAttachments(item, e.attachments);
      history.append(item);
    }
    body.insertBefore(history, body.querySelector(".ac-properties"));
  }
  function adjacentMaterial(step, items = visible()) {
    const index = data.materials.findIndex((m) => m.id === mid);
    if (index < 0) return;
    const shown = new Set(items);
    for (let i = index + step; i >= 0 && i < data.materials.length; i += step)
      if (shown.has(data.materials[i])) return data.materials[i];
  }
  function updateNavigation(host, items) {
    for (const b of host.querySelectorAll("[data-material-step]"))
      b.disabled = !adjacentMaterial(Number(b.dataset.materialStep), items);
  }
  function navigate(delta) {
    const item = adjacentMaterial(delta);
    if (item) return showMaterial(item.id);
  }
  async function recordView(v, page, downloaded = false) {
    if (admin()) return;
    const res = await hooks.api(
      `/api/approval-center/versions/${v.id}/view`,
      "POST",
      downloaded ? { page, downloaded: true } : { page },
    );
    v.viewedPageNumbers = [...new Set([...(v.viewedPageNumbers || []), ...res.pages])];
    v.viewedPages = v.viewedPageNumbers.length;
    v.pageCount = res.pageCount;
  }
  function canDecide(decision) {
    const m = current(), v = version(),
      d = entry();
    return (
      !admin() &&
      v &&
      m.currentVersion.id === vid &&
      (v.status === "pending_approval" || (decision === "approved" && m.canApproveAfterCorrection)) &&
      (!d || (d.versionId === vid && d.expectedRevision === v.revision)) &&
      !data.conflicts.includes(mid)
    );
  }
  async function confirmView(v) {
    if (!window.ITDViewer.supported(v.file) && !v.confirmedView) {
      if (!window.confirm("Вы скачали оригинал и проверили его содержание?"))
        return false;
      await hooks.api(`/api/approval-center/versions/${v.id}/view`, "POST", {
        page: 1,
        downloaded: true,
      });
    }
    await hooks.api(`/api/approval-center/versions/${v.id}/view`, "POST", {
      confirm: true,
    });
    v.confirmedView = true;
    return true;
  }
  function disclosure(title, cls) {
    const details = el("details", undefined, cls);
    details.append(el("summary", title));
    return details;
  }
  function fileIdentity(file) {
    const identity = el("span", undefined, "itd-file-card");
    identity.append(window.ITDUI.fileCardContent(file));
    return identity;
  }
  function attachmentLink(file) {
    const link = el("a", undefined, "ac-file-download");
    const action = window.ITDUI.icon("download");
    action.classList.add("ac-download-icon");
    link.append(fileIdentity(file), action);
    link.setAttribute("aria-label", `Скачать ${file.name}`);
    link.title = link.getAttribute("aria-label");
    link.href = `/api/approval-center/attachments/${encodeURIComponent(file.id)}/download`;
    link.download = file.name;
    return link;
  }
  function attachmentRefs(files) {
    return files.map(({ id }) => ({ id }));
  }
  function showAttachments(parent, files) {
    if (!files?.length) return;
    const list = el("ul", undefined, "ac-attachment-list");
    list.setAttribute("aria-label", "Прикреплённые файлы");
    for (const file of files) {
      const item = el("li");
      item.append(attachmentLink(file));
      list.append(item);
    }
    parent.append(list);
  }
  function attachmentPicker(versionId, state, onChange, canAttach = () => true, discardPrivate = false) {
    const owner = hooks.getUser(), projectId = project.id;
    const box = el("div", undefined, "ac-attachments");
    const choose = input("Прикрепить файлы", "file");
    choose.field.multiple = true;
    choose.field.accept = ".pdf,.png,.jpg,.jpeg,.webp,.txt,.docx,.xlsx,.zip";
    choose.wrap.className = "ac-attachment-choice";
    const hint = el("small", "До 10 МБ на файл");
    const list = el("ul", undefined, "ac-attachment-list");
    const message = el("p", undefined, "ac-attachment-message");
    message.setAttribute("role", "status");
    box.append(choose.wrap, hint, list, message);
    const ready = () => {
      if (state.pending) throw Error("Дождитесь завершения работы с файлами.");
      if (state.failed?.length) throw Error("Повторите загрузку файла или уберите его из списка.");
    };
    function render() {
      list.replaceChildren();
      const row = (content, controls) => {
        const item = el("li");
        item.append(content, ...controls);
        list.append(item);
      };
      for (const file of state.attachments || []) {
        const remove = button("Убрать", async () => {
          if (state.pending) return;
          if (discardPrivate) {
            state.pending = `Убираем ${file.name}…`;
            state.refresh();
            try { await hooks.api(`/api/approval-center/attachments/${file.id}`, "DELETE"); }
            catch (error) {
              state.notice = error.message;
              return;
            } finally {
              state.pending = "";
              state.refresh();
            }
          }
          state.attachments = state.attachments.filter(f => f.id !== file.id);
          onChange();
          state.notice = "";
          state.refresh();
        });
        remove.setAttribute("aria-label", `Убрать ${file.name}`);
        remove.disabled = !!state.pending;
        row(attachmentLink(file), [remove]);
      }
      for (const failure of state.failed || []) {
        const retry = button("Повторить", () => upload([failure]));
        const remove = button("Убрать", () => {
          state.failed = state.failed.filter(f => f !== failure);
          render();
        });
        retry.setAttribute("aria-label", `Повторить загрузку ${failure.file.name}`);
        remove.setAttribute("aria-label", `Убрать ${failure.file.name}`);
        retry.disabled = remove.disabled = !!state.pending;
        row(el("span", `${failure.file.name} · ${failure.error}`, "ac-attachment-error"), [retry, remove]);
      }
      choose.field.disabled = !!state.pending || !canAttach();
      message.textContent = state.pending || state.notice || (!canAttach() ? "Сначала напишите текст отметки." : "");
    }
    async function upload(items) {
      if (state.pending || !canAttach()) return;
      const validUser = () => hooks.getUser() === owner && project?.id === projectId;
      for (const item of items) {
        if (!validUser()) break;
        state.pending = `Загружаем ${item.file.name}…`;
        state.notice = "";
        state.failed = (state.failed || []).filter(f => f !== item);
        state.refresh();
        try {
          const encoded = await hooks.encodeFile(item.file);
          if (!validUser()) break;
          const { attachment } = await hooks.api(`/api/approval-center/versions/${versionId}/attachments`,
            "POST", { operationId: item.operationId, ...encoded });
          if (!validUser()) break;
          if (!state.attachments.some(f => f.id === attachment.id)) state.attachments.push(attachment);
          onChange();
        } catch (error) {
          item.error = error.message;
          state.failed.push(item);
        } finally {
          state.pending = "";
        }
      }
      state.refresh();
    }
    state.refresh = render;
    choose.field.onchange = () => {
      const items = Array.from(choose.field.files, file => ({ file, operationId: newOperationId() }));
      choose.field.value = "";
      void upload(items);
    };
    render();
    return { box, ready, render };
  }
  function guardPendingDialog(dialog, state) {
    const stop = event => {
      if (!state.pending && !state.sending) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    dialog.addEventListener("cancel", stop);
    dialog.addEventListener("click", event => {
      if (event.target.closest("button")) stop(event);
    }, true);
  }
  function generalDraftText(draft) {
    // Older drafts copied the first pin into the general remark.
    const comment = draft.comment.trim();
    return comment && (draft.separateComment || draft.markers[0]?.body.trim() !== comment) ? draft.comment : "";
  }
  function feedbackFor(m, v) {
    const applies = (n) => n.versionId === v.id ||
      (v.id === m.currentVersion.id && n.versionNumber < v.versionNumber) ||
      n.history?.some((e) => e.versionId === v.id && e.type === "fixed");
    const markers = m.notes.filter(applies),
      comments = (m.returnComments || []).filter(applies);
    const draft = !admin() && data.draft.entries.find(e => e.materialId === m.id);
    const original = draft && m.versions.find(item => item.id === draft.versionId);
    const drafts = [];
    if (original && applies({ versionId: original.id, versionNumber: original.versionNumber })) {
      const source = { versionId: original.id, versionNumber: original.versionNumber };
      const general = generalDraftText(draft);
      if (general || draft.attachments?.length)
        drafts.push({ ...source, body: general, attachments: draft.attachments });
      const firstNumber = firstDraftMarkerNumber(m, original.id);
      draft.markers.forEach((marker, index) => {
        drafts.push({ ...source, ...marker, index, number: firstNumber + index });
      });
    }
    return {
      markers, comments, drafts, count: markers.length + comments.length + drafts.length,
      openReturn: v.id === m.currentVersion.id && !m.canApproveAfterCorrection &&
        (v.status === "changes_requested" || !!v.file.review.reopenedNoteId ||
          markers.some(n => n.versionId === v.id && (n.status === "open" || n.status === "reopened"))),
    };
  }
  function generalNote(c) {
    const card = el("article", undefined, "ac-note ac-feedback-card");
    card.append(el("strong", "Замечание к версии"), el("p", c.body, "ac-note-body"),
      el("small", `${c.authorName} · ${date(c.createdAt)}`),
      el("small", `v${c.versionNumber} · Без отметки на листе`));
    showAttachments(card, c.attachments);
    return card;
  }
  function draftNoteCard(n, openInMaterial) {
    const marked = n.index !== undefined;
    const card = el("article", undefined, "ac-note ac-feedback-card ac-draft-note");
    const heading = el("div", undefined, "ac-note-heading");
    const state = el("span", "Черновик", "ac-note-state");
    state.dataset.status = "draft";
    heading.append(el("strong", marked ? `Отметка ${n.number} · стр. ${n.page}` : "Общее замечание"), state);
    card.append(heading, el("p", n.body, "ac-note-body"));
    showAttachments(card, n.attachments);
    if (openInMaterial) {
      card.append(button("Открыть замечание", openInMaterial));
      return card;
    }
    card.id = marked ? `ac-draft-mark-${n.index}` : "ac-draft-general";
    card.tabIndex = -1;
    const material = current();
    const actions = el("div", undefined, "ac-note-actions");
    if (n.versionId === vid && canDecide())
      actions.append(button("Изменить", () => compose(n.index)));
    if (marked) actions.append(button(`Показать на листе ${n.page}`, () => focusNote(material, n), "ac-locate-note"));
    if (actions.childElementCount) card.append(actions);
    return card;
  }
  function renderRail() {
    const m = current(),
      v = version();
    if (!m) return;
    const { markers, comments, drafts, count, openReturn } = feedbackFor(m, v);
    const archived = vid !== m.currentVersion.id;
    const archiveComment = archived && admin() && historyByMaterial.get(m.id)?.findLast(
      event => event.versionId === v.id && event.actorRole === "client" && event.type === "comment",
    );
    const top = el("div", undefined, "ac-rail-top"), heading = el("div"),
      body = el("div", undefined, "ac-rail-body");
    heading.append(el("h3", count ? `Замечания · ${count}` : "Замечания"),
      el("p", `${displayTitle(m)} · v${v.versionNumber}`, "ac-rail-context"));
    top.append(heading, iconButton("Закрыть панель", "×", () => panel("viewer")));
    if (!admin())
      top.append(button("Замечания по всем материалам", () => showNoteQueue(""), "ac-stage-notes-link"));
    if (admin() && !archived)
      top.append(button("Загрузить исправленную версию", uploadVersion,
        v.status === "changes_requested" || v.file.review.reopenedNoteId ? "primary ac-upload-version" : "ac-upload-version"));
    if (canDecide("approved") && m.notes.some(n => n.status === "confirmed" && n.correctionVersionId === vid))
      top.append(button("К решению по материалу", () => {
        panel("viewer");
        footer.querySelector(".ac-approve")?.focus({ preventScroll: true });
      }));
    rail.replaceChildren(top, body);
    if (archived)
      body.append(
        el(
          "p",
          archiveComment ? "Архивная версия. Решение сохранено. Вы можете ответить в обсуждении этой версии."
            : "Историческая версия — только просмотр. Решение по ней сохранено.",
          "ac-warning",
        ),
        button("К текущей версии", () => showMaterial(mid)),
      );
    const noteSection = el("section", undefined, "ac-notes");
    noteSection.setAttribute("aria-label", "Замечания клиента");
    const noteList = el("div", undefined, "ac-feedback-list");
    const fill = (state) => {
      noteList.replaceChildren();
      if (drafts.length && (!state || state === "draft")) {
        const original = drafts[0].versionNumber;
        noteList.append(
          el("h4", original === v.versionNumber ? "Ваши черновики" : `Ваши черновики к версии ${original}`, "ac-notes-group"),
          el("p", "Видны только вам до отправки пакета.", "ac-rail-context"),
        );
        for (const n of drafts) noteList.append(draftNoteCard(n));
      }
      const matchingMarkers = markers.filter(n => !state || n.status === state);
      const visibleComments = state ? [] : comments;
      const versions = [...new Set([...matchingMarkers, ...visibleComments].map(n => n.versionNumber))].sort((a, b) => b - a);
      if (versions.length && !admin()) noteList.append(el("h4", "Отправлены в студию", "ac-notes-group"));
      for (const number of versions) {
        if (number !== v.versionNumber)
          noteList.append(el("h4", `Замечания к версии ${number}`, "ac-previous-feedback"));
        for (const c of visibleComments.filter(n => n.versionNumber === number)) {
          const card = generalNote(c);
          card.id = `ac-return-${c.id}`;
          card.tabIndex = -1;
          if (v.id !== c.versionId) card.append(button(`Исходное замечание · версия ${c.versionNumber}`,
            () => focusNote(m, c, card.id)));
          noteList.append(card);
        }
        for (const n of matchingMarkers.filter(n => n.versionNumber === number)) noteList.append(noteCard(n));
      }
      if (!noteList.children.length)
        noteList.append(el("p", count ? "Нет замечаний с таким статусом." : "Замечаний к материалу пока нет.", "ac-rail-context"));
    };
    noteSection.append(noteList);
    if (markers.length) {
      const filters = disclosure("Фильтр по статусу отметок", "ac-note-filter");
      filters.append(select("Статус замечания", [["", "Все"],
        ...(drafts.length ? [["draft", "Черновики"]] : []),
        ...["open", "fixed", "confirmed", "reopened"].map((s) => [s, labels[s]])], "", fill));
      noteSection.append(filters);
    }
    fill("");
    if (canDecide()) {
      const d = entry();
      if (!drafts.length) noteSection.append(button("Добавить замечание", () => compose()));
      else {
        if (!drafts.some(n => n.index === undefined))
          noteSection.append(button("Добавить общее замечание", () => compose()));
        if (window.ITDViewer.supported(v.file)) {
          const add = button(d.markers.length ? "Добавить ещё одну отметку" : "Добавить отметку", () => pickPin(-1));
          showMarkerLimit(add, d.markers.length);
          noteSection.append(add);
        }
      }
    }
    if (canDecide("approved") && (drafts.length || openReturn))
      noteSection.append(button("Согласовать с замечаниями", async () => {
        panel("viewer");
        await decide("approved");
      }));
    body.append(noteSection);
    if (v.correction) {
      const report = JSON.parse(v.correction);
      const changes = disclosure(`Что исправлено в v${v.versionNumber}`, "ac-correction-report");
      if (report.resolutions.length !== 1 || report.description !== report.resolutions[0].explanation)
        changes.append(el("p", report.description));
      for (const item of report.resolutions) {
        const n = m.notes.find((n) => n.id === item.noteId);
        changes.append(el("p", `${n ? "Отметка " + n.number + " · v" + n.versionNumber : "Замечание"} · ${item.fixed ? "Исправлено" : "Осталось исправить"}`),
          el("p", item.explanation));
      }
      body.append(changes);
    }
    if (
      !admin() &&
      vid === m.currentVersion.id &&
      (v.status === "pending_approval" || m.canApproveAfterCorrection || data.conflicts.includes(mid))
    ) {
      const d = entry(),
        conflict = d && (d.versionId !== vid || d.expectedRevision !== v.revision || data.conflicts.includes(mid));
      if (conflict) {
        body.append(
          el(
            "p",
            d.afterCorrection || (d.versionId === vid && d.decision === "approved" && d.acceptedReopen !== v.file.review.reopenedEventId)
              ? "После подготовки решения исправления изменились. Проверьте их и согласуйте материал заново."
              : "Черновик относится к прежней версии. Его текст сохранён. Проверьте новую версию; старые маркеры не переносятся.",
            "ac-warning",
          ),
          button("Убрать старый черновик после проверки", () => {
            if (
              window.confirm(
                "Удалить только этот неотправленный черновик? Скопируйте нужный текст перед удалением.",
              )
            ) {
              data.draft.entries = data.draft.entries.filter(
                (e) => e.materialId !== mid,
              );
              data.conflicts = data.conflicts.filter((id) => id !== mid);
              change();
              renderRail();
              renderList();
              updateFooter();
            }
          }),
        );
      } else if (d?.decision) {
        const draft = el("section", undefined, "ac-draft-feedback");
        draft.append(el("strong", draftLabels[d.decision]),
          button("Убрать черновое решение", () => removeDecision(mid)),
        );
        body.append(draft);
      }
    }
    if (admin()) {
      const views = disclosure("Просмотр клиентом", "ac-view-history");
      views.append(
        el(
          "p",
          v.confirmedView
            ? "Клиент подтвердил просмотр этой версии"
            : "Просмотр ещё не подтверждён",
        ),
      );
      if (v.view?.viewed)
        views.append(
          el(
            "p",
            `Первый просмотр: ${date(v.view.firstViewedAt)} · Последний: ${date(v.view.lastViewedAt)} · Открытий: ${v.view.viewCount}`,
          ),
        );
      body.append(views);
    }
    if (admin() && !archived) {
      const properties = disclosure("Свойства материала", "ac-properties");
      if (v.status === "approved")
        properties.append(
          button("Отменить согласование версии", () =>
            modal("Отмена согласования версии", (d) => {
              const reason = input("Причина отмены", "textarea");
              d.append(
                reason.wrap,
                el(
                  "p",
                  "История прежнего решения сохраняется. Версия снова потребует решения клиента.",
                ),
                button("Подтверждаю отмену", async () => {
                  await hooks.api(
                    `/api/material-versions/${vid}/cancel`,
                    "POST",
                    {
                      confirm: true,
                      reason: reason.field.value,
                      expectedRevision: v.revision,
                    },
                  );
                  d.close();
                  await loadScope(scope, { mid, vid });
                }),
              );
            }),
          ),
        );
      const room = input("Помещение", "text", m.room),
        required = el("label", "Обязателен для завершения этапа"),
        check = el("input");
      check.type = "checkbox";
      check.checked = m.required;
      room.field.dataset.revision = m.metadataRevision;
      required.prepend(check);
      properties.append(
        room.wrap,
        required,
        button("Сохранить свойства", async () => {
          await hooks.api(
            `/api/approval-center/materials/${mid}/metadata`,
            "PATCH",
            {
              room: room.field.value,
              required: check.checked,
              expectedRevision: Number(room.field.dataset.revision),
            },
          );
          await loadScope(scope, { mid, vid });
        }),
      );
      body.insertBefore(properties, body.querySelector(".ac-view-history"));
    }
    if (archived && !archiveComment) {
      renderHistory();
      return;
    }
    let draft = discussionDrafts.get(v.id);
    if (!draft) {
      draft = { text: "", attachments: [] };
      discussionDrafts.set(v.id, draft);
    }
    const comment = input("Комментарий к версии", "textarea", draft.text);
    comment.field.oninput = () => { draft.text = comment.field.value; };
    comment.field.maxLength = 4000;
    const discussion = el("details", undefined, "ac-discussion");
    discussion.append(el("summary", archiveComment ? `Ответить на комментарий к v${v.versionNumber}` : "Написать комментарий к версии"));
    if (archiveComment) discussion.append(el("blockquote", archiveComment.body));
    discussion.append(comment.wrap);
    const picker = !admin() && attachmentPicker(v.id, draft, () => {}, undefined, true);
    if (picker) discussion.append(picker.box);
    const sendComment = button("Отправить комментарий сейчас", async () => {
        if (draft.sending || vid !== v.id) return;
        if (picker) picker.ready();
        if (!comment.field.value.trim()) throw Error("Напишите комментарий");
        const materialId = mid,
          generation = epoch;
        draft.text = comment.field.value;
        draft.sending = true;
        draft.syncForm();
        try {
          await hooks.api(`/api/material-versions/${v.id}/comments`, "POST", {
            text: comment.field.value, attachments: attachmentRefs(draft.attachments),
          });
          draft.text = "";
          draft.attachments = [];
          draft.refresh?.();
          if (!active || generation !== epoch || materialId !== mid || v.id !== vid) return;
          say("Комментарий отправлен и сохранён в истории");
        } finally {
          draft.sending = false;
          draft.syncForm();
        }
        const detail = await hooks.api(`/api/materials/${materialId}`);
        if (active && generation === epoch && materialId === mid) {
          historyByMaterial.set(materialId, detail.events);
          renderHistory();
          const history = rail.querySelector(".ac-history");
          if (history) history.open = true;
        }
      });
    discussion.append(sendComment);
    draft.syncForm = () => {
      sendComment.disabled = discussion.inert = !!draft.sending;
      comment.field.value = draft.text;
    };
    draft.syncForm();
    // Keep the discussion and history together, ahead of administrative settings.
    body.insertBefore(discussion, body.querySelector(".ac-properties"));
    renderHistory();
  }
  function clearDecision(entry) {
    entry.decision = null;
    delete entry.afterCorrection;
    delete entry.acceptedReopen;
  }
  function removeDecision(id) {
    if (busy) return;
    const e = data.draft.entries.find((x) => x.materialId === id);
    if (e) {
      if (advanceAfterSave?.mid === id) advanceAfterSave = null;
      const v = data.materials.find(m => m.id === id)?.currentVersion;
      if (e.afterCorrection && !e.comment.trim() && !e.markers.length) {
        data.draft.entries = data.draft.entries.filter(item => item !== e);
        data.conflicts = data.conflicts.filter(materialId => materialId !== id);
      } else if (e.versionId === v?.id && e.expectedRevision === v.revision) {
        data.conflicts = data.conflicts.filter(materialId => materialId !== id);
      }
      clearDecision(e);
      change();
      renderRail();
      renderList();
    }
  }
  function endOfQueue(message) {
    say(message);
    if (!admin() && data.draft.entries.some(e => e.decision))
      notice.append(" ", button("Перейти к сводке", submit, "ac-summary-link"));
  }
  function nextInQueue() {
    const next = adjacentMaterial(1);
    if (next) return showMaterial(next.id);
    endOfQueue("Это последний материал в очереди.");
  }
  function needsDecision(material) {
    const version = material.currentVersion;
    return !version.file.review.reopenedNoteId && (version.status === "pending_approval" || material.canApproveAfterCorrection) &&
      (data.conflicts.includes(material.id) ||
        !data.draft.entries.some(entry => entry.versionId === version.id && entry.decision));
  }
  async function nextUndecided() {
    const items = data.materials,
      start = items.findIndex((m) => m.id === mid);
    for (let offset = 1; offset < items.length; offset++) {
      const m = items[(start + offset) % items.length];
      if (needsDecision(m)) {
        if (!visible().some((x) => x.id === m.id)) {
          query = "";
          filter = "all";
          root.querySelector(".ac-search input").value = "";
          root.querySelector(".ac-filters select").value = "all";
          resetFilteredSelection();
        }
        return showMaterial(m.id);
      }
    }
    endOfQueue("Других материалов без решения нет.");
    return false;
  }
  async function withSaveLock(action) {
    if (busy || !active) return;
    const lock = Symbol();
    busy = lock;
    updateFooter();
    try {
      return await action();
    } finally {
      if (busy === lock) {
        busy = false;
        updateFooter();
      }
    }
  }
  function rememberAdvance(decision) {
    advanceAfterSave = { mid, vid, epoch, decision };
  }
  async function finishSave() {
    const target = advanceAfterSave;
    do {
      await flush();
      if (!target || advanceAfterSave !== target || target.epoch !== epoch ||
          target.mid !== mid || target.vid !== vid || !active || root.hasAttribute("data-opening-stage")) return;
    } while (dirty !== saved);
    advanceAfterSave = null;
    busy = false;
    updateFooter();
    if (!target.decision) return nextInQueue();
    const advanced = await nextUndecided();
    if (advanced && target.epoch === epoch && target.decision === "changes_requested") say(revisionSaved);
  }
  function decide(decision) {
    if (busy || !canDecide(decision)) return;
    const pending = entry();
    if (pending?.attachments?.length && !generalDraftText(pending)) {
      compose();
      say("Напишите общее замечание к прикреплённым файлам.");
      return;
    }
    const v = version(),
      generation = epoch;
    incompleteVersion = confirmationError = null;
    return withSaveLock(async () => {
      if (decision === "approved") {
        await viewer.confirmReady();
        if (!active || generation !== epoch || v.id !== vid || !viewer || viewer.failedPages.length) return;
        if (missingPage(v)) {
          incompleteVersion = v.id;
          return;
        }
        const draft = entry();
        if (hasDraftRemarks(draft)) {
          const question = draft.decision === "changes_requested"
            ? `Заменить решение «Нужны правки» на согласование для «${displayTitle(current())}»?`
            : `Согласовать «${displayTitle(current())}» вместе с черновыми замечаниями?`;
          if (!window.confirm(question + " Замечания и отметки сохранятся в пакете.")) return;
        } else if (feedbackFor(current(), v).openReturn &&
          !window.confirm(`Согласовать «${displayTitle(current())}» с открытыми замечаниями? Они сохранятся в истории.`)) {
          return;
        }
        try {
          if (!(await confirmView(v))) return;
          confirmationError = null;
        } catch (error) {
          if (generation !== epoch || v.id !== vid) return;
          if (error.status && error.status < 500) throw error;
          confirmationError = v.id;
          return;
        }
      }
      if (!active || generation !== epoch || v.id !== vid || !canDecide(decision)) return;
      const e = entry(true);
      if (decision === "changes_requested" && !e.comment.trim() && !e.markers.length)
        throw Error("Напишите замечание");
      if (decision === "changes_requested" && e.decision === "approved" &&
          !window.confirm(`Заменить подготовленное согласование «${displayTitle(current())}» на доработку?`))
        return;
      e.decision = decision;
      if (decision === "approved" && current().canApproveAfterCorrection)
        e.afterCorrection = current().correctionApprovalRevision;
      else delete e.afterCorrection;
      if (decision === "approved" && v.file.review.reopenedEventId)
        e.acceptedReopen = v.file.review.reopenedEventId;
      else delete e.acceptedReopen;
      rememberAdvance(decision);
      change();
      renderList();
      renderRail();
      await finishSave();
    });
  }
  function missingPage(v) {
    if (v.file.contentType !== "application/pdf" || v.confirmedView) return 0;
    return firstUnseenPage(v, v.pageCount || viewer?.pageCount || 0);
  }
  function firstUnseenPage(v, count) {
    const seen = new Set(v.viewedPageNumbers);
    for (let page = 1; page <= count; page++) if (!seen.has(page)) return page;
    return 0;
  }
  function hasDraftRemarks(e) {
    return !!(e && (e.decision === "changes_requested" || e.comment.trim() || e.attachments?.length || e.markers.length));
  }
  function bulkBlocker(m) {
    const v = m.currentVersion, e = data.draft.entries.find((e) => e.materialId === m.id);
    if (hasDraftRemarks(e)) return e.decision === "changes_requested"
      ? draftLabels.changes_requested : "Есть черновик замечания или отметки";
    if (data.conflicts.includes(m.id) || (e && (e.versionId !== v.id || e.expectedRevision !== v.revision)))
      return "Версия материала изменилась";
    if (feedbackFor(m, v).openReturn) return "Есть открытые замечания";
    if (v.status !== "pending_approval") return labels[v.status];
    if (!v.confirmedView && !(v.pageCount && v.viewedPages === v.pageCount))
      return "Просмотрены не все страницы";
    return "";
  }
  function bulkApprove() {
    if (busy) return;
    const items = data.materials.filter((m) => selected.has(m.id));
    if (!items.length) return;
    const generation = epoch;
    const blocked = items.filter(bulkBlocker);
    if (blocked.length) {
      modal("Проверьте состав выбора", (d) => {
        d.append(el("p", "Эти материалы требуют отдельного решения. Их решения, замечания и отметки сохранятся."));
        const list = el("ul");
        for (const m of blocked) list.append(el("li", `${displayTitle(m)} · ${bulkBlocker(m)}`));
        d.append(list);
        if (blocked.length < items.length)
          d.append(button("Исключить перечисленные", () => {
            if (generation !== epoch) { d.close(); return; }
            for (const m of blocked) selected.delete(m.id);
            renderList();
            d.close();
            bulkApprove();
          }));
      });
      return;
    }
    modal("Подготовить групповое согласование", (d) => {
      d.append(el("p", `Подтвердите просмотр всех страниц и состав группы. Материалов: ${items.length}.`));
      const list = el("ul");
      for (const m of items)
        list.append(el("li", `${displayTitle(m)} · v${m.currentVersion.versionNumber}`));
      d.append(list);
      const apply = button("Подготовить решения", async () => {
        apply.disabled = true;
        try {
          const checkGroup = () => {
            if (generation !== epoch || items.length !== selected.size ||
                items.some((m) => !selected.has(m.id) || bulkBlocker(m)))
              throw Error("Состав группы или черновик изменился. Закройте сводку и проверьте выбор.");
          };
          checkGroup();
          for (const m of items) if (!(await confirmView(m.currentVersion))) return;
          checkGroup();
          for (const m of items) {
            const existing = data.draft.entries.find((e) => e.materialId === m.id);
            if (existing) existing.decision = "approved";
            else data.draft.entries.push({
              materialId: m.id, versionId: m.currentVersion.id,
              expectedRevision: m.currentVersion.revision, decision: "approved",
              comment: "", markers: [],
            });
          }
          change();
          await flush();
          selected.clear();
          selectionMode = false;
          renderList();
          renderRail();
          d.close();
        } finally {
          apply.disabled = false;
        }
      }, "primary");
      d.append(apply);
    });
  }
  function cancelPin() {
    pinRequest = null;
    viewer?.setPinMode(false);
    say("");
    updateFooter();
  }
  function showMarkerLimit(control, count) {
    control.disabled = count >= maxMarkers;
    control.title = control.disabled ? `На одном материале можно поставить до ${maxMarkers} отметок` : "";
  }
  function pickPin(index) {
    if (busy || !active || !canDecide()) return;
    advanceAfterSave = null;
    panel("viewer");
    pinRequest = { index };
    viewer.setPinMode(true);
    say("Выберите место на листе. Можно перейти на другую страницу. Клавиша Enter ставит отметку в центре.");
    updateFooter();
  }
  function compose(index, point) {
    if (busy || !active || !canDecide()) return;
    advanceAfterSave = null;
    const e = entry(true);
    let marker = e.markers[index];
    const location = point || marker;
    const slot = marker ? index : e.markers.length;
    const material = current(), original = version(),
      firstNumber = firstDraftMarkerNumber(material, vid);
    let listRequested = false;
    // Previous versions copied the first pin's text into the general remark.
    const clearMirroredComment = () => {
      if (marker && marker === e.markers[0] && !generalDraftText(e))
        e.comment = "";
    };
    const dialog = modal("Нужны правки", (d) => {
      d.classList.add("ac-composer-dialog");
      const fields = el("div", undefined, "ac-composer-fields");
      const footer = el("div", undefined, "ac-composer-footer");
      d.append(fields, footer);
      let addMarker;
      const movingGeneral = point && index === undefined && !marker;
      const fileState = { attachments: [...((location && !movingGeneral ? marker : e)?.attachments || [])] };
      guardPendingDialog(d, fileState);
      const note = input("Что нужно изменить?", "textarea",
        marker?.body ?? (index === -1 ? "" : generalDraftText(e)));
      note.field.maxLength = 4000;
      note.field.placeholder = "Что нужно изменить?";
      const restore = button("Вернуть текст", () => {
        note.field.value = marker.body;
        write();
        note.field.focus();
      });
      restore.hidden = true;
      const canLeave = () => {
        if (restore.hidden) return true;
        note.field.focus();
        return false;
      };
      d.addEventListener("cancel", event => {
        if (!canLeave()) event.preventDefault();
      });
      d.querySelector(".ac-dialog-top button").addEventListener("click", event => {
        if (!canLeave()) event.stopImmediatePropagation();
      }, true);
      const allNotes = button("", () => {
        if (!canLeave()) return;
        listRequested = true;
        d.close();
      }, "ac-all-notes-link");
      const updateCount = () => {
        allNotes.textContent = `Все замечания · ${feedbackFor(material, original).count}`;
      };
      updateCount();
      const heading = el("div", undefined, "ac-composer-heading");
      const meta = el("div", undefined, "ac-composer-meta");
      meta.append(el("span", `Версия ${original.versionNumber}`), el("span", "Черновик", "ac-composer-badge"), allNotes);
      heading.append(el("h3", displayTitle(material), "ac-subtitle"), meta);
      const subject = el("div", undefined, "ac-composer-tools ac-composer-subject");
      subject.append(el("strong", location ? `Отметка ${firstNumber + slot} · стр. ${location.page}` : "Общее замечание"));
      fields.append(heading, subject, note.wrap);
      const picker = attachmentPicker(original.id, fileState, () => {
        if (!active || current() !== material || version()?.id !== original.id || entry() !== e) return;
        const target = location ? marker : e;
        if (target) {
          target.attachments = [...fileState.attachments];
          if (location && !fileState.attachments.length && !note.field.value.trim()) return write();
          change();
          updateCount();
          renderList();
        }
      }, () => !location || !!marker && !!note.field.value.trim());
      fields.append(picker.box);

      const write = () => {
        const body = note.field.value;
        // A pin cannot be saved without text. Keep its last valid draft until the
        // user restores/replaces the text or removes the remaining attachments.
        const missing = !!(location && marker && !body.trim() && (fileState.attachments.length || fileState.pending));
        restore.hidden = !missing;
        note.field.setAttribute("aria-invalid", String(missing));
        if (missing) {
          picker.render();
          updateFooter();
          return;
        }
        if (location) clearMirroredComment();
        if (!location) {
          e.comment = body;
          if (body.trim()) e.separateComment = true;
          else delete e.separateComment;
        } else if (body.trim()) {
          if (!marker) {
            marker = { x: location.x, y: location.y, page: location.page, body };
            if (fileState.attachments.length) marker.attachments = [...fileState.attachments];
            e.markers.splice(slot, 0, marker);
          } else Object.assign(marker, { x: location.x, y: location.y, page: location.page, body });
        } else if (marker && !fileState.attachments.length && !fileState.pending) {
          e.markers.splice(slot, 1);
          marker = undefined;
        }
        if (e.decision === "approved" || (!e.comment.trim() && !e.markers.length)) {
          clearDecision(e);
        }
        if (addMarker) showMarkerLimit(addMarker, e.markers.length);
        picker.render();
        updateCount();
        change();
        refreshMarkers();
        renderList();
      };
      fileState.refresh = () => {
        if (!restore.hidden && !fileState.pending && !fileState.attachments.length) write();
        else picker.render();
      };
      if (point && note.field.value.trim()) {
        // Attaching the first typed remark moves its text onto the drawing.
        if (movingGeneral) {
          e.comment = "";
          delete e.attachments;
          delete e.separateComment;
        }
        write();
      }
      note.field.oninput = write;
      const selectPoint = (nextIndex) => {
        if (!canLeave()) return;
        picker.ready();
        if (!note.field.value.trim() && fileState.attachments.length)
          throw Error("Напишите текст замечания к прикреплённым файлам.");
        d.close();
        pickPin(nextIndex);
      };
      const supported = window.ITDViewer.supported(original.file);
      if (supported) {
        const markTools = el("div", undefined, "ac-composer-tools");
        fields.append(markTools);
        if (location) subject.append(button(`Показать на листе ${location.page}`, async () => {
          if (!canLeave()) return;
          picker.ready();
          d.close();
          panel("viewer");
          if (marker) await viewer?.focusMarker({ ...marker, index: slot });
          else viewer?.go(location.page);
        }));
        if (location || e.markers.length) {
          addMarker = button("Добавить ещё одну отметку", () => {
            if (location && !marker) throw Error("Сначала напишите текст этой отметки.");
            selectPoint(-1);
          });
          showMarkerLimit(addMarker, e.markers.length);
          markTools.append(addMarker);
        }
        else markTools.append(button("Поставить отметку на документе", () => selectPoint()));
      }
      if (location) {
        const list = disclosure("Действия с отметкой", "ac-composer-marks");
        const openGeneral = () => { d.close(); compose(); };
        if (supported) list.append(button(`Переместить отметку · стр. ${location.page}`, () => {
          if (!marker) throw Error("Сначала напишите текст отметки.");
          selectPoint(slot);
        }));
        list.append(button("Общее замечание к материалу", () => {
          if (canLeave()) openGeneral();
        }));
        list.append(button("Убрать отметку", () => {
          if (marker) {
            clearMirroredComment();
            e.markers.splice(slot, 1);
            if (!e.markers.length && !e.comment.trim()) clearDecision(e);
            change();
            refreshMarkers();
            renderList();
          }
          openGeneral();
        }));
        fields.append(list);
      }
      const composerStatus = el("p", "", "ac-composer-status");
      composerStatus.setAttribute("role", "status");
      const message = el("p", "", "ac-dialog-error");
      message.setAttribute("role", "alert");
      const retry = button("Повторить сохранение", async () => {
        if (saveError?.status === 409) {
          d.close();
          recoverDraft();
        } else if (advanceAfterSave?.mid === material.id) await complete();
        else await flush().catch(() => {});
      }, "ac-composer-retry");
      retry.hidden = true;
      footer.append(composerStatus, restore, retry, el("small", "Дизайнер увидит замечание после отправки пакета."), message);
      async function complete() {
        if (busy || fileState.sending) return;
        picker.ready();
        message.textContent = "";
        if (location && !note.field.value.trim()) throw Error("Напишите текст отметки.");
        if (e.attachments?.length && !generalDraftText(e)) throw Error("Напишите общее замечание к прикреплённым файлам.");
        if (!e.comment.trim() && !e.markers.length) throw Error("Напишите замечание.");
        fileState.sending = fields.inert = true;
        try {
          await decide("changes_requested");
          if (!saveError && (mid !== material.id || e.decision === "changes_requested")) d.close();
        } catch (error) {
          if (!saveError) throw error;
        } finally {
          fileState.sending = fields.inert = false;
        }
      }
      footer.append(button("Готово и далее", complete, "primary"));
    });
    updateFooter();
    dialog.addEventListener("close", () => {
      if (current() !== material || vid !== original.id) return;
      renderRail();
      if (listRequested) panel("notes");
    }, { once: true });
    if (point) dialog.querySelector("textarea").focus({ preventScroll: true });
  }
  function firstDraftMarkerNumber(material, versionId) {
    const last = (material?.notes || []).reduce((max, n) =>
      n.versionId === versionId ? Math.max(max, n.number) : max, 0);
    return last + 1;
  }
  function markersForViewer(material, versionId, draft) {
    const published = material.notes.filter(n => n.versionId === versionId);
    if (admin() || draft?.versionId !== versionId) return published;
    const firstNumber = firstDraftMarkerNumber(material, versionId);
    return published.concat(draft.markers.map((n, i) => ({ ...n, draft: true, index: i, number: firstNumber + i })));
  }
  function refreshMarkers() {
    viewer?.setMarkers(markersForViewer(current(), vid, entry()));
  }
  async function checkCorrection(m, fixedVersion) {
    if (busy || !active || current() !== m) return;
    // A pin locates a point only on the original drawing. Pages in a replacement
    // can have a different order, so start with its first unregistered page.
    const page = firstUnseenPage(fixedVersion, fixedVersion.pageCount || 1) || 1;
    const target = compactLayout.matches ? "viewer" : "notes";
    if (vid !== fixedVersion.id || comparison || viewer?.displayError) {
      await showMaterial(m.id, fixedVersion.id, { versionId: fixedVersion.id, position: { page }, panel: target });
    } else {
      if (root.dataset.mobile !== target) panel(target);
      const preview = viewer, seq = openSeq;
      await preview?.ready;
      if (busy || !active || current() !== m || vid !== fixedVersion.id || openSeq !== seq ||
          viewer !== preview || root.dataset.mobile !== target || root.hasAttribute("data-opening-stage")) return;
      preview?.go(page);
    }
  }
  function updateCorrectionCheck(box, v) {
    const total = v.pageCount || viewer?.pageCount || 0;
    const missing = firstUnseenPage(v, total);
    // Only the server registration supplies pageCount and the accepted page numbers.
    const complete = !!v.pageCount && !missing;
    const failed = !complete && !!viewer?.failedPages.length;
    const supported = window.ITDViewer.supported(v.file);
    const pdf = v.file.contentType === "application/pdf";
    const status = box.querySelector(".ac-correction-progress");
    let message;
    if (complete) {
      message = `Просмотр исправленной версии ${v.versionNumber} сохранён.`;
    } else if (failed) {
      message = `Не удалось сохранить просмотр версии ${v.versionNumber}. Повторите сохранение.`;
    } else if (viewer?.displayError) {
      message = "Не удалось отобразить исправленный файл. Нажмите «Проверить исправление», чтобы открыть его заново.";
    } else if (pdf) {
      message = `Для подтверждения просмотрите все страницы исправленной версии ${v.versionNumber}.`;
      if (total) message += ` Просмотрено ${v.viewedPageNumbers?.length || 0} из ${total}.`;
      if (missing) message += ` Следующий лист — ${missing}.`;
    } else {
      message = supported ? "Откройте исправленное изображение и дождитесь сохранения просмотра."
        : "Скачайте исправленный оригинал и сообщите, когда проверите его.";
    }
    if (status.textContent !== message) status.textContent = message;
    box.querySelector(".ac-confirm-note").disabled = !complete || viewingOnlyArchive();
    box.querySelector(".ac-retry-note-view").hidden = !failed || viewingOnlyArchive();
    const original = box.querySelector(".ac-check-original");
    if (original) original.hidden = complete;
  }
  function updateCorrectionChecks(v) {
    if (v.id !== vid || admin()) return;
    rail?.querySelectorAll(".ac-correction-check").forEach(box => updateCorrectionCheck(box, v));
  }
  function viewingOnlyArchive() {
    if (!comparison) return false;
    const pair = viewHost.querySelector(".ac-compare");
    return pair?.dataset.onlyArchive === "true" || (compactLayout.matches && pair?.dataset.side === "before");
  }
  function noteAction(n, type, label, comparisonDecision = false) {
    const m = current(), v = version();
    if (busy || !m || !v || v.id !== m.currentVersion.id) return;
    const confirm = type === "confirmed", reopen = type === "reopened";
    if (comparisonDecision && (viewingOnlyArchive() || n.status !== "fixed" || n.correctionVersionId !== v.id)) return;
    if (confirm && (admin() || viewingOnlyArchive() || n.status !== "fixed" || n.correctionVersionId !== v.id ||
        !v.pageCount || firstUnseenPage(v, v.pageCount))) return;
    const pid = project.id, stageId = scope, materialId = m.id, versionId = v.id,
      noteId = n.id, expectedRevision = n.revision;
    modal(label, (dialog) => {
      if (confirm) dialog.append(
        el("p", `Замечание №${n.number} · ${displayTitle(m)} · исправленная версия ${v.versionNumber}`),
        el("p", n.body, "ac-note-body"),
        el("p", `Ответ студии: ${n.correctionExplanation}`),
        el("p", "Вы подтверждаете исправление этого замечания. Решение по материалу принимается отдельно."),
      );
      if (reopen) {
        dialog.classList.add("ac-reopen-dialog");
        dialog.append(
          el("p", `Замечание №${n.number} · ${displayTitle(m)} · версия ${v.versionNumber}`),
          el("p", n.body, "ac-note-body"),
          el("p", "Опишите, что ещё нужно исправить. Дизайнер увидит причину. В работу вернётся только это замечание"),
        );
      }
      const text = input("Пояснение", "textarea");
      if (reopen) text.field.required = true;
      if (confirm) text.field.placeholder = "Необязательно";
      const fileState = { attachments: [] };
      const picker = !confirm && !admin() && attachmentPicker(versionId, fileState, () => {}, undefined, true);
      guardPendingDialog(dialog, fileState);
      const errorMessage = el("p", "", "ac-dialog-error");
      errorMessage.setAttribute("role", "alert");
      errorMessage.hidden = true;
      text.field.addEventListener("input", () => {
        if (text.field.value.trim() && text.field.hasAttribute("aria-invalid")) {
          text.field.removeAttribute("aria-invalid");
          errorMessage.hidden = true;
        }
      });
      const reload = button("Открыть актуальное исправление", async () => {
        if (!active || project?.id !== pid || scope !== stageId) {
          dialog.close();
          return;
        }
        await flush();
        dialog.close();
        await loadScope(stageId, { mid: materialId, panel: "notes" });
        rail?.querySelector(`#ac-note-${noteId}`)?.scrollIntoView({ block: "nearest" });
      });
      reload.hidden = true;
      const save = button(reopen ? "Вернуть замечание на доработку" : "Сохранить в истории", async () => {
        if (save.disabled) return;
        if (picker) picker.ready();
        save.disabled = true;
        dialog.inert = fileState.sending = true;
        errorMessage.hidden = true;
        try {
          const currentNote = current()?.notes.find(item => item.id === noteId);
          if (!active || project?.id !== pid || mid !== materialId || vid !== versionId || ((confirm || comparisonDecision) && viewingOnlyArchive()) ||
              current()?.currentVersion.id !== versionId || currentNote?.revision !== expectedRevision) {
            errorMessage.textContent = "Версия или замечание изменились. Откройте актуальное исправление.";
            errorMessage.hidden = false;
            reload.hidden = false;
            return;
          }
          const body = text.field.value.trim() || (confirm ? "Клиент подтвердил исправление." : "");
          if (!body) {
            text.field.setAttribute("aria-invalid", "true");
            errorMessage.textContent = "Напишите пояснение.";
            errorMessage.hidden = false;
            return;
          }
          await hooks.api(`/api/approval-center/notes/${noteId}/events`, "POST",
            { type, body, expectedRevision, versionId, attachments: attachmentRefs(fileState.attachments) });
          if (active && project?.id === pid && scope === stageId && mid === materialId) {
            await flush();
            const refreshed = await loadScope(stageId, { mid: materialId, vid: versionId, panel: "notes" });
            if (type !== "reply" && active && project?.id === pid) {
              try { await hooks.refresh({ versionProjectId: pid }); }
              catch {
                if (active && project?.id === pid) say("Изменения записаны. Обновите страницу для проверки статуса проекта.");
                dialog.close();
                return;
              }
            }
            if (confirm && mid === materialId && vid === versionId &&
                current()?.notes.some(item => item.id === noteId && item.status === "confirmed")) {
              const remaining = current().notes.filter(item => item.status === "fixed" && item.correctionVersionId === versionId).length;
              if (remaining) say(`Исправление подтверждено. Осталось проверить замечаний: ${remaining}.`);
              else if (current().currentVersion.file.review.reopenedNoteId)
                say("Исправление подтверждено. Другое замечание на доработке.");
              else if (canDecide("approved")) {
                if (compactLayout.matches) panel("viewer");
                say("Исправление подтверждено. Нажмите «Согласовать и далее», чтобы подготовить решение по материалу.");
              } else say("Исправление подтверждено.");
            }
            if (reopen && refreshed && mid === materialId && current()?.currentVersion.id === versionId &&
                current().notes.some(item => item.id === noteId && item.status === "reopened"))
              say(`Замечание №${n.number} возвращено на доработку`);
          }
          dialog.close();
        } catch (error) {
          errorMessage.textContent = reopen && (!error.status || error.status >= 500)
            ? `${error.message} Повторите отправку. Текст и файлы сохранены в этом окне.`
            : error.message;
          errorMessage.hidden = false;
          reload.hidden = error.status !== 409;
        } finally {
          dialog.inert = fileState.sending = false;
          save.disabled = !reload.hidden;
        }
      }, reopen ? "primary" : "");
      dialog.append(text.wrap);
      if (picker) dialog.append(picker.box);
      dialog.append(save, errorMessage, reload);
    });
  }
  function noteCard(n) {
    const m = current(), v = version(), archived = v.id !== m.currentVersion.id;
    const corrected = m.versions.find(item => item.id === n.correctionVersionId);
    const card = el("article", undefined, "ac-note ac-feedback-card");
    card.id = `ac-note-${n.id}`;
    card.tabIndex = -1;
    const heading = el("div", undefined, "ac-note-heading");
    const state = el("span", labels[n.status], "ac-note-state");
    state.dataset.status = n.status;
    heading.append(el("strong", `Замечание клиента №${n.number}`), state);
    card.append(heading, el("p", n.body, "ac-note-body"),
      el("small", `${n.authorName} · ${date(n.createdAt)}`));
    showAttachments(card, n.attachments);
    if (corrected) {
      card.append(el("small", `Исходная отметка: лист ${n.page} · версия ${n.versionNumber}`),
        button(admin() ? `Открыть исправленную версию ${corrected.versionNumber}` : `Проверить исправление · версия ${corrected.versionNumber}`, () => checkCorrection(m, corrected), "ac-check-fix"),
        button(`Исходное замечание · версия ${n.versionNumber}`, () => focusNote(m, n), "ac-locate-note"));
    } else {
      card.append(button(`Показать на листе ${n.page} · v${n.versionNumber}`, () => focusNote(m, n), "ac-locate-note"));
    }
    const lastReply = n.history.filter((e) => e.type !== "open" || e.body !== n.body).at(-1);
    if (corrected) {
      const fix = el("div", undefined, "ac-note-reply");
      fix.append(el("strong", `Исправление студии · версия ${corrected.versionNumber}`), el("p", n.correctionExplanation));
      card.append(fix);
    }
    if (lastReply && !(corrected && lastReply.type === "fixed" && lastReply.versionId === corrected.id)) {
      const reply = el("div", undefined, "ac-note-reply");
      const author = lastReply.actorRole === "admin" ? "Ответ студии" : "Ответ клиента";
      reply.append(el("strong", lastReply.versionNumber ? `${author} · версия ${lastReply.versionNumber}` : author),
        el("p", lastReply.body));
      showAttachments(reply, lastReply.attachments);
      card.append(reply);
    }
    const history = el("details");
    history.append(el("summary", "История замечания"));
    for (const e of n.history) {
      history.append(
        el(
          "p",
          `${date(e.createdAt)} · ${e.actorName} · ${window.ITDReview.eventName("annotation_" + e.type)}${e.versionNumber ? " · " + historyVersion(m, e) : ""}\n${e.body}`,
        ),
      );
      showAttachments(history, e.attachments);
    }
    if (archived) {
      card.append(history);
      return card;
    }
    const controls = el("div", undefined, "ac-note-actions");
    if (!admin() && n.status === "fixed" && corrected?.id === v.id) {
      const box = el("div", undefined, "ac-correction-check");
      const progress = el("p", "", "ac-correction-progress");
      progress.setAttribute("role", "status");
      box.append(progress);
      if (!window.ITDViewer.supported(v.file)) {
        const original = el("div", undefined, "ac-check-original");
        const download = el("a", "Скачать исправленный оригинал");
        download.href = `/api/files/${v.file.id}/download`;
        download.download = v.file.name;
        original.append(download, button("Я проверил скачанный оригинал", async () => {
          await recordView(v, 1, true);
          updateCorrectionChecks(v);
        }));
        box.append(original);
      }
      box.append(button("Повторить сохранение", () => viewer?.retryViews(), "ac-retry-note-view"),
        button("Подтвердить исправление", () => noteAction(n, "confirmed", "Подтвердить исправление"), "primary ac-confirm-note"));
      updateCorrectionCheck(box, v);
      card.append(box);
    } else if (!admin() && n.status === "fixed") {
      card.append(el("p", "Для подтверждения нужен ответ студии об исправлении в актуальной версии."));
    }
    const actions = admin()
      ? [
          ["reply", "Ответить"],
          ...(["open", "reopened"].includes(n.status) ? [["fixed", "Отметить исправленным"]] : []),
        ]
      : [
          ["reply", "Дополнить"],
          ...(n.status !== "open" ? [["open", "Оставить открытым"]] : []),
          ...(n.status !== "reopened" ? [["reopened", "Повторная доработка"]] : []),
        ];
    for (const [type, label] of actions)
      controls.append(button(label, () => noteAction(n, type, label)));
    card.append(controls, history);
    return card;
  }
  function showNoteQueue(initialStatus = "active") {
    if (busy || !active) return;
    modal("Очередь замечаний", (dialog) => {
      dialog.classList.add("ac-notes-queue");
      let status = initialStatus,
        materialId = 0;
      const rows = el("div", undefined, "ac-queue-results");
      const render = () => {
        rows.replaceChildren();
        for (const m of data.materials) {
          if (materialId && m.id !== materialId) continue;
          const { drafts, comments, markers } = feedbackFor(m, m.currentVersion);
          if (!status || status === "draft" || status === "active") {
            for (const n of drafts) {
              const card = draftNoteCard(n, () => {
                dialog.close();
                return focusNote(m, n, n.index === undefined ? "ac-draft-general" : `ac-draft-mark-${n.index}`);
              });
              card.prepend(el("h3", `${displayTitle(m)} · v${n.versionNumber}`));
              rows.append(card);
            }
          }
          for (const c of comments) {
            const activeReturn = (c.type || "changes_requested") === "changes_requested" && c.versionId === m.currentVersion.id &&
              m.currentVersion.status === "changes_requested";
            if (status && !(status === "active" && activeReturn)) continue;
            const card = generalNote(c);
            card.prepend(el("h3", displayTitle(m)));
            card.append(button("Открыть замечание", () => {
              dialog.close();
              return focusNote(m, c, `ac-return-${c.id}`);
            }));
            rows.append(card);
          }
          for (const n of markers) {
            if (
              status === "active"
                ? n.status === "confirmed"
                : status && n.status !== status
            )
              continue;
            const card = el("article", undefined, "ac-note");
            card.append(
              el("h3", `${displayTitle(m)} · v${n.versionNumber}`),
              el("strong", `Отметка ${n.number} · стр. ${n.page}`),
              el("p", n.body),
              el(
                "small",
                `${labels[n.status]} · ${n.authorName} · ${date(n.createdAt)}`,
              ),
              button("Открыть замечание", () => {
                dialog.close();
                return focusNote(m, n, `ac-note-${n.id}`);
              }),
            );
            showAttachments(card, n.attachments);
            rows.append(card);
          }
        }
        if (!rows.children.length)
          rows.append(el("p", "В этой выборке замечаний нет."));
      };
      dialog.append(
        el(
          "p",
          `${project.title} / ${project.stages.find((s) => s.id === scope)?.title || "Без этапа"}. Проект и этап выбираются в кабинете.`,
        ),
        select(
          "Материал в очереди",
          [
            [0, "Все материалы"],
            ...data.materials.map((m) => [m.id, displayTitle(m)]),
          ],
          0,
          (v) => {
            materialId = +v;
            render();
          },
        ),
        select(
          "Статус в очереди",
          [
            ["active", "Требуют действий"],
            ["", "Все статусы"],
            ...(!admin() ? [["draft", "Черновики"]] : []),
            ...["open", "fixed", "confirmed", "reopened"].map((s) => [
              s,
              labels[s],
            ]),
          ],
          status,
          (v) => {
            status = v;
            render();
          },
        ),
        rows,
      );
      render();
    });
  }
  async function focusNote(m, n, cardId) {
    if (busy || !active || !data?.materials.includes(m) || !m.versions.some(v => v.id === n.versionId)) return;
    const target = cardId ? "notes" : "viewer";
    const opening = current() !== m || vid !== n.versionId || comparison
      ? showMaterial(m.id, n.versionId, { panel: target }) : null;
    if (!opening) panel(target);
    const seq = openSeq, preview = viewer;
    const displayed = () => !busy && active && current() === m && vid === n.versionId &&
      openSeq === seq && viewer === preview && root.dataset.mobile === target && !root.hasAttribute("data-opening-stage");
    if (opening) await opening;
    if (!displayed()) return;
    if (n.page) await preview?.focusMarker(n);
    if (!cardId || !displayed()) return;
    const filter = rail.querySelector(".ac-notes select");
    if (!rail.querySelector(`#${cardId}`) && filter?.value) {
      filter.value = "";
      filter.dispatchEvent(new Event("change"));
    }
    rail.querySelector(".ac-feedback-card.is-focused")?.classList.remove("is-focused");
    const card = rail.querySelector(`#${cardId}`);
    card?.classList.add("is-focused");
    card?.focus({ preventScroll: true });
    card?.scrollIntoView({ block: "nearest" });
  }
  function appendViewFeedback() {
    const v = version();
    if (!v || admin() || !viewer || viewingOnlyArchive()) return;
    const failed = viewer.failedPages;
    const missing = !comparison && canDecide("approved") && missingPage(v);
    if (!failed.length && confirmationError !== v.id && !missing) return;
    const box = el("div", undefined, "ac-view-feedback");
    box.setAttribute("role", "status");
    if (failed.length || confirmationError === v.id) {
      const text = failed.length
        ? `Не удалось сохранить просмотр. Страницы: ${failed.join(", ")}.`
        : "Не удалось сохранить подтверждение просмотра.";
      box.append(el("strong", text), button("Повторить сохранение просмотра", () =>
        failed.length ? viewer.retryViews() : decide("approved"),
      ));
    } else {
      const count = v.pageCount || viewer.pageCount;
      box.append(
        el("strong", `Версия ${v.versionNumber}. Просмотрено ${v.viewedPages} из ${count}. Осталось ${count - v.viewedPages}. Откройте лист ${missing}.`),
        button("Открыть непросмотренную страницу", () => viewer.go(missing)),
      );
    }
    footer.append(box);
  }
  function updateFooter() {
    if (!footer || !data) return;
    root.querySelector(".ac-head").inert = !!busy;
    listHost.parentElement.inert = !!busy;
    // The page itself must stay visible to the viewer's server-backed read check.
    for (const controls of viewHost.querySelectorAll(".ac-view-heading, .ac-view-tools, .ac-compare-tools"))
      controls.inert = !!busy;
    rail.inert = !!busy;
    renderSummary();
    footer.replaceChildren();
    appendViewFeedback();
    const state = el("div", undefined, "ac-save");
    const reviewSaveFailed = confirmationError !== null && confirmationError === vid;
    state.dataset.state = saveError || reviewSaveFailed
      ? "error"
      : !busy && dirty === saved
        ? "saved"
        : "saving";
    if (!admin() && !saveError) {
      saveStatus.textContent = reviewSaveFailed ? "Решение не сохранено"
        : state.dataset.state === "saving" ? "Сохраняем" : "Сохранено";
    }
    state.append(saveStatus);
    const composerStatus = document.querySelector(".ac-composer-dialog[open] .ac-composer-status");
    if (composerStatus) {
      const missing = !!composerStatus.closest("dialog").querySelector('textarea[aria-invalid="true"]');
      const message = missing ? "Для файла нужен текст отметки" : saveError ? "Не удалось сохранить" : state.dataset.state === "saving" ? "Сохраняем" : "Черновик сохранён";
      if (composerStatus.textContent !== message) composerStatus.textContent = message;
      const retry = composerStatus.parentElement.querySelector(".ac-composer-retry");
      composerStatus.parentElement.querySelector(".primary").disabled = missing;
      retry.hidden = missing || !saveError;
      retry.disabled = !!busy;
      retry.textContent = saveError?.status === 409 ? "Разобрать конфликт" : "Повторить сохранение";
      composerStatus.dataset.state = missing ? "error" : state.dataset.state;
    }
    if (!admin())
      state.append(
        el(
          "small",
          saveError ? saveError.message : "Решения сохраняются автоматически",
        ),
      );
    footer.append(state);
    if (saveError) {
      const retry = button(
          saveError.status === 409
            ? "Разобрать конфликт"
            : "Повторить сохранение",
          saveError.status === 409
            ? recoverDraft
            : () => {
                say("");
                return withSaveLock(finishSave);
              },
      );
      retry.disabled = !!busy;
      footer.append(retry);
    }
    const m = current(), v = version();
    if (!m || !v) return;
    const feedback = feedbackFor(m, v);
    const hasNewRemarks = canDecide() && feedback.drafts.some(n => n.versionId === vid);
    const continueWithoutDecision = !admin() && feedback.openReturn && !hasNewRemarks && !data.conflicts.includes(mid);
    const link = viewHost.querySelector(".ac-remarks-link");
    if (link) {
      link.dataset.openNotes = `Замечания · ${feedback.count}`;
      syncNotesButton(link);
    }
    const actions = el("div", undefined, "ac-actions");
    if (pinRequest) actions.append(button("Отменить отметку", () => {
      const { index } = pinRequest;
      cancelPin();
      compose(index === -1 ? undefined : index);
    }));
    else if (comparison) {
      actions.classList.add("ac-compare-actions");
      actions.append(button("Замечания и история", () => panel("notes"), "ac-compare-notes"));
    }
    else if (canDecide("approved") || continueWithoutDecision) {
      actions.classList.add("ac-decisions");
      if (!continueWithoutDecision) {
        const later = button("Позже", nextUndecided, "ac-later");
        later.disabled = busy;
        actions.append(later);
      }
      if (canDecide() && !hasNewRemarks) {
        const revise = button("Нужны правки", () => compose());
        revise.disabled = busy;
        actions.append(revise);
      }
      let primary;
      if (hasNewRemarks) {
        primary = button("Готово и далее", () => decide("changes_requested"), "primary ac-approve ac-revise-next");
      } else if (continueWithoutDecision) {
        primary = button("Далее без решения", () => withSaveLock(() => {
          rememberAdvance(null);
          return finishSave();
        }), "primary ac-approve ac-next-without-decision");
      } else {
        primary = button("Согласовать и далее", () => decide("approved"), "primary ac-approve");
        primary.title = "Подтвердить просмотр всех страниц и сохранить черновое решение";
        primary.disabled = window.ITDViewer.supported(v.file) && !viewer?.dimensions;
      }
      primary.setAttribute("aria-label", primary.textContent);
      if (busy) primary.disabled = true;
      actions.append(primary);
    } else {
      actions.append(
        el(
          "span",
          vid !== m.currentVersion.id ? "Архивная версия" : admin() ? materialStatus(m) : labels[v.status],
        ),
      );
      if (admin()) actions.append(
        notesButton(v.status === "changes_requested" || m.notes.length || m.returnComments?.length
          ? "Открыть замечания" : "Работа с материалом"),
      );
    }
    if (comparison && !admin()) {
      const selectedNote = viewHost.querySelector(".ac-compare-context")?.dataset.note;
      const n = m.notes.find(note => note.id === Number(selectedNote));
      if (n?.status === "fixed" && n.correctionVersionId === v.id && vid === m.currentVersion.id) {
        if (viewingOnlyArchive()) actions.append(button(`Открыть актуальную v${v.versionNumber}`,
          () => viewHost.querySelector(compactLayout.matches ? '.ac-compare-tab[data-side="after"]' : ".ac-compare-mode").click()));
        else {
          const missing = firstUnseenPage(v, v.pageCount || viewer?.pageCount || 1);
          const caption = el("div", undefined, "ac-correction-caption");
          caption.append(el("small", `Подтверждается исправление замечания в версии ${v.versionNumber}. Согласование материала выполняется отдельно.`));
          if (missing) caption.append(button(`Открыть лист ${missing} · v${v.versionNumber}`, () => viewer.go(missing)));
          actions.prepend(caption);
          const confirm = button(`Подтвердить исправление в v${v.versionNumber}`,
            () => noteAction(n, "confirmed", "Подтвердить исправление", true), "primary ac-compare-confirm");
          confirm.disabled = !v.pageCount || !!missing || !!viewer?.displayError;
          actions.append(button("Правка не выполнена", () => noteAction(n, "reopened", "Правка не выполнена", true),
            "ac-compare-reopen"), confirm);
        }
      }
    }
    footer.append(actions);
  }
  async function submit() {
    if (busy || !active) return;
    const generation = epoch, seq = openSeq;
    if (!operation) await flush();
    if (busy || !active || generation !== epoch || seq !== openSeq) return;
    const entries = data.draft.entries.filter((e) => e.decision);
    const submitted = data, client = hooks.getUser(), projectId = project.id, stage = scope;
    const submitUrl = route(stage) + "/submit";
    const sameScope = () => active && hooks.getUser() === client && project?.id === projectId && scope === stage;
    const a = entries.filter((e) => e.decision === "approved").length,
      c = entries.length - a;
    modal("К отправке", (d) => {
      d.classList.add("ac-package-dialog");
      d.querySelector("h2").textContent = "Проверьте решения";
      d.addEventListener("close", () => window.ITDApprovalThumbnails.clear(d), { once:true });
      let needsReview = false;
      d.addEventListener("cancel", (event) => { if (d.inert) event.preventDefault(); });
      const context = el("div", undefined, "ac-package-context");
      context.append(el("span", "Черновик", "ac-draft-label"),
        el("strong", project.title + " · " + (project.stages.find(s => s.id === stage)?.title || "Без этапа")));
      d.append(context);
      const groups = el("div", undefined, "ac-package-groups");
      const facts = el("aside", undefined, "ac-package-facts");
      const attachmentCount = entries.reduce((sum, item) => sum + (item.attachments?.length || 0) +
        item.markers.reduce((count, mark) => count + (mark.attachments?.length || 0), 0), 0);
      const pendingCount = data.materials.filter(needsDecision).length;
      const stats = el("div", undefined, "ac-package-stats");
      for (const [label, count] of [["К согласованию", a], ["На доработку", c]]) {
        const stat = el("span", label + " · ");
        stat.append(el("strong", String(count)));
        if (stats.childElementCount) stats.append(" ");
        stats.append(stat);
      }
      facts.append(el("h3", "Состав пакета"), el("p", "Получатель · Студия ITD"),
        stats,
        el("p", `Материалов · ${entries.length}   Вложений · ${attachmentCount}`),
        el("p", `Остаются без решения · ${pendingCount}`), el("small", "Приёмка этапа выполняется отдельно."));
      const lists = new Map();
      if (!entries.length) {
        groups.append(el("p", "Подготовленных решений пока нет."));
        d.append(groups, facts);
        return;
      }
      for (const [decision, label, count] of [["changes_requested", "Нужны правки", c], ["approved", "К согласованию", a]]) {
        if (!count) continue;
        const group = disclosure(`${label} · ${count}`, "ac-package-section");
        group.dataset.decision = decision;
        group.open = decision === "changes_requested" || !compactLayout.matches || !c;
        const list = el("div", undefined, "ac-package-list");
        group.append(list);
        groups.append(group);
        lists.set(decision, list);
      }
      d.append(groups, facts);
      for (const e of entries) {
        const m = data.materials.find((x) => x.id === e.materialId);
        const firstNumber = firstDraftMarkerNumber(m, e.versionId);
        const row = el("article"),
          copy = el("div");
        const v = m?.versions.find((v) => v.id === e.versionId);
        if (v) row.append(window.ITDApprovalThumbnails.mount(v.file));
        copy.append(
          el(
            "strong",
            m
              ? `${displayTitle(m)} · v${v?.versionNumber || "?"}`
              : `Материал №${e.materialId}`,
          ),
          el(
            "p",
            draftLabels[e.decision],
          ),
        );
        if (data.conflicts.includes(e.materialId))
          copy.append(
            el("p", m?.currentVersion.id === e.versionId
              ? "Проверьте замечания и решение по этой версии."
              : "Версия изменилась. Проверьте материал.", "ac-warning"),
          );
        const general = generalDraftText(e);
        if (general) copy.append(el("p", general));
        showAttachments(copy, e.attachments);
        for (const [i, n] of e.markers.entries()) {
          copy.append(
            el("small", `Отметка ${firstNumber + i} · стр. ${n.page} · ${n.body}`),
          );
          showAttachments(copy, n.attachments);
        }
        row.append(
          copy,
          button("Изменить", async () => {
            d.close();
            if (needsReview) await loadScope(scope, { mid: e.materialId, panel: "notes" });
            else if (m) await showMaterial(m.id, undefined, data.conflicts.includes(m.id) ? { panel: "notes" } : undefined);
            else recoverDraft();
          }),
          button("Убрать из пакета", async () => {
            removeDecision(e.materialId);
            d.close();
            await submit();
          }),
        );
        lists.get(e.decision).append(row);
      }
      const send = button(
        `Отправить ${entries.length} ${decisionForms[plurals.select(entries.length)]}`,
        async () => {
          if (submittingDraft || needsReview) return;
          if (!sameScope() || data !== submitted) throw Error("Список изменился. Откройте сводку заново.");
          submittingDraft = submitted;
          send.disabled = true;
          d.inert = true;
          try {
            if (!operation || operation.expectedRevision !== data.draft.revision) {
              await flush();
              if (!sameScope() || data !== submitted) throw Error("Список изменился. Откройте сводку заново.");
              operation = {
                operationId: newOperationId(),
                expectedRevision: data.draft.revision,
                confirm: true,
                decisionsOnly: true,
              };
            }
            const result = await hooks.api(
              submitUrl,
              "POST",
              operation,
            );
            d.close();
            if (!sameScope()) return;
            // The server advanced the draft revision on submission. Read its receipt state
            // directly before allowing the viewer to save any more position changes.
            const target = captureView() || { mid };
            const receipt = `Пакет принят. Ведомость №${result.packageId}, раунд ${result.roundNumber}.`;
            const readDecisions = async () => {
              if (!sameScope()) return;
              let updated = false;
              try { updated = await loadScope(stage, target); } catch { /* The receipt is already confirmed. */ }
              if (!sameScope()) return;
              if (updated) { say(receipt); return true; }
              root.querySelector(".ac-work").hidden = true;
              packageButton.disabled = true;
              say(receipt + " Не удалось обновить список. ");
              notice.append(button("Обновить решения", readDecisions));
              return false;
            };
            const updated = await readDecisions();
            if (hooks.getUser() !== client) return;
            try { await hooks.refresh({ versionProjectId: projectId }); }
            catch { if (updated && sameScope()) say(receipt + " Обновите страницу, чтобы перечитать данные проекта."); }
          } catch (error) {
            if (!sameScope()) return;
            if (operation && (!error.status || error.status >= 500))
              throw Error("Подтверждение не получено. Повторите отправку, чтобы узнать результат этого пакета.");
            if (error.status) operation = null;
            if (error.status === 409 && !saveError) {
              needsReview = true;
              throw Error(error.message + " Нажмите «Изменить», чтобы открыть актуальные замечания.");
            }
            throw error;
          } finally {
            if (submittingDraft === submitted) submittingDraft = null;
            d.inert = false;
            send.disabled = needsReview;
          }
        },
        "primary",
      );
      const actions = el("footer", undefined, "ac-package-actions");
      send.classList.add("ac-package-send");
      actions.append(button("Продолжить просмотр", () => d.close()), send);
      d.append(actions);
    });
  }
  function showStage() {
    if (busy) return;
    modal("Отдельное согласование этапа", (d) => {
      const state = data.stage, stageRoute = route(), operationId = newOperationId();
      d.append(
        el(
          "p",
          state.approved
            ? "Этап уже согласован или завершён."
            : "Согласование файлов само по себе не завершает этап.",
        ),
      );
      for (const b of state.blockers) d.append(el("p", b));
      if (!admin() && !state.approved && !state.blockers.length && (!current() || vid === current().currentVersion.id)) {
        const accept = button("Подтверждаю согласование этапа", async () => {
          if (accept.disabled) return;
          accept.disabled = true;
          try {
            await hooks.api(stageRoute + "/approve-stage", "POST", {
              operationId, token: state.token, confirm: true,
            });
            d.close();
            await hooks.refresh();
          } finally {
            accept.disabled = false;
          }
        }, "primary");
        d.append(accept);
      }
    });
  }
  function showPackages() {
    modal("Раунды и ведомости", (d) => {
      if (!data.packages.length)
        d.append(el("p", "Пакеты ещё не отправлялись."));
      for (const p of data.packages)
        d.append(
          button(
            `Раунд ${p.roundNumber} · Ведомость №${p.id} · ${date(p.createdAt)}`,
            () => {
              d.close();
              return showPackage(p.id);
            },
          ),
        );
    });
  }
  async function showPackage(id) {
    const generation = epoch;
    const p = await hooks.api(`/api/approval-center/packages/${id}`);
    if (!active || generation !== epoch) return;
    modal(`Ведомость №${id} · раунд ${p.roundNumber}`, (d) => {
      let content = d;
      if (admin()) {
        d.classList.add("ac-received-dialog");
        d.querySelector("h2").textContent = "Получен пакет · " + p.actorName;
        content = el("div", undefined, "ac-received-body");
        d.append(content);
      }
      content.append(
        el(
          "p",
          [p.projectTitle, p.stageTitle, !admin() && p.actorName, date(p.createdAt)].filter(Boolean).join(" · "),
        ),
      );
      const download = el("a", "Скачать ведомость в PDF");
      download.href = `/api/approval-center/packages/${id}/pdf`;
      download.download = `Ведомость-${id}.pdf`;
      const notice = el("p", "", "ac-dialog-error");
      notice.setAttribute("role", "status");
      download.onclick = async event => {
        if (event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        try {
          const response = await fetch(download.href, { cache: "no-store" });
          if (!response.ok) throw Error();
          const url = URL.createObjectURL(await response.blob());
          const link = el("a");
          link.href = url;
          link.download = download.download;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          notice.textContent = "";
        } catch {
          notice.textContent = "Не удалось получить PDF. Нажмите «Скачать ведомость в PDF» ещё раз. Решения сохранены.";
        }
      };
      content.append(download, notice);
      if (admin()) {
        receivedPackage(d, content, p);
        return;
      }
      for (const m of p.materials) {
        const row = el("article", undefined, "ac-note");
        row.append(
          button(`${m.title} · v${m.versionNumber}`, async () => {
            d.close();
            await showMaterial(m.materialId, m.versionId);
          }),
          el(
            "p",
            `${labels[m.decision] || "Без решения в этом пакете"} · ${m.comment}`,
          ),
        );
        showAttachments(row, m.attachments);
        for (const [i, n] of m.markers.entries()) {
          row.append(
            button(
              `Маркер ${n.number || i + 1} · стр. ${n.page}: ${n.body}`,
              () => {
                d.close();
                return focusNote(data.materials.find(item => item.id === m.materialId), { ...n, versionId: m.versionId });
              },
            ),
          );
          showAttachments(row, n.attachments);
        }
        d.append(row);
      }
      d.append(
        el("p", "Исторический снимок. Не является электронной подписью."),
      );
    });
  }
  function receivedPackage(dialog, content, packet) {
    const decisions = packet.materials.filter(item => item.decision);
    const returns = decisions.filter(item => item.decision === "changes_requested");
    const tabs = el("div", undefined, "ac-received-tabs");
    const selector = el("div");
    const layout = el("div", undefined, "ac-received-layout");
    const doc = el("section", undefined, "ac-received-document");
    const notes = el("section", undefined, "ac-received-notes");
    const viewSwitch = el("div", undefined, "ac-received-view-switch");
    const display = pane => {
      layout.dataset.pane = pane;
      for (const control of viewSwitch.children) control.setAttribute("aria-pressed", String(control.dataset.pane === pane));
    };
    for (const [pane, label] of [["notes", "Замечание"], ["document", "Чертёж"]]) {
      const control = button(label, () => display(pane));
      control.dataset.pane = pane;
      viewSwitch.append(control);
    }
    layout.append(doc, notes);
    content.append(el("p", `Решений получено · ${decisions.length} из ${packet.materials.length}`), tabs, selector, viewSwitch, layout);
    const footer = el("div", undefined, "ac-received-footer");
    dialog.append(footer);
    let preview, upload;
    function placeUpload() {
      if (!upload) return;
      if (compactLayout.matches) footer.append(upload);
      else notes.querySelector("h3").after(upload);
    }
    compactLayout.addEventListener("change", placeUpload);
    dialog.addEventListener("close", () => {
      compactLayout.removeEventListener("change", placeUpload);
      preview?.dispose();
    }, {once:true});
    function show(item) {
      preview?.dispose();
      preview = null;
      upload = null;
      footer.replaceChildren();
      doc.replaceChildren();
      notes.replaceChildren();
      const material = data.materials.find(m => m.id === item.materialId);
      const source = material?.versions.find(v => v.id === item.versionId);
      doc.append(el("h3", item.title), el("p", `Версия ${item.versionNumber} · ${labels[item.decision]}`));
      if (source) {
        const host = el("div", undefined, "ac-media-host");
        doc.append(host);
        preview = window.ITDApprovalViewer.mount(host, source, {
          markers: item.markers || [],
          position: { page: item.markers?.[0]?.page || 1 },
          onMarker: mark => {
            const card = notes.querySelectorAll(".ac-note")[mark.index];
            if (!card) return;
            display("notes");
            card.focus({ preventScroll: true });
            card.scrollIntoView({ block: "nearest" });
          },
          onRetry: () => show(item),
        });
      } else doc.append(el("p", "Исходный файл недоступен в этом этапе."));
      notes.append(el("h3", item.decision === "changes_requested" ? "Замечания клиента" : "Решение клиента"));
      if (item.decision === "changes_requested" && material?.currentVersion.id === item.versionId) {
        upload = button(`Загрузить исправление · v${item.versionNumber + 1}`, async () => {
          dialog.close();
          if (await showMaterial(material.id, source.id) && current() === material && vid === material.currentVersion.id) uploadVersion();
        }, "primary ac-received-upload");
        placeUpload();
      }
      if (item.comment) {
        notes.append(el("strong", "Общее замечание"), el("p", item.comment, "ac-note-body"));
        showAttachments(notes, item.attachments);
      }
      for (const [index, mark] of item.markers.entries()) {
        const card = el("article", undefined, "ac-note");
        card.tabIndex = -1;
        card.append(el("strong", `Метка ${mark.number || index + 1} · Лист ${mark.page} · v${item.versionNumber}`),
          el("p", mark.body, "ac-note-body"));
        showAttachments(card, mark.attachments);
        if (preview) card.append(button("Показать на листе", () => { display("document"); return preview.focusMarker(mark); }));
        notes.append(card);
      }
      if (item.decision === "approved") notes.append(el("p", "Клиент согласовал эту версию."));
      if (source) notes.append(button("Открыть замечания и историю", async () => {
        dialog.close();
        await showMaterial(material.id, source.id, {panel:"notes"});
      }));
      display(item.decision === "changes_requested" ? "notes" : "document");
    }
    function setGroup(key) {
      const items = decisions.filter(item => item.decision === key);
      for (const tab of tabs.children) tab.setAttribute("aria-pressed", String(tab.dataset.key === key));
      selector.replaceChildren();
      if (!items.length) return;
      selector.append(select("Материал в пакете", items.map(item => [item.materialId, item.title]),
        items[0].materialId, id => show(items.find(item => item.materialId === +id))));
      show(items[0]);
    }
    for (const [key,label,count] of [["changes_requested","На доработку",returns.length],["approved","Согласовано",decisions.length-returns.length]]) {
      const tab = button(`${label} · ${count}`, () => setGroup(key));
      tab.dataset.key = key;
      tab.disabled = !count;
      tabs.append(tab);
    }
    setGroup(returns.length ? "changes_requested" : "approved");
  }
  function resetOverlay(pair) {
    pair.classList.remove("ac-slider");
    delete pair.dataset.onlyArchive;
    pair.lastElementChild.style.clipPath = "";
  }
  async function compare(noteId) {
    const m = current(),
      v = version(),
      fixes = m.notes.filter(n => n.correctionVersionId === v.id);
    let selected = fixes.find(n => n.id === noteId) || fixes.find(n => n.status === "fixed") || fixes[0];
    let previous = selected ? m.versions.find(x => x.id === selected.versionId) :
      m.versions.filter(x => x.versionNumber < v.versionNumber).at(-1);
    if (!previous) throw Error("Выберите версию, у которой есть предыдущая");
    root.querySelector(".ac-intro h2").textContent = "Проверка исправления";
    stopPreview();
    panel("viewer");
    viewHost.replaceChildren();
    const tools = el("div", undefined, "ac-compare-tools"),
      pair = el("div", undefined, "ac-compare"),
      left = el("div", undefined, "ac-compare-side"),
      right = el("div", undefined, "ac-compare-side");
    pair.dataset.side = "after";
    left.append(el("h3", `Было · v${previous.versionNumber}`), el("small", "Архив · Только просмотр"));
    right.append(el("h3", `Стало · v${v.versionNumber}`), el("small", v.id === m.currentVersion.id ? "Актуальная версия" : "Архив · Только просмотр"));
    const lh = el("div", undefined, "ac-media-host"),
      rh = el("div", undefined, "ac-media-host");
    left.append(lh);
    right.append(rh);
    pair.append(left, right);
    viewHost.append(tools, pair);
    const warning = el("p");
    viewHost.append(warning);
    let sync = !selected,
      syncing = false;
    const syncPos = (target, pos) => {
      if (sync && !syncing && target) {
        syncing = true;
        target.setZoom(pos.zoom);
        target.viewport.scrollTo(pos.scrollX, pos.scrollY);
        if (
          previous.file.contentType === "application/pdf" &&
          v.file.contentType === "application/pdf" && viewer?.pageCount === comparison?.pageCount
        )
          target.go(pos.page);
        syncing = false;
      }
    };
    viewer = window.ITDApprovalViewer.mount(rh, v, {
      comparisonSide: "Стало",
      onRetry: () => compare(selected?.id),
      markers: m.notes.filter((n) => n.versionId === v.id),
      onPosition: (p) => syncPos(comparison, p),
      showProgress: !admin(),
      onDisplay: () => {
        if (!active || v.id !== vid) return;
        updateFooter();
        updateCorrectionChecks(v);
      },
      onPage: (p) => {
        if (viewer !== rightPreview || v.id !== m.currentVersion.id || viewingOnlyArchive()) return false;
        return recordView(v, p);
      },
      onMarker: (n) => focusNote(m, n, `ac-note-${n.id}`),
    });
    const syncControl = el("label", undefined, "ac-sync-control"), syncLabel = el("span"), syncCheck = el("input");
    syncCheck.type = "checkbox";
    syncCheck.checked = sync;
    syncLabel.textContent = "Связать масштаб и прокрутку";
    syncControl.append(syncCheck, syncLabel);
    syncCheck.onchange = () => { sync = syncCheck.checked; };
    const settings = disclosure("", "ac-compare-settings");
    const trigger = settings.querySelector("summary");
    trigger.setAttribute("aria-label", "Настройки сравнения");
    trigger.append(window.ITDUI.icon("settings"));
    settings.open = !compactLayout.matches;
    settings.append(syncControl);
    tools.append(
      button("К материалу", () => showMaterial(mid, vid)), el("h3", displayTitle(m), "ac-compare-heading"), settings,
      button("Рядом", () => {
        resetOverlay(pair);
        updateCorrectionChecks(v);
        updateFooter();
      }, "ac-compare-mode"),
    );
    for (const [side, label] of [["before", `Было · v${previous.versionNumber}`], ["after", `Стало · v${v.versionNumber}`]]) {
      const toggle = button(label, () => {
        pair.dataset.side = side;
        resetOverlay(pair);
        for (const tab of tools.querySelectorAll(".ac-compare-tab")) tab.setAttribute("aria-pressed", String(tab.dataset.side === side));
        updateCorrectionChecks(v);
        updateFooter();
      }, "ac-compare-tab");
      toggle.dataset.side = side;
      toggle.setAttribute("aria-pressed", String(side === "after"));
      tools.append(toggle);
    }
    const rightPreview = viewer;
    let mountedVersion, sliderControl;
    async function showSource(note, retry = false) {
      if (viewer !== rightPreview) return;
      selected = note;
      if (note) {
        previous = m.versions.find(x => x.id === note.versionId);
        sync = syncCheck.checked = false;
      }
      if (retry || mountedVersion !== previous.id) {
        mountedVersion = previous.id;
        comparison?.dispose();
        const title = `Было · v${previous.versionNumber}`;
        left.querySelector("h3").textContent = title;
        tools.querySelector('[data-side="before"]').textContent = title;
        resetOverlay(pair);
        sliderControl?.remove();
        sliderControl = null;
        comparison = window.ITDApprovalViewer.mount(lh, previous, {
          comparisonSide: "Было",
          onRetry: () => showSource(selected, true),
          position: { page: note?.page || 1 },
          markers: m.notes.filter(n => n.versionId === previous.id),
          onMarker: n => focusNote(m, n, `ac-note-${n.id}`),
          onPosition: p => syncPos(viewer, p),
        });
      }
      const source = comparison;
      await Promise.all([source.ready, rightPreview.ready]);
      if (source !== comparison || viewer !== rightPreview || note !== selected) return;
      if (note) await source.focusMarker(note);
      if (source !== comparison || viewer !== rightPreview || note !== selected) return;
      updateComparisonTools();
      renderRail();
      updateFooter();
    }
    if (fixes.length) {
      const info = el("section", undefined, "ac-compare-context");
      const originalNote = el("article"), reply = el("article");
      function selectNote(id) {
        const n = fixes.find(note => note.id === Number(id));
        info.dataset.note = n.id;
        const source = disclosure(`Замечание №${n.number} · лист ${n.page} · v${n.versionNumber}`, "ac-compare-original");
        source.open = !compactLayout.matches;
        originalNote.replaceChildren(source);
        source.append(el("p", n.body), button(`Показать на листе ${n.page} · v${n.versionNumber}`, () => {
          if (compactLayout.matches) tools.querySelector('[data-side="before"]').click();
          return comparison?.focusMarker(n);
        }, "ac-compare-source-link"));
        if (n.attachments?.length) {
          const files = disclosure(`Вложения · ${n.attachments.length}`, "ac-compare-files");
          showAttachments(files, n.attachments);
          source.append(files);
        }
        reply.replaceChildren(el("strong", `Ответ дизайнера к v${v.versionNumber}`), el("p", n.correctionExplanation));
        updateFooter();
        return showSource(n);
      }
      if (fixes.length > 1) {
        const picker = select("Проверяемое замечание",
          fixes.map(n => [n.id, `Замечание №${n.number} · лист ${n.page} · v${n.versionNumber}`]), selected.id, selectNote).querySelector("select");
        picker.className = "ac-compare-picker";
        settings.after(picker);
      }
      info.append(originalNote, reply);
      viewHost.append(info);
      await selectNote(selected.id);
    } else await showSource();
    function updateComparisonTools() {
      warning.textContent = "";
      syncLabel.textContent = viewer.pageCount > 1 && viewer.pageCount === comparison.pageCount
        ? "Связать листы, масштаб и прокрутку" : "Связать масштаб и прокрутку";
      const a = comparison.dimensions,
        b = viewer.dimensions;
      if (
        window.ITDViewer.image(previous.file) &&
        window.ITDViewer.image(v.file) &&
        a &&
        b &&
        a.width === b.width &&
        a.height === b.height
      ) {
        warning.textContent =
          "Совмещение по размеру изображения. Проверьте соответствие ракурса самостоятельно.";
        if (sliderControl) return;
        const slider = input("Разделитель «Было / Стало»", "range", 50);
        sliderControl = slider.wrap;
        sliderControl.className = "ac-comparison-slider";
        sliderControl.hidden = compactLayout.matches;
        slider.field.min = 0;
        slider.field.max = 100;
        slider.field.oninput = () => {
          if (compactLayout.matches) return;
          pair.classList.add("ac-slider");
          right.style.clipPath = `inset(0 0 0 ${slider.field.value}%)`;
          pair.dataset.onlyArchive = String(slider.field.value === "100");
          updateCorrectionChecks(v);
          updateFooter();
        };
        tools.append(slider.wrap);
      } else if (previous.file.contentType !== v.file.contentType || (a && b && (a.width !== b.width || a.height !== b.height)))
        warning.textContent = "Размеры или форматы различаются. Сравните листы вручную.";
      if (viewer.pageCount && comparison.pageCount && viewer.pageCount !== comparison.pageCount) {
        sync = syncCheck.checked = false;
        warning.textContent +=
          " Количество страниц различается; сопоставляйте страницы вручную.";
      }
    }
  }
  async function publishFiles() {
    const projectId = project.id, stage = scope, clientId = project.clientId;
    const url = route(stage) + "/publish";
    const sameScope = () => admin() && project?.id === projectId &&
      project.clientId === clientId && scope === stage;
    const result = await hooks.api(
      `/api/projects/${projectId}/files?stageId=${stage || "none"}`,
    );
    if (!sameScope()) return;
    const files = result.files.filter((file) => !file.review);
    modal("Направить материалы на согласование", (d) => {
      if (!files.length || clientId == null) {
        d.append(el("p", clientId == null ? "Для отправки назначьте клиента в настройках проекта."
          : "В этом разделе нет черновиков для отправки."));
        return;
      }
      d.append(el("p", `После отправки ${project.clientName} получит доступ к выбранным файлам.`));
      const all = input("Выбрать все черновики", "checkbox");
      d.append(all.wrap);
      const choices = files.map((file) => {
        const label = el("label", file.document?.title || file.name), check = el("input");
        check.type = "checkbox";
        check.value = String(file.id);
        label.prepend(check);
        d.append(label);
        return check;
      });
      let lastSelection, operationId, sending = false;
      const selectedIds = () => choices.filter((c) => c.checked).map((c) => Number(c.value));
      const send = button("Подтверждаю отправку выбранных", async () => {
        if (sending || !sameScope()) return;
        const fileIds = selectedIds();
        if (!fileIds.length) return;
        const selection = JSON.stringify(fileIds);
        if (selection !== lastSelection) {
          operationId = newOperationId();
          lastSelection = selection;
        }
        sending = true;
        update();
        try {
          await hooks.api(url, "POST", {
            operationId, fileIds, expectedClientId: clientId, confirm: true,
          });
          d.close();
          try {
            await hooks.refresh();
            if (sameScope()) await loadScope(stage);
          } catch {
            if (sameScope()) say("Файлы отправлены. Обновите страницу, чтобы увидеть актуальный список.");
            return;
          }
          if (sameScope()) say("Файлы отправлены клиенту на согласование.");
        } finally {
          sending = false;
          update();
        }
      }, "primary");
      const count = el("p");
      count.setAttribute("role", "status");
      function update() {
        const n = selectedIds().length;
        count.textContent = `Выбрано файлов: ${n} из ${choices.length}`;
        all.field.indeterminate = n > 0 && n < choices.length;
        all.field.checked = n === choices.length;
        all.field.disabled = sending;
        choices.forEach((c) => { c.disabled = sending; });
        send.disabled = sending || n === 0;
      }
      all.field.onchange = () => {
        choices.forEach((c) => { c.checked = all.field.checked; });
        update();
      };
      choices.forEach((c) => { c.onchange = update; });
      update();
      d.append(count, send);
    });
  }
  function retryVersionRead(receipt) {
    if (!receipt.reading) receipt.reading = receipt.retry().finally(() => { receipt.reading = null; });
    return receipt.reading;
  }
  async function uploadVersion() {
    const m = current(), v = m.currentVersion;
    if (!admin() || vid !== v.id) return;
    const unread = pendingVersionReads.get(m.id);
    if (unread) return retryVersionRead(unread);
    const uploadUser = hooks.getUser(), stageId = m.stageId || 0;
    const destination = {
      ...window.ITDUploads.contextOf(project),
      stageId: m.stageId, materialId: m.id, expectedVersionId: v.id,
    };
    const inScope = () => active && hooks.getUser() === uploadUser && data &&
      project?.id === destination.projectId && scope === stageId &&
      !pendingOpen && !root?.hasAttribute("data-opening-stage");
    const sameMaterial = () => inScope() && mid === m.id;
    const atMaterial = (newVersionId) => sameMaterial() && (vid === v.id || vid === newVersionId);
    const { maxUploadBytes } = await import("/upload-limits.mjs");
    if (!active || hooks.getUser() !== uploadUser || project?.id !== destination.projectId ||
        mid !== m.id || vid !== v.id || document.querySelector("dialog.ac-version-dialog[open]")) return;
    async function showUploaded(result) {
      if (hooks.getUser() !== uploadUser) return;
      const { versionId, versionNumber } = result.review;
      const receipt = destination.clientId === null
        ? `Версия ${versionNumber} загружена в проект без клиента.`
        : `Версия ${versionNumber} отправлена клиенту.`;
      if (atMaterial(versionId)) say(receipt + " Обновляем просмотр…");
      let generation = epoch;
      try {
        await hooks.refreshAfterVersion(destination.projectId);
        if (!inScope()) return;
        generation = epoch;
        const updated = await hooks.api(route(stageId));
        if (!inScope() || epoch !== generation) return;
        const fresh = updated.materials.find((item) => item.id === m.id);
        const cached = data.materials.find((item) => item.id === m.id);
        if (!cached || !fresh?.versions.some((item) => item.id === versionId))
          throw Error("Отправленная версия пока недоступна в этом этапе.");
        const openUpdated = atMaterial(versionId) && (vid === cached.currentVersion.id || vid === versionId);
        if (fresh.currentVersion.versionNumber >= cached.currentVersion.versionNumber) {
          Object.assign(cached, fresh);
          cached.currentVersion = cached.versions.find((item) => item.id === fresh.currentVersion.id);
          data.stage = updated.stage;
          renderList();
        }
        if (pendingVersionReads.get(m.id)?.versionId === versionId) pendingVersionReads.delete(m.id);
        if (notice.querySelector("[data-version-retry]")?.dataset.versionRetry === String(m.id)) say("");
        // A designer may already be writing a reply on the next material.
        if (!openUpdated || waitingVersionChoice?.id === m.id) return true;
        const shown = await showMaterial(m.id, versionId, { notice: receipt });
        if (!atMaterial(versionId)) return;
        if (shown && vid === versionId) {
          say(receipt);
          return true;
        }
      } catch (error) {
        if (error.status === 403 && inScope() && epoch === generation) {
          await hooks.leaveRestrictedProject(destination.projectId);
          return;
        }
        if (!inScope() || epoch !== generation) return;
      }
      const failed = pendingVersionReads.get(m.id) || { versionId, retry: () => showUploaded(result) };
      if (!data.materials.find((item) => item.id === m.id)?.versions.some((item) => item.id === versionId))
        pendingVersionReads.set(m.id, failed);
      const name = mid === m.id ? "" : `«${displayTitle(m)}». `;
      say(name + receipt + " Не удалось обновить просмотр.");
      const retry = button("Повторить обновление", () => retryVersionRead(failed), "ac-summary-link");
      retry.dataset.versionRetry = m.id;
      notice.append(" ", retry);
      return false;
    }
    const pending = m.notes.filter((n) => n.status !== "confirmed");
    modal("Отправить исправленную версию", (dialog) => {
      dialog.classList.add("ac-version-dialog");
      dialog.querySelector("h2").textContent = "Исправленная версия";
      const form = el("form", undefined, "ac-version-form");
      const fields = el("div", undefined, "ac-version-fields");
      const stage = project.stages.find((s) => s.id === m.stageId);
      const context = el("div", undefined, "ac-version-context");
      const nextVersion = v.versionNumber + 1;
      const recipient = project.clientName || project.clientEmail;
      context.append(el("h3", displayTitle(m)), el("span", `v${v.versionNumber} → v${nextVersion}`, "ac-version-transition"),
        el("p", `${destination.projectTitle} · ${stage?.title || "Без этапа"} · ${recipient ? "Получатель — " + recipient : "Клиент не назначен"}`, "ac-version-destination"));
      const details = disclosure("Реквизиты загрузки", "ac-version-binding");
      const receiver = el("div");
      receiver.append(el("p"), el("p"));
      details.append(receiver, el("p", `Текущий файл · ${fileFormat(v.file)} · ${v.file.name}`, "ac-version-old-file"));
      context.append(details);
      const file = input("Файл новой версии", "file");
      file.field.name = "file";
      file.field.required = true;
      file.wrap.classList.add("ac-version-picker");
      const pickerLabel = el("span", "Выбрать файл");
      file.wrap.replaceChildren(pickerLabel, file.field);
      const fileCard = el("div", undefined, "ac-version-selected");
      const fileSummary = el("div", undefined, "ac-version-selection");
      const fileChange = el("p", "", "ac-file-change");
      fileChange.setAttribute("role", "status");
      fileCard.append(fileSummary, file.wrap);
      const sourcePane = el("section", undefined, "ac-version-file");
      const report = el("section", undefined, "ac-version-report");
      const previewBox = disclosure("Предпросмотр новой версии", "ac-version-preview");
      previewBox.hidden = true;
      const host = el("div", undefined, "ac-media-host");
      previewBox.append(host);
      let filePreview;
      function clearFilePreview() {
        filePreview?.dispose();
        filePreview = null;
        host.replaceChildren();
      }
      function displayFilePreview() {
        const selected = file.field.files[0];
        if (!selected || !previewBox.open || filePreview) return;
        filePreview = window.ITDApprovalViewer.mount(host, {
          file: { name: selected.name, contentType: selected.type }, versionNumber: v.versionNumber + 1,
        }, { localFile: selected, onRetry: () => { clearFilePreview(); displayFilePreview(); } });
      }
      previewBox.addEventListener("toggle", displayFilePreview);
      dialog.addEventListener("close", clearFilePreview, {once:true});
      function clearSelection() {
        pickerLabel.textContent = "Выбрать файл";
        fileSummary.replaceChildren(el("strong", "Новый файл"));
        fileChange.hidden = previewBox.hidden = true;
        fileChange.classList.remove("is-selected");
        previewBox.open = false;
        clearFilePreview();
      }
      clearSelection();
      form.addEventListener("reset", clearSelection);
      file.field.addEventListener("change", () => {
        const nextFile = file.field.files[0];
        clearSelection();
        if (nextFile?.size > maxUploadBytes) {
          file.field.value = "";
          fileChange.hidden = false;
          fileChange.textContent = `Файл «${nextFile.name}» слишком большой. Выберите файл размером до ${maxUploadBytes / (1024 * 1024)} МБ.`;
          return;
        }
        if (!nextFile) return;
        fileSummary.replaceChildren(fileIdentity(nextFile));
        pickerLabel.textContent = "Заменить";
        previewBox.hidden = !window.ITDViewer.supported({ contentType: nextFile.type });
        previewBox.open = !previewBox.hidden && !compactLayout.matches;
        if (!previewBox.hidden) displayFilePreview();
        fileChange.hidden = false;
        const before = fileFormat(v.file), after = fileFormat(nextFile);
        fileChange.classList.add("is-selected");
        fileChange.textContent = before === after ? "Файл выбран" : `Файл выбран · ${before} → ${after}`;
      });
      sourcePane.append(fileCard, fileChange);
      fields.append(context, sourcePane, report, previewBox);
      const general = (m.returnComments || []).filter((c) => c.versionId === v.id);
      report.append(el("h3", general.length || pending.length ? "Замечания клиента" : "Отчёт об изменениях"));
      function originalFiles(parent, attachments) {
        if (!attachments?.length) return;
        const group = disclosure(`Исходные вложения · ${attachments.length}`, "ac-version-attachments");
        showAttachments(group, attachments);
        parent.append(group);
      }
      for (const c of general) {
        const card = generalNote({...c, attachments: []});
        originalFiles(card, c.attachments);
        report.append(card);
      }
      const rows = pending.map((n) => {
        const group = el("fieldset", undefined, "ac-resolution");
        group.append(el("legend", `Отметка ${n.number} · лист ${n.page} · v${n.versionNumber}`),
          el("p", n.body, "ac-note-body"));
        originalFiles(group, n.attachments);
        const returned = n.status === "reopened" && n.history.findLast(e => e.type === "reopened");
        if (returned) {
          group.append(el("strong", `Причина возврата · v${returned.versionNumber}`), el("p", returned.body, "ac-note-body"));
          originalFiles(group, returned.attachments);
        }
        const choices = el("div", undefined, "ac-resolution-options");
        const fixed = input("Исправлено", "radio");
        const open = input("Осталось исправить", "radio");
        fixed.field.value = "fixed";
        open.field.value = "open";
        const explanation = input("Ответ по замечанию", "textarea");
        explanation.field.maxLength = 4000;
        explanation.field.required = true;
        explanation.field.rows = 2;
        for (const [choice, prompt] of [[fixed, "Что исправлено"], [open, "Почему замечание остаётся открытым"]]) {
          choice.field.name = `resolution-${n.id}`;
          choice.field.required = true;
          choice.wrap.prepend(choice.field);
          choice.field.addEventListener("change", () => {
            explanation.wrap.firstChild.textContent = prompt;
            explanation.field.setAttribute("aria-label", prompt);
          });
          choices.append(choice.wrap);
        }
        group.append(choices, explanation.wrap);
        report.append(group);
        return { n, fixed: fixed.field, explanation: explanation.field };
      });
      const description = input(rows.length ? "Другие изменения в файле (необязательно)" : "Что изменено", "textarea");
      description.field.maxLength = 4000;
      description.field.rows = 2;
      description.field.required = !rows.length;
      if (rows.length) {
        const otherChanges = disclosure("Добавить другие изменения", "ac-additional-changes");
        otherChanges.append(description.wrap);
        report.append(otherChanges);
      } else report.append(description.wrap);
      const actions = el("div", undefined, "ac-version-actions");
      const status = el("p", "Ещё не отправлено", "ac-version-status");
      status.setAttribute("role", "status");
      const send = el("button", recipient ? `Отправить версию ${nextVersion} клиенту · ${recipient}` : `Загрузить версию ${nextVersion} в проект`, "primary");
      send.type = "submit";
      const reload = button("Открыть актуальную версию", async () => {
        reload.disabled = true;
        status.textContent = "Обновляем материал…";
        try {
          await hooks.refreshAfterVersion(destination.projectId);
          if (!dialog.open || !sameMaterial()) return;
          const { material } = await hooks.api(`/api/materials/${m.id}`);
          if (!dialog.open || !sameMaterial()) return;
          if (material.projectId !== destination.projectId) {
            status.textContent = "Материал больше недоступен в этом проекте.";
            return;
          }
          if (await loadScope(material.stageId || 0, { mid: m.id, requireMaterial: true })) dialog.close("version-updated");
          else status.textContent = "Не удалось открыть этот материал. Возможно, его переместили. Повторите обновление.";
        } catch (error) {
          if (error.status === 403 && sameMaterial()) await hooks.leaveRestrictedProject(destination.projectId);
          else status.textContent = error.status === 404 ? "Материал больше недоступен в этом проекте." : error.message;
        } finally {
          reload.disabled = false;
        }
      });
      reload.hidden = true;
      actions.append(status, send, reload);
      form.append(fields, actions);
      dialog.append(form);
      window.ITDUploads.register(form, { context: () => destination, receiver });
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        if (send.disabled) return;
        const resolutions = rows.map(({ n, fixed, explanation }) => ({
          noteId: n.id, fixed: fixed.checked, explanation: explanation.value.trim(),
        }));
        const emptyAnswer = rows.find(({ explanation }) => !explanation.value.trim());
        if (emptyAnswer || (!rows.length && !description.field.value.trim())) {
          status.textContent = emptyAnswer ? "Напишите ответ по замечанию." : "Опишите изменения в файле.";
          (emptyAnswer?.explanation || description.field).focus();
          return;
        }
        const fixedCount = resolutions.filter((r) => r.fixed).length;
        const summary = description.field.value.trim() || (resolutions.length === 1 ? resolutions[0].explanation :
          `Исправлено отметок: ${fixedCount}. Осталось исправить: ${resolutions.length - fixedCount}.`);
        send.disabled = true;
        status.textContent = "Отправляем файл…";
        let result;
        try {
          result = await window.ITDUploads.send(form, {
            category: v.file.category, stageId: m.stageId, materialId: m.id, expectedVersionId: v.id,
            correctionReport: { description: summary, resolutions },
          });
        } catch (error) {
          status.textContent = error.message;
          let contextChanged = error.status === 409;
          if (error.status === 400 && dialog.open && sameMaterial()) {
            try {
              const { material } = await hooks.api(`/api/materials/${m.id}`);
              contextChanged = material.projectId !== destination.projectId ||
                material.stageId !== destination.stageId || material.currentVersion.id !== v.id;
              if (contextChanged) status.textContent = "Материал изменился. Откройте его актуальную версию.";
            } catch (detailError) {
              if (detailError.status === 403 && sameMaterial()) await hooks.leaveRestrictedProject(destination.projectId);
              contextChanged = detailError.status === 404;
            }
          }
          reload.hidden = !contextChanged;
          send.disabled = !reload.hidden;
          return;
        }
        if (!result) {
          send.disabled = false;
          return;
        }
        const updated = showUploaded(result);
        dialog.close("version-updated");
        await updated;
      });
    });
  }
  async function open(id, requested, back, options = {}) {
    if (!project) return false;
    id = Number(id);
    requested = requested == null ? undefined : Number(requested);
    const pid = project.id,
      token = {};
    pendingOpen = token;
    try {
      const detail = await hooks.api(`/api/materials/${id}`);
      if (pendingOpen !== token || project?.id !== pid) return false;
      if (detail.material.projectId !== pid)
        throw Error("Материал относится к другому проекту.");
      await flush();
      if (pendingOpen !== token || project?.id !== pid) return false;
      returnToLibrary = back || null;
      active = true;
      if (root) root.hidden = false;
      document.getElementById("app-view").inert = true;
      hooks.selectTab("review");
      build();
      const shown = await loadScope(detail.material.stageId || 0, {
        mid: id,
        vid: requested,
        panel: options.panel === "revision" ? "notes" : options.panel,
        requireMaterial: true,
      });
      if (shown && pendingOpen === token && options.panel === "revision" && admin() && mid === id) {
        if (requested === vid && current()?.currentVersion.id === vid) uploadVersion();
        else say("Версия изменилась. Откройте актуальный материал для загрузки исправления.");
      }
      return !!shown && pendingOpen === token;
    } finally {
      if (pendingOpen === token) pendingOpen = null;
    }
  }
  function captureView() {
    if (!viewer) return lastViewContext;
    const discussion = rail.querySelector(".ac-discussion");
    const comment = discussion?.querySelector("textarea").value || "";
    const room = rail.querySelector('input[aria-label="Помещение"]');
    const required = rail.querySelector('input[type="checkbox"]');
    const properties = room && required && (room.value !== current().room || required.checked !== current().required)
      ? { room: room.value, required: required.checked, revision: room.dataset.revision }
      : null;
    return {
      mid,
      vid: comment || vid !== current()?.currentVersion.id ? vid : undefined,
      context: {
        versionId: vid, position: viewer.position, panel: root.dataset.mobile,
        scroll: listHost.scrollTop, railScroll: rail.querySelector(".ac-rail-body")?.scrollTop || 0,
        discussionOpen: !!discussion?.open, properties,
        historyOpen: !!rail.querySelector(".ac-history")?.open,
        noteFilter: rail.querySelector(".ac-notes select")?.value,
        openSections: ["ac-note-filter", "ac-properties", "ac-view-history", "ac-correction-report"]
          .filter((cls) => rail.querySelector("." + cls)?.open),
      },
    };
  }
  async function refreshView() {
    const target = captureView() || { mid };
    await flush();
    if (active && !pendingOpen && !root?.hasAttribute("data-opening-stage")) await loadScope(scope, target);
  }
  async function onTab(tab, requestedStage) {
    if (pendingOpen) return;
    if (active && tab !== "review") lastViewContext = captureView();
    active = tab === "review";
    if (root) root.hidden = !active;
    document.getElementById("app-view").inert = active && !!root;
    if (!active) {
      if (root?.hasAttribute("data-opening-stage"))
        finishScope(root.dataset.openingStage, data ? scope : root.dataset.openingStage);
      const leaving = viewer;
      await flush();
      if (!active && viewer === leaving) stopPreview();
      return;
    }
    if (!project) return;
    if (requestedStage != null && (!data || requestedStage !== scope)) {
      await changeScope(requestedStage);
      return;
    }
    if (root && data) {
      await refreshView();
      return;
    }
    build();
    await loadScope(window.ITDProjectState.selectedStage(project.stages)?.id ?? 0);
  }
  function init(h) {
    hooks = h;
    const viewport = window.visualViewport;
    const resize = () => {
      const visible = viewport && viewport.scale === 1;
      const style = document.documentElement.style;
      style.setProperty(
        "--ac-visible-height",
        (visible ? viewport.height : window.innerHeight) + "px",
      );
      style.setProperty(
        "--ac-visible-top",
        (visible ? viewport.offsetTop : 0) + "px",
      );
    };
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    resize();
    window.addEventListener("beforeunload", (e) => {
      if (
        dirty !== saved ||
        data?.draft.entries.some(
          (e) => e.decision || e.comment || e.markers.length,
        )
      ) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
  }
  window.ITDApprovalCenter = {
    init,
    setProject,
    reset,
    open,
    onTab,
    showPackage,
    openDiscussion: () => {
      if (root && active) {
        panel("notes");
        const discussion = rail?.querySelector(".ac-discussion");
        if (discussion) {
          discussion.open = true;
          discussion.querySelector("textarea")?.focus();
        }
      }
    },
  };
})();
