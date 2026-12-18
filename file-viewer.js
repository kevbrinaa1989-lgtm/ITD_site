"use strict";
(() => {
  const el = (tag, text, className) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (className) n.className = className;
    return n;
  };
  const image = (f) =>
    ["image/jpeg", "image/png", "image/webp"].includes(f?.contentType);
  const supported = (f) => image(f) || f?.contentType === "application/pdf";
  const dialog = el("dialog", undefined, "file-viewer");
  dialog.setAttribute("aria-label", "Просмотр материала");
  const toolbar = el("div", undefined, "viewer-toolbar"),
    title = el("h2"),
    status = el("p", undefined, "viewer-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const button = (label, action) => {
    const b = el("button", label);
    b.type = "button";
    b.addEventListener("click", action);
    return b;
  };
  function icon(control, path) {
    const label = control.textContent;
    control.setAttribute("aria-label", label);
    control.title = label;
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const shape = document.createElementNS(svg.namespaceURI, "path");
    shape.setAttribute("d", path);
    svg.append(shape);
    control.replaceChildren(svg);
    return control;
  }
  function controlGroup(label, className, ...controls) {
    const group = el("div", undefined, className);
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    group.append(...controls);
    return group;
  }
  function reportStatus(message, ready = false) {
    status.textContent = message;
    status.classList.toggle("is-ready", ready);
  }
  const viewport = el("div", undefined, "viewer-viewport"),
    content = el("div", undefined, "viewer-content"),
    stage = el("div", undefined, "viewer-stage");
  viewport.append(content);
  // Image zoom belongs to this viewing session, not to the stored file.
  const imageZoom = new Map();
  let epoch = 0,
    generation = 0,
    controllers = new Set(),
    urls = new Set(),
    thumbs = new Set(),
    controller,
    task,
    pdf,
    renderTask,
    current,
    collection = [],
    index = 0,
    zoom = 1,
    page = 1,
    pages = 1,
    source,
    opener,
    viewerUrl;
  let renderedCallback = null,
    discussCallback = null,
    reportedOpen = false;
  function reportRendered() {
    if (!dialog.open || !current || reportedOpen) return;
    reportedOpen = true;
    renderedCallback?.(current);
  }
  const abort = () => {
    clearTimeout(resizeTimer);
    generation++;
    controller?.abort();
    controller = null;
    renderTask?.cancel();
    renderTask = null;
    task?.destroy().catch(() => {});
    task = null;
    pdf = null;
    source = null;
    content.replaceChildren();
    if (viewerUrl) {
      URL.revokeObjectURL(viewerUrl);
      urls.delete(viewerUrl);
      viewerUrl = null;
    }
  };
  const close = () => {
    imageZoom.clear();
    abort();
    if (dialog.open) dialog.close();
    if (opener?.isConnected)
      opener.focus(image(current) ? { preventScroll: true } : undefined);
    opener = null;
  };
  const prev = button("← Предыдущий", () => navigate(-1)),
    next = button("Следующий →", () => navigate(1)),
    prevPhoto = button("‹", () => navigate(-1)),
    nextPhoto = button("›", () => navigate(1));
  prevPhoto.className = "viewer-side-arrow viewer-side-prev";
  nextPhoto.className = "viewer-side-arrow viewer-side-next";
  prevPhoto.setAttribute("aria-label", "Предыдущее фото");
  nextPhoto.setAttribute("aria-label", "Следующее фото");
  prevPhoto.setAttribute("aria-keyshortcuts", "ArrowLeft");
  nextPhoto.setAttribute("aria-keyshortcuts", "ArrowRight");
  prevPhoto.hidden = nextPhoto.hidden = true;
  const minus = button("Уменьшить", () => setZoom(zoom - 0.25)),
    reset = button("Сбросить масштаб", () => setZoom(1)),
    plus = button("Увеличить", () => setZoom(zoom + 0.25));
  const download = el("a", "Скачать оригинал");
  download.className = "viewer-download";
  toolbar.append(title, icon(button("Закрыть", close), "M6 6l12 12M18 6 6 18"));
  const header = el("header", undefined, "viewer-header");
  const controls = el("div", undefined, "viewer-controls");
  const counter = el("span", undefined, "viewer-counter");
  counter.setAttribute("aria-hidden", "true");
  const discuss = button("Открыть обсуждение этой версии", async () => {
    const file = current;
    close();
    try {
      await discussCallback?.(file);
    } catch (error) {
      window.dispatchEvent(
        new CustomEvent("itd-viewer-error", { detail: error.message }),
      );
    }
  });
  discuss.hidden = true;
  const navigation = controlGroup("Навигация", "viewer-pages",
    icon(prev, "m14 5-7 7 7 7"), counter, icon(next, "m10 5 7 7-7 7"));
  controls.append(navigation,
    controlGroup("Масштаб", "viewer-zoom", icon(minus, "M5 12h14"), reset, icon(plus, "M5 12h14M12 5v14")),
    controlGroup("Действия с файлом", "viewer-file-actions",
      icon(download, "M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"),
      icon(discuss, "M4 4h16v12h-9l-6 5v-5H4z")));
  header.append(toolbar, controls);
  stage.append(viewport, prevPhoto, nextPhoto, status);
  dialog.append(header, stage);
  document.body.append(dialog);
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    close();
  });
  dialog.addEventListener("close", () => {
    if (!dialog.open) {
      imageZoom.clear();
      abort();
    }
  });
  let touch;
  viewport.addEventListener(
    "touchstart",
    (e) => {
      touch =
        e.touches.length === 1
          ? { x: e.touches[0].clientX, y: e.touches[0].clientY }
          : null;
    },
    { passive: true },
  );
  viewport.addEventListener(
    "touchend",
    (e) => {
      if (touch && zoom === 1 && image(current)) {
        const dx = e.changedTouches[0].clientX - touch.x,
          dy = e.changedTouches[0].clientY - touch.y;
        if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.5)
          navigate(dx < 0 ? 1 : -1);
      }
      touch = null;
    },
    { passive: true },
  );
  let pinch,
    lastTap = 0;
  const distance = (touches) =>
    Math.hypot(
      touches[0].clientX - touches[1].clientX,
      touches[0].clientY - touches[1].clientY,
    );
  viewport.addEventListener(
    "touchstart",
    (e) => {
      if (!image(current)) return;
      if (e.touches.length === 2) {
        pinch = { distance: distance(e.touches), zoom };
        touch = null;
      } else if (e.touches.length === 1) {
        const now = Date.now();
        if (now - lastTap < 280) {
          e.preventDefault();
          setZoom(zoom > 1 ? 1 : 2);
          touch = null;
        }
        lastTap = now;
      }
    },
    { passive: false },
  );
  viewport.addEventListener(
    "touchmove",
    (e) => {
      if (!pinch || e.touches.length !== 2 || !image(current)) return;
      e.preventDefault();
      touch = null;
      setZoom((pinch.zoom * distance(e.touches)) / Math.max(1, pinch.distance));
    },
    { passive: false },
  );
  viewport.addEventListener(
    "touchend",
    () => {
      pinch = null;
    },
    { passive: true },
  );
  viewport.addEventListener("dblclick", (e) => {
    if (image(current) && e.target === source) setZoom(zoom > 1 ? 1 : 2);
  });
  // Listen at document level: a disabled edge arrow may lose focus and
  // otherwise prevent the next keyboard event from reaching the dialog.
  document.addEventListener("keydown", (e) => {
    if (!dialog.open || e.defaultPrevented ||
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ||
        e.target?.matches?.("input,textarea,select,[contenteditable]")) return;
    // Photo navigation works even if the picture was zoomed. Swipes at zoom >1
    // stay reserved for panning the enlarged image on touch screens.
    if (e.key === "ArrowRight" && (image(current) || zoom === 1)) {
      e.preventDefault();
      navigate(1);
    }
    if (e.key === "ArrowLeft" && (image(current) || zoom === 1)) {
      e.preventDefault();
      navigate(-1);
    }
  });
  function update() {
    prev.disabled =
      current?.contentType === "application/pdf" ? page <= 1 : index <= 0;
    next.disabled =
      current?.contentType === "application/pdf"
        ? page >= pages
        : index >= collection.length - 1;
    const showArrows = image(current) && collection.length > 1;
    prevPhoto.hidden = nextPhoto.hidden = !showArrows;
    prevPhoto.disabled = prev.disabled;
    nextPhoto.disabled = next.disabled;
    minus.disabled = zoom <= 0.5;
    plus.disabled = zoom >= 4;
    reset.textContent = Math.round(zoom * 100) + "%";
    reset.title = `Сбросить масштаб (${reset.textContent})`;
    reset.setAttribute("aria-label", reset.title);
    const isPdf = current?.contentType === "application/pdf";
    const position = isPdf ? page : index + 1;
    const total = isPdf ? pages : collection.length;
    counter.textContent = isPdf && !pdf ? "…" : `${position} / ${total}`;
    navigation.setAttribute("aria-label", isPdf ? "Страницы документа" : "Изображения");
    counter.title = isPdf && !pdf ? "Загрузка документа" :
      `${isPdf ? "Страница" : "Изображение"} ${position} из ${total}`;
  }
  function showError(e) {
    if (e.name === "AbortError" || e.name === "RenderingCancelledException")
      return;
    reportStatus(e.message || "Не удалось открыть материал. Скачайте оригинал.");
  }
  async function renderPdf() {
    const token = ++generation;
    reportStatus("Подготовка страницы…");
    renderTask?.cancel();
    try {
      const p = await pdf.getPage(page);
      if (token !== generation || !dialog.open) return;
      const base = p.getViewport({ scale: 1 }),
        width = Math.max(240, viewport.clientWidth - 32),
        scale = Math.min(width / base.width, 1.5) * zoom;
      let view = p.getViewport({ scale });
      if (view.width * view.height > 16000000) {
        view = p.getViewport({
          scale: scale * Math.sqrt(16000000 / (view.width * view.height)),
        });
      }
      const canvas = el("canvas");
      canvas.setAttribute(
        "aria-label",
        `${current.name}, страница ${page} из ${pages}`,
      );
      canvas.width = Math.ceil(view.width);
      canvas.height = Math.ceil(view.height);
      content.replaceChildren(canvas);
      renderTask = p.render({
        canvasContext: canvas.getContext("2d"),
        viewport: view,
      });
      await renderTask.promise;
      if (token !== generation || !dialog.open) return;
      reportRendered();
      reportStatus(`Страница ${page} из ${pages}`, true);
      update();
    } catch (e) {
      if (token === generation) showError(e);
    }
  }
  function setZoom(value) {
    zoom = Math.min(4, Math.max(0.5, value));
    if (image(current)) imageZoom.set(current.id, zoom);
    update();
    if (pdf) renderPdf();
    else if (source) {
      const style = getComputedStyle(viewport);
      // Scrollbars from the previous zoom level do not change the photo's fit size.
      const box = viewport.getBoundingClientRect();
      const width = Math.max(
        1,
        box.width - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth) -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight),
      );
      const height = Math.max(
        1,
        box.height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth) -
          parseFloat(style.paddingTop) -
          parseFloat(style.paddingBottom),
      );
      const fit = Math.min(
        width / source.naturalWidth,
        height / source.naturalHeight,
        1,
      );
      source.width = Math.max(1, Math.floor(source.naturalWidth * fit * zoom));
    }
  }
  function navigate(delta) {
    if (pdf) {
      page = Math.max(1, Math.min(pages, page + delta));
      renderPdf();
    } else if (collection[index + delta]) load(collection[index + delta]);
  }
  async function load(file) {
    abort();
    current = file;
    reportedOpen = false;
    dialog.classList.toggle("is-image-viewer", image(file));
    index = collection.findIndex((f) => f.id === file.id);
    zoom = image(file) ? (imageZoom.get(file.id) ?? 1) : 1;
    page = 1;
    pages = 1;
    const token = generation;
    controller = new AbortController();
    discuss.hidden = !file.review || !discussCallback;
    title.textContent = file.name;
    title.title = file.name;
    if (image(file)) viewport.scrollTo(0, 0);
    reportStatus("Загрузка материала…");
    download.href = `/api/files/${file.id}/download`;
    download.download = file.name;
    update();
    try {
      const response = await fetch(`/api/files/${file.id}/preview`, {
        credentials: "same-origin",
        signal: controller.signal,
        cache: "no-store",
      });
      if (token !== generation || !dialog.open) return;
      if (response.status === 401) {
        window.dispatchEvent(new Event("itd-preview-session-expired"));
        throw new Error("Войдите в кабинет повторно");
      }
      if (!response.ok)
        throw new Error("Не удалось открыть материал. Скачайте оригинал.");
      const bytes = await response.arrayBuffer();
      if (token !== generation || !dialog.open) return;
      if (image(file)) {
        const url = URL.createObjectURL(
          new Blob([bytes], { type: file.contentType }),
        );
        urls.add(url);
        viewerUrl = url;
        const img = el("img");
        img.alt = file.name;
        img.hidden = true;
        img.onload = () => {
          if (token !== generation || !dialog.open || current !== file) return;
          source = img;
          reportStatus(`Изображение ${index + 1} из ${collection.length}`, true);
          setZoom(zoom);
          img.hidden = false;
          reportRendered();
        };
        img.onerror = () => {
          if (token === generation)
            reportStatus("Изображение повреждено или не поддерживается. Скачайте оригинал.");
        };
        img.src = url;
        content.append(img);
      } else {
        const lib = await import("/vendor/pdfjs/pdf.mjs");
        if (token !== generation || !dialog.open) return;
        lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.mjs";
        const loadingTask = lib.getDocument({
          data: new Uint8Array(bytes),
          isEvalSupported: false,
          cMapUrl: "/vendor/pdfjs/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/vendor/pdfjs/standard_fonts/",
          wasmUrl: "/vendor/pdfjs/wasm/",
          iccUrl: "/vendor/pdfjs/iccs/",
          enableXfa: false,
        });
        task = loadingTask;
        const document = await loadingTask.promise;
        if (token !== generation || !dialog.open) {
          await loadingTask.destroy();
          return;
        }
        pdf = document;
        pages = pdf.numPages;
        await renderPdf();
      }
    } catch (e) {
      if (token === generation) showError(e);
    }
  }
  function open(file, files, trigger) {
    if (!dialog.open) imageZoom.clear();
    opener = trigger;
    collection = image(file) ? (files || []).filter(image) : [file];
    if (!collection.some((item) => item.id === file.id)) collection = [file];
    if (!dialog.open) dialog.showModal();
    load(file);
  }
  function control(file, files, label) {
    const b = button(label ?? "Открыть", () => open(file, files, b));
    b.className = "file-preview";
    b.setAttribute("aria-label", `${label || "Открыть материал"}: ${file.name}`);
    return b;
  }
  const pendingThumbs = new Map();
  const thumbnailRecords = new Map();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          const start = pendingThumbs.get(entry.target);
          pendingThumbs.delete(entry.target);
          start?.();
        }
      }
    },
    { rootMargin: "120px" },
  );
  function thumbnail(file, files, options = {}) {
    const card = el("div", undefined, "gallery-card"),
      b = options.onOpen
        ? button("", () => options.onOpen(file))
        : control(file, files, "");
    b.setAttribute(
      "aria-label",
      options.label || `Открыть материал: ${file.name}`,
    );
    b.className = "gallery-open";
    const img = el("img");
    img.alt = file.name;
    img.onload = () => options.onLoad?.(file, img);
    img.onerror = () => {
      img.remove();
      b.prepend(el("span", "Изображение недоступно", "thumbnail-error"));
    };
    const caption = el("span", file.name, "gallery-caption");
    caption.title = file.name;
    b.append(img, caption);
    card.append(b);
    const stamp = epoch;
    thumbs.add(img);
    const record = { card, controller: null, url: null };
    thumbnailRecords.set(img, record);
    pendingThumbs.set(card, () => {
      if (stamp !== epoch) return;
      const c = new AbortController();
      controllers.add(c);
      record.controller = c;
      fetch(`/api/files/${file.id}/preview`, {
        credentials: "same-origin",
        signal: c.signal,
        cache: "no-store",
      })
        .then(async (r) => {
          if (stamp !== epoch) throw new DOMException("Aborted", "AbortError");
          if (r.status === 401)
            window.dispatchEvent(new Event("itd-preview-session-expired"));
          if (!r.ok) throw Error();
          return r.blob();
        })
        .then((blob) => {
          if (stamp !== epoch || !thumbnailRecords.has(img)) return;
          const url = URL.createObjectURL(blob);
          record.url = url;
          urls.add(url);
          img.src = url;
        })
        .catch((e) => {
          if (e.name !== "AbortError" && stamp === epoch) {
            img.remove();
            b.prepend(el("span", "Изображение недоступно", "thumbnail-error"));
          }
        })
        .finally(() => controllers.delete(c));
    });
    observer.observe(card);
    return card;
  }
  function releaseWithin(host) {
    if (!host) return;
    for (const [img, record] of thumbnailRecords) {
      if (!host.contains(img)) continue;
      observer.unobserve(record.card);
      pendingThumbs.delete(record.card);
      record.controller?.abort();
      controllers.delete(record.controller);
      if (record.url) {
        URL.revokeObjectURL(record.url);
        urls.delete(record.url);
      }
      thumbs.delete(img);
      thumbnailRecords.delete(img);
    }
  }
  let resizeTimer;
  const resizeObserver = new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    if (dialog.open)
      resizeTimer = setTimeout(() => {
        if (dialog.open && (pdf || source)) setZoom(zoom);
      }, 150);
  });
  resizeObserver.observe(viewport);

  function invalidate() {
    epoch++;
    observer.disconnect();
    pendingThumbs.clear();
    thumbnailRecords.clear();
    clearTimeout(resizeTimer);
    close();
    controllers.forEach((c) => c.abort());
    controllers.clear();
    thumbs.forEach((img) => img.removeAttribute("src"));
    thumbs.clear();
    urls.forEach((url) => URL.revokeObjectURL(url));
    urls.clear();
    title.textContent = "";
    status.textContent = "";
    download.removeAttribute("href");
    current = null;
    collection = [];
  }
  window.ITDViewer = {
    onDiscuss: (callback) => {
      discussCallback = callback;
    },
    supported,
    image,
    control,
    thumbnail,
    releaseWithin,
    invalidate,
    onRendered: (callback) => {
      renderedCallback = callback;
    },
  };
})();
