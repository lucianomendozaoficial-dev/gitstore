/* ============================================================
   GitStore — lógica de interfaz
   Dashboard estático para publicar carpetas en GitHub Pages.
   ============================================================ */

(function () {
  "use strict";

  const API = window.GitHubAPI;

  const STORAGE_KEYS = {
    projects: "gitstore.projects.v1",
    activity: "gitstore.activity.v1",
    prefs: "gitstore.prefs.v1",
    tokensLocal: "gitstore.tokens.v1",
    tokensSession: "gitstore.tokens.session.v1",
  };

  const LIMITS = {
    maxFiles: 2000,
    maxFileBytes: 50 * 1024 * 1024,
    maxTotalBytes: 100 * 1024 * 1024,
  };

  const ICON_MAX_DATA_BYTES = 180 * 1024;
  const COMMON_ICON_PATHS = [
    "favicon.ico",
    "favicon.png",
    "favicon.svg",
    "apple-touch-icon.png",
  ];
  const IMAGE_MIME_BY_EXTENSION = {
    ico: "image/x-icon",
    png: "image/png",
    svg: "image/svg+xml",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    avif: "image/avif",
  };

  const DEPLOY_STEP_DEFS = [
    { id: "repo", label: "Verificando repositorio" },
    { id: "upload", label: "Subiendo archivos" },
    { id: "commit", label: "Creando commit" },
    { id: "pages", label: "Activando GitHub Pages" },
    { id: "verify", label: "Verificando publicación" },
  ];

  const ACTIVITY_META = {
    created: { icon: "plus", className: "create" },
    deployed: { icon: "upload", className: "deploy" },
    pages: { icon: "globe", className: "pages" },
    error: { icon: "alert", className: "error" },
    token: { icon: "key", className: "" },
    deleted: { icon: "trash", className: "error" },
  };

  const state = {
    projects: [],
    activity: [],
    tokens: {},
    prefs: {
      theme: "light",
      rememberByDefault: false,
      lastLogin: "",
    },
    view: "panel",
    query: "",
    filter: "all",
    openMenu: null,
    mobileOpen: false,
    drawerOpen: false,
    modal: null,
    deploy: null,
    lastFocused: null,
    busy: false,
  };

  let storageWarningShown = false;
  let progressFrame = null;

  const root = document.documentElement;
  const $ = (selector, scope = document) => scope.querySelector(selector);
  const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));
  const iconDiscoveryAttempts = new Set();

  /* ============================================================
     Utilidades
     ============================================================ */

  function icon(name, className = "") {
    return `<svg class="icon${className ? ` ${className}` : ""}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  }

  function escapeHTML(value) {
    return String(value ?? "").replace(/[&<>"']/g, (character) => {
      const map = {
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      };
      return map[character];
    });
  }

  function safeExternalUrl(value) {
    try {
      const url = new URL(String(value));
      if (url.protocol === "https:" || url.protocol === "http:") {
        return escapeHTML(url.href);
      }
    } catch {
      // URL inválida: no se enlaza.
    }
    return "#";
  }

  function safeShortenSHA(sha) {
    return String(sha || "").slice(0, 7);
  }

  function uniqueId(prefix) {
    const random =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
    return `${prefix}_${random}`;
  }

  function nowISO() {
    return new Date().toISOString();
  }

  function formatBytes(bytes) {
    const value = Number(bytes) || 0;
    if (value < 1024) return `${value} B`;
    const units = ["KB", "MB", "GB"];
    let size = value / 1024;
    let unitIndex = 0;
    while (size >= 1024 && unitIndex < units.length - 1) {
      size /= 1024;
      unitIndex += 1;
    }
    return `${new Intl.NumberFormat("es", {
      maximumFractionDigits: size < 10 ? 1 : 0,
    }).format(size)} ${units[unitIndex]}`;
  }

  function formatNumber(value) {
    return new Intl.NumberFormat("es").format(Number(value) || 0);
  }

  function pluralize(count, singular, plural) {
    return count === 1 ? singular : plural;
  }

  function timeAgo(isoDate) {
    const time = new Date(isoDate).getTime();
    if (!Number.isFinite(time)) return "hace un momento";
    const seconds = Math.max(0, Math.floor((Date.now() - time) / 1000));

    if (seconds < 45) return "hace un momento";
    if (seconds < 90) return "hace 1 min";
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `hace ${minutes} min`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `hace ${hours} h`;
    const days = Math.floor(hours / 24);
    if (days < 7) return `hace ${days} d`;
    return new Intl.DateTimeFormat("es", {
      day: "numeric",
      month: "short",
    }).format(new Date(time));
  }

  function formatFullDate(isoDate) {
    const date = new Date(isoDate);
    if (Number.isNaN(date.getTime())) return "";
    return new Intl.DateTimeFormat("es", {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  }

  function formatShortDate(isoDate) {
    const date = new Date(isoDate);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("es", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(date);
  }

  function humanizeRepoName(name) {
    return String(name || "")
      .replace(/[._-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .replace(/\b\p{L}/gu, (letter) => letter.toUpperCase());
  }

  function foldText(value) {
    return String(value || "")
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  }

  function hashCode(value) {
    let hash = 0;
    const text = String(value || "");
    for (let index = 0; index < text.length; index += 1) {
      hash = (hash << 5) - hash + text.charCodeAt(index);
      hash |= 0;
    }
    return Math.abs(hash);
  }

  function avatarTone(project) {
    return `avatar-tone-${hashCode(`${project.owner}/${project.repo}`) % 6}`;
  }

  function projectInitial(project) {
    return String(project.name || project.repo || "G").trim().charAt(0) || "G";
  }

  function normalizeProjectIcon(icon) {
    if (!icon || typeof icon !== "object") return null;

    const dataUrl =
      typeof icon.dataUrl === "string" && /^data:image\//i.test(icon.dataUrl)
        ? icon.dataUrl
        : "";
    let remoteUrl = "";
    if (typeof icon.remoteUrl === "string") {
      try {
        const parsed = new URL(icon.remoteUrl);
        if (parsed.protocol === "https:") remoteUrl = parsed.href;
      } catch {
        remoteUrl = "";
      }
    }
    const sourcePath = String(icon.sourcePath || "")
      .replace(/^\/+/, "")
      .replace(/\\/g, "/");
    const updatedAt = icon.updatedAt || null;

    if (!dataUrl && !remoteUrl && !sourcePath) return null;
    return { dataUrl, remoteUrl, sourcePath, updatedAt };
  }

  function projectSiteBase(project) {
    const raw =
      (project.pages && (project.pages.url || project.pages.expectedUrl)) || "";
    if (!raw) return "";

    try {
      const url = new URL(raw);
      if (url.protocol !== "https:") return "";
      url.hash = "";
      url.search = "";
      if (!url.pathname.endsWith("/")) url.pathname += "/";
      return url.href;
    } catch {
      return "";
    }
  }

  function joinSiteAssetUrl(base, path) {
    if (!base) return "";
    const cleanPath = String(path || "")
      .replace(/^\/+/, "")
      .split("/")
      .map((part) => {
        let decoded = part;
        try {
          decoded = decodeURIComponent(part);
        } catch {
          decoded = part;
        }
        return encodeURIComponent(decoded);
      })
      .join("/");
    return cleanPath ? `${base}${cleanPath}` : "";
  }

  function getProjectIconCandidates(project) {
    const candidates = [];
    const icon = project.icon || {};

    if (icon.dataUrl) candidates.push(icon.dataUrl);
    if (icon.remoteUrl) candidates.push(icon.remoteUrl);

    const base = projectSiteBase(project);
    if (base) {
      if (icon.sourcePath) {
        const sourceUrl = joinSiteAssetUrl(base, icon.sourcePath);
        if (sourceUrl) candidates.push(sourceUrl);
      }
      for (const path of COMMON_ICON_PATHS) {
        candidates.push(`${base}${path}`);
      }
    }

    return Array.from(new Set(candidates.filter(Boolean)));
  }

  function projectAvatarHTML(project) {
    const candidates = getProjectIconCandidates(project);
    const [first, ...rest] = candidates;

    return `
      <span class="project-avatar ${avatarTone(project)}" aria-hidden="true">
        <span class="avatar-initial">${escapeHTML(projectInitial(project))}</span>
        ${
          first
            ? `<img class="avatar-image" src="${escapeHTML(
                first
              )}" data-favicon-candidates="${escapeHTML(
                JSON.stringify(rest)
              )}" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
            : ""
        }
      </span>
    `;
  }

  function updateProjectAvatarInDom(project) {
    const card = $$(".project-card").find(
      (element) => element.dataset.projectCard === project.id
    );
    const avatar = card && $(".project-avatar", card);
    if (avatar) avatar.outerHTML = projectAvatarHTML(project);
  }

  function closeAllProjectMenus() {
    $$(".card-menu.is-open").forEach((menu) => menu.classList.remove("is-open"));
    $$(".project-menu-toggle[aria-expanded='true']").forEach((button) => {
      button.setAttribute("aria-expanded", "false");
    });
    state.openMenu = null;
  }

  function setButtonLoading(button, loading) {
    if (!button) return;
    button.disabled = loading;
    button.classList.toggle("is-loading", loading);
    button.setAttribute("aria-busy", loading ? "true" : "false");
  }

  function showToast(title, message = "", type = "success", timeout = 4800) {
    const container = $("#toast-root");
    if (!container) return;
    const toastId = uniqueId("toast");
    const toast = document.createElement("div");
    toast.className = `toast${type === "error" ? " toast--error" : ""}`;
    toast.setAttribute("role", type === "error" ? "alert" : "status");
    toast.dataset.toastId = toastId;
    toast.innerHTML = `
      <span class="toast-icon">${icon(type === "error" ? "alert" : "check")}</span>
      <div class="toast-content">
        <strong>${escapeHTML(title)}</strong>
        ${message ? `<span>${escapeHTML(message)}</span>` : ""}
      </div>
      <button class="toast-close" type="button" data-action="dismiss-toast" data-toast-id="${toastId}" aria-label="Cerrar aviso">
        ${icon("x")}
      </button>
    `;
    container.appendChild(toast);

    while (container.children.length > 3) {
      container.firstElementChild.remove();
    }

    const remove = () => {
      if (!toast.isConnected) return;
      toast.classList.add("is-leaving");
      setTimeout(() => toast.remove(), 190);
    };

    const timer = setTimeout(remove, timeout);
    toast.querySelector("[data-action='dismiss-toast']").addEventListener("click", () => {
      clearTimeout(timer);
      remove();
    });
  }

  async function copyText(value, successMessage = "Copiado al portapapeles") {
    const text = String(value || "");
    if (!text) return;

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const textarea = document.createElement("textarea");
        textarea.value = text;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.opacity = "0";
        textarea.style.pointerEvents = "none";
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand("copy");
        textarea.remove();
      }
      showToast("Listo", successMessage);
    } catch {
      showToast("No se pudo copiar", "Selecciona el enlace y cópialo manualmente.", "error");
    }
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function readJSON(storage, key, fallback) {
    try {
      const raw = storage.getItem(key);
      if (!raw) return fallback;
      const value = JSON.parse(raw);
      return value == null ? fallback : value;
    } catch {
      return fallback;
    }
  }

  function writeJSON(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  function warnStorageOnce() {
    if (storageWarningShown) return;
    storageWarningShown = true;
    showToast(
      "No se pudo guardar en este navegador",
      "El almacenamiento local está lleno o bloqueado. La sesión funciona, pero la configuración podría perderse.",
      "error",
      7000
    );
  }

  /* ============================================================
     Persistencia
     ============================================================ */

  function loadState() {
    const projects = readJSON(localStorage, STORAGE_KEYS.projects, []);
    if (Array.isArray(projects)) {
      const ids = new Set();
      state.projects = projects
        .filter((project) => {
          if (!project || typeof project !== "object") return false;
          if (!project.id || !project.owner || !project.repo) return false;
          if (ids.has(project.id)) return false;
          ids.add(project.id);
          return true;
        })
        .map(normalizeProject);
    }

    const activity = readJSON(localStorage, STORAGE_KEYS.activity, []);
    if (Array.isArray(activity)) {
      state.activity = activity
        .filter((entry) => entry && entry.id && entry.at && entry.title)
        .slice(0, 80);
    }

    const prefs = readJSON(localStorage, STORAGE_KEYS.prefs, null);
    if (prefs && typeof prefs === "object") {
      state.prefs = {
        theme: prefs.theme === "dark" ? "dark" : "light",
        rememberByDefault: Boolean(prefs.rememberByDefault),
        lastLogin: typeof prefs.lastLogin === "string" ? prefs.lastLogin : "",
      };
    }

    loadTokenVault();

    // Elimina tokens huérfanos de proyectos que ya no existen.
    const projectIds = new Set(state.projects.map((project) => project.id));
    const staleIds = Object.keys(state.tokens).filter((id) => !projectIds.has(id));
    if (staleIds.length > 0) {
      staleIds.forEach((id) => {
        delete state.tokens[id];
      });
      persistTokensToStorage();
    }
  }

  function normalizeProject(project) {
    const pages = project.pages && typeof project.pages === "object" ? project.pages : {};
    const lastDeploy =
      project.lastDeploy && typeof project.lastDeploy === "object"
        ? project.lastDeploy
        : project.lastDeployAt
          ? { at: project.lastDeployAt, files: 0, bytes: 0 }
          : null;

    return {
      id: String(project.id),
      name: String(project.name || humanizeRepoName(project.repo) || project.repo),
      owner: String(project.owner),
      repo: String(project.repo),
      repoUrl:
        project.repoUrl || `https://github.com/${project.owner}/${project.repo}`,
      branch: project.branch || "main",
      isPrivate: Boolean(project.isPrivate),
      createdAt: project.createdAt || nowISO(),
      updatedAt: project.updatedAt || project.createdAt || nowISO(),
      lastDeployAt: project.lastDeployAt || (lastDeploy && lastDeploy.at) || null,
      lastDeploy,
      pages: {
        enabled: Boolean(pages.enabled),
        url: typeof pages.url === "string" ? pages.url : "",
        expectedUrl: typeof pages.expectedUrl === "string" ? pages.expectedUrl : "",
        status: typeof pages.status === "string" ? pages.status : "",
        buildStatus: typeof pages.buildStatus === "string" ? pages.buildStatus : "",
        sourceBranch: typeof pages.sourceBranch === "string" ? pages.sourceBranch : "",
        updatedAt: pages.updatedAt || null,
      },
      pagesError: typeof project.pagesError === "string" ? project.pagesError : "",
      lastError: typeof project.lastError === "string" ? project.lastError : "",
      lastErrorAt: project.lastErrorAt || null,
      icon: normalizeProjectIcon(project.icon),
    };
  }

  function loadTokenVault() {
    const session = readJSON(sessionStorage, STORAGE_KEYS.tokensSession, {});
    const local = readJSON(localStorage, STORAGE_KEYS.tokensLocal, {});
    const vault = {};

    if (session && typeof session === "object") {
      for (const [id, token] of Object.entries(session)) {
        if (typeof token === "string" && token.trim()) {
          vault[id] = { token: token.trim(), persisted: false };
        }
      }
    }

    if (local && typeof local === "object") {
      for (const [id, token] of Object.entries(local)) {
        if (typeof token === "string" && token.trim()) {
          vault[id] = { token: token.trim(), persisted: true };
        }
      }
    }

    state.tokens = vault;
  }

  function persistTokensToStorage() {
    const local = {};
    const session = {};

    for (const [id, value] of Object.entries(state.tokens)) {
      if (!value || !value.token) continue;
      if (value.persisted) local[id] = value.token;
      else session[id] = value.token;
    }

    const localOk = writeJSON(localStorage, STORAGE_KEYS.tokensLocal, local);
    const sessionOk = writeJSON(sessionStorage, STORAGE_KEYS.tokensSession, session);

    if (!sessionOk) {
      showToast(
        "No se pudo guardar el token",
        "El almacenamiento de esta pestaña está bloqueado.",
        "error"
      );
    }

    return localOk;
  }

  function saveProjects() {
    const ok = writeJSON(localStorage, STORAGE_KEYS.projects, state.projects);
    if (!ok) warnStorageOnce();
    return ok;
  }

  function saveActivity() {
    const ok = writeJSON(localStorage, STORAGE_KEYS.activity, state.activity.slice(0, 80));
    if (!ok) warnStorageOnce();
    return ok;
  }

  function savePrefs() {
    const ok = writeJSON(localStorage, STORAGE_KEYS.prefs, state.prefs);
    if (!ok) warnStorageOnce();
    return ok;
  }

  function getProjectToken(projectId) {
    return state.tokens[projectId] || null;
  }

  function saveTokenForProject(projectId, token, remember) {
    const cleanToken = String(token || "").trim();
    if (!cleanToken) return { ok: false, persisted: false };

    const local = readJSON(localStorage, STORAGE_KEYS.tokensLocal, {});
    const session = readJSON(sessionStorage, STORAGE_KEYS.tokensSession, {});

    delete local[projectId];
    delete session[projectId];

    let persisted = Boolean(remember);
    if (persisted) {
      local[projectId] = cleanToken;
      const ok = writeJSON(localStorage, STORAGE_KEYS.tokensLocal, local);
      if (!ok) {
        persisted = false;
        session[projectId] = cleanToken;
        writeJSON(sessionStorage, STORAGE_KEYS.tokensSession, session);
      } else {
        writeJSON(sessionStorage, STORAGE_KEYS.tokensSession, session);
      }
    } else {
      session[projectId] = cleanToken;
      writeJSON(sessionStorage, STORAGE_KEYS.tokensSession, session);
      writeJSON(localStorage, STORAGE_KEYS.tokensLocal, local);
    }

    state.tokens[projectId] = { token: cleanToken, persisted };
    if (!persisted && remember) {
      showToast(
        "Token guardado solo en esta sesión",
        "No se pudo escribir en el almacenamiento persistente del navegador.",
        "error"
      );
    }
    return { ok: true, persisted };
  }

  function removeTokenForProject(projectId) {
    delete state.tokens[projectId];

    const local = readJSON(localStorage, STORAGE_KEYS.tokensLocal, {});
    const session = readJSON(sessionStorage, STORAGE_KEYS.tokensSession, {});
    delete local[projectId];
    delete session[projectId];
    writeJSON(localStorage, STORAGE_KEYS.tokensLocal, local);
    writeJSON(sessionStorage, STORAGE_KEYS.tokensSession, session);
  }

  function forgetAllTokens() {
    state.tokens = {};
    writeJSON(localStorage, STORAGE_KEYS.tokensLocal, {});
    writeJSON(sessionStorage, STORAGE_KEYS.tokensSession, {});
  }

  function hasAnyToken() {
    return Object.keys(state.tokens).length > 0;
  }

  function addActivity(type, title, detail, projectId = null) {
    state.activity.unshift({
      id: uniqueId("act"),
      type,
      title: String(title || "").slice(0, 160),
      detail: String(detail || "").slice(0, 240),
      projectId,
      at: nowISO(),
    });
    state.activity = state.activity.slice(0, 80);
    saveActivity();
  }

  /* ============================================================
     Estado derivado
     ============================================================ */

  function getProjectStatus(project) {
    if (project.pages && project.pages.enabled) {
      const buildStatus = project.pages.buildStatus;
      if (buildStatus === "errored") {
        return { key: "warning", label: "Revisar Pages", className: "warning" };
      }
      const deployedRecently =
        project.lastDeployAt &&
        Date.now() - new Date(project.lastDeployAt).getTime() < 150000;
      if (
        (buildStatus === "building" || buildStatus === "queued") &&
        deployedRecently
      ) {
        return { key: "building", label: "Publicando", className: "building" };
      }
      return { key: "live", label: "Publicada", className: "live" };
    }

    if (project.lastDeployAt) {
      return { key: "ready", label: "Pages pendiente", className: "warning" };
    }

    return { key: "draft", label: "Sin desplegar", className: "draft" };
  }

  function getFilteredProjects() {
    const query = foldText(state.query.trim());

    return state.projects.filter((project) => {
      const matchesFilter =
        state.filter === "all" ||
        (state.filter === "live" && project.pages && project.pages.enabled) ||
        (state.filter === "unpublished" && !(project.pages && project.pages.enabled));

      if (!matchesFilter) return false;
      if (!query) return true;

      const haystack = foldText(
        [
          project.name,
          project.owner,
          project.repo,
          `${project.owner}/${project.repo}`,
          project.pages && project.pages.url,
        ]
          .filter(Boolean)
          .join(" ")
      );
      return haystack.includes(query);
    });
  }

  function getLastDeployment() {
    return state.projects
      .filter((project) => project.lastDeployAt)
      .sort((a, b) => new Date(b.lastDeployAt) - new Date(a.lastDeployAt))[0];
  }

  function getFilesInLastDeploy() {
    return state.projects.reduce((total, project) => {
      if (!project.lastDeployAt || !project.lastDeploy) return total;
      return total + (Number(project.lastDeploy.files) || 0);
    }, 0);
  }

  function pagesStatusLabel(status) {
    const labels = {
      built: "Publicado",
      building: "Compilando",
      queued: "En cola",
      errored: "Con error",
      blocked: "Pendiente",
    };
    return labels[status] || "En curso";
  }

  /* ============================================================
     Render principal
     ============================================================ */

  function renderAll() {
    renderNavigation();
    renderStats();
    renderProjects();
    renderActivities();
    renderSidebarVault();
  }

  function renderNavigation() {
    const count = state.projects.length;
    const navCount = $("#nav-project-count");
    if (navCount) navCount.textContent = String(count);
    const dot = $("#nav-activity-dot");
    if (dot) dot.hidden = state.activity.length === 0;
  }

  function renderStats() {
    const statProjects = $("#stat-projects");
    const statLive = $("#stat-live");
    const statFiles = $("#stat-files");
    const statLast = $("#stat-last");
    const statLastHint = $("#stat-last-hint");
    if (!statProjects || !statLive || !statFiles || !statLast) return;

    const liveCount = state.projects.filter(
      (project) => project.pages && project.pages.enabled
    ).length;
    const files = getFilesInLastDeploy();
    const last = getLastDeployment();

    statProjects.textContent = formatNumber(state.projects.length);
    statLive.textContent = formatNumber(liveCount);
    statFiles.textContent = formatNumber(files);

    if (last) {
      statLast.textContent = timeAgo(last.lastDeployAt);
      statLast.title = formatFullDate(last.lastDeployAt);
      statLastHint.textContent = `en ${last.name}`;
    } else {
      statLast.textContent = "Aún no hay";
      statLast.removeAttribute("title");
      statLastHint.textContent = "tu primer deploy te espera";
    }
  }

  function renderProjects() {
    const grid = $("#projects-grid");
    const empty = $("#empty-state");
    const noResults = $("#no-results");
    const count = $("#projects-count");
    if (!grid || !empty || !noResults) return;

    const totalProjects = state.projects.length;
    const filtered = getFilteredProjects();
    const hasQuery = Boolean(state.query.trim());
    const hasFilter = state.filter !== "all";

    if (count) count.textContent = String(filtered.length);

    if (totalProjects === 0 && !hasQuery && !hasFilter) {
      grid.innerHTML = "";
      grid.hidden = true;
      empty.hidden = false;
      noResults.hidden = true;
      state.openMenu = null;
      return;
    }

    empty.hidden = true;

    if (filtered.length === 0) {
      grid.innerHTML = "";
      grid.hidden = true;
      noResults.hidden = false;
      const title = $("#no-results-title");
      const copy = $("#no-results-copy");

      if (title && copy) {
        if (hasQuery) {
          title.textContent = "No encontramos esa página";
          copy.textContent = "Prueba con otro nombre, repositorio o URL.";
        } else if (state.filter === "live") {
          title.textContent = "Todavía no hay páginas publicadas";
          copy.textContent = "Cuando GitHub Pages esté activo, el sitio va a aparecer acá.";
        } else if (state.filter === "unpublished") {
          title.textContent = "No hay páginas sin publicar";
          copy.textContent = "Todas las páginas conectadas ya están publicadas en GitHub Pages.";
        } else {
          title.textContent = "Todavía no hay páginas";
          copy.textContent = "Conecta un repositorio para empezar a publicar.";
        }
      }

      state.openMenu = null;
      return;
    }

    noResults.hidden = true;
    grid.hidden = false;
    grid.innerHTML =
      filtered.map(projectCardHTML).join("") +
      `
      <button class="new-project-card" type="button" data-action="new-page">
        <span class="new-project-icon">${icon("plus")}</span>
        <strong>Agregar otra página</strong>
        <span>Conecta un repositorio nuevo y sube su carpeta.</span>
      </button>
    `;
    state.openMenu = null;
  }

  function projectCardHTML(project) {
    const status = getProjectStatus(project);
    const hasSite = Boolean(project.pages && project.pages.enabled && project.pages.url);
    const siteUrl = hasSite ? project.pages.url : "";
    const displayUrl = siteUrl
      ? siteUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "")
      : "";
    const lastAt = project.lastDeployAt;
    const fileCount =
      project.lastDeploy && Number(project.lastDeploy.files) > 0
        ? `${formatNumber(project.lastDeploy.files)} ${pluralize(
            Number(project.lastDeploy.files),
            "archivo",
            "archivos"
          )}`
        : "Sin despliegues";
    const metaPrimary = lastAt
      ? timeAgo(lastAt)
      : `conectada ${timeAgo(project.createdAt)}`;
    const fullDate = lastAt ? formatFullDate(lastAt) : formatFullDate(project.createdAt);
    const repoUrl = safeExternalUrl(project.repoUrl);
    const pagesUrl = hasSite ? safeExternalUrl(siteUrl) : "#";
    const deployLabel = hasSite ? "Actualizar" : "Desplegar";
    const noSiteLabel = project.lastDeployAt
      ? "Código en GitHub · Pages pendiente"
      : "Sin sitio publicado todavía";
    const expectedPagesUrl =
      (project.pages && project.pages.expectedUrl) ||
      API.buildPagesUrl(project.owner, project.repo);
    const expectedDisplayUrl = expectedPagesUrl
      .replace(/^https?:\/\//i, "")
      .replace(/\/$/, "");
    const pagesPending = !hasSite && Boolean(project.lastDeployAt);

    return `
      <article class="project-card" data-project-card="${escapeHTML(project.id)}">
        <div class="project-card-top">
          ${projectAvatarHTML(project)}
          <span class="project-status project-status--${status.className}">${escapeHTML(
            status.label
          )}</span>
          <div class="project-menu-wrap">
            <button class="icon-button project-menu-toggle" type="button" data-action="toggle-project-menu" data-id="${escapeHTML(
              project.id
            )}" aria-label="Opciones de ${escapeHTML(
              project.name
            )}" aria-haspopup="true" aria-expanded="false">
              ${icon("more")}
            </button>
            <div class="card-menu" id="card-menu-${escapeHTML(project.id)}" role="menu">
              <a href="${repoUrl}" target="_blank" rel="noopener noreferrer" role="menuitem">
                ${icon("github")} Abrir repositorio
              </a>
              ${
                hasSite
                  ? `<a href="${pagesUrl}" target="_blank" rel="noopener noreferrer" role="menuitem">
                      ${icon("arrow-up-right")} Visitar sitio
                    </a>`
                  : ""
              }
              ${
                hasSite
                  ? `<button type="button" data-action="copy" data-copy="${escapeHTML(
                      siteUrl
                    )}" role="menuitem">
                      ${icon("copy")} Copiar URL
                    </button>
                    <button type="button" data-action="show-qr" data-id="${escapeHTML(
                      project.id
                    )}" role="menuitem">
                      ${icon("qr")} Código QR
                    </button>`
                  : ""
              }
              <button type="button" data-action="update-token" data-id="${escapeHTML(
                project.id
              )}" role="menuitem">
                ${icon("key")} Actualizar token
              </button>
              ${
                pagesPending
                  ? `<button type="button" data-action="pages-help" data-id="${escapeHTML(
                      project.id
                    )}" role="menuitem">
                      ${icon("book")} Cómo activar Pages
                    </button>`
                  : ""
              }
              <a href="${safeExternalUrl(
                `${project.repoUrl}/settings/pages`
              )}" target="_blank" rel="noopener noreferrer" role="menuitem">
                ${icon("settings")} Ajustes de Pages
              </a>
              <span class="card-menu-separator" role="separator"></span>
              <button type="button" class="menu-danger" data-action="delete-project" data-id="${escapeHTML(
                project.id
              )}" role="menuitem">
                ${icon("trash")} Eliminar de GitStore
              </button>
            </div>
          </div>
        </div>

        <div class="project-identity">
          <h3 class="project-name" title="${escapeHTML(project.name)}">${escapeHTML(
            project.name
          )}</h3>
          <a class="repo-link" href="${repoUrl}" target="_blank" rel="noopener noreferrer" title="Abrir repositorio en GitHub">
            ${icon("github")} ${escapeHTML(project.owner)}/${escapeHTML(project.repo)}
          </a>
        </div>

        ${
          hasSite
            ? `<div class="project-site">
                ${icon("globe")}
                <a href="${pagesUrl}" target="_blank" rel="noopener noreferrer" title="Abrir ${escapeHTML(
                  siteUrl
                )}">${escapeHTML(displayUrl)}</a>
                <button class="site-copy" type="button" data-action="copy" data-copy="${escapeHTML(
                  siteUrl
                )}" aria-label="Copiar URL del sitio" title="Copiar URL">
                  ${icon("copy")}
                </button>
              </div>`
            : pagesPending
              ? `<div class="project-site project-site--pending">
                  ${icon("alert")}
                  <a href="${safeExternalUrl(
                    expectedPagesUrl
                  )}" target="_blank" rel="noopener noreferrer" title="Pages todavía está pendiente. Actívalo en los ajustes del repositorio y luego abre esta URL.">${escapeHTML(
                    expectedDisplayUrl
                  )}</a>
                  <button class="site-copy" type="button" data-action="copy" data-copy="${escapeHTML(
                    expectedPagesUrl
                  )}" aria-label="Copiar la URL de Pages" title="Copiar URL de Pages">
                    ${icon("copy")}
                  </button>
                </div>`
              : `<div class="project-no-site">${icon("globe")} ${escapeHTML(
                  noSiteLabel
                )}</div>`
        }

        <div class="project-card-bottom">
          <div class="project-meta">
            <span title="${escapeHTML(fullDate)}">${icon("clock")} ${escapeHTML(
              metaPrimary
            )}</span>
            <span>${icon("file")} ${escapeHTML(fileCount)}${
              project.branch ? ` · ${escapeHTML(project.branch)}` : ""
            }</span>
          </div>
          <button class="btn btn--primary project-deploy" type="button" data-action="deploy" data-id="${escapeHTML(
            project.id
          )}">
            ${icon("upload")} ${deployLabel}
          </button>
          ${
            hasSite
              ? `<a class="icon-button project-open" href="${pagesUrl}" target="_blank" rel="noopener noreferrer" aria-label="Abrir sitio de ${escapeHTML(
                  project.name
                )}" title="Abrir sitio">${icon("arrow-up-right")}</a>`
              : ""
          }
        </div>
      </article>
    `;
  }

  function activityItemHTML(entry) {
    const meta = ACTIVITY_META[entry.type] || { icon: "pulse", className: "" };
    return `
      <div class="activity-item">
        <span class="activity-icon activity-icon--${meta.className}">${icon(meta.icon)}</span>
        <div class="activity-main">
          <div class="activity-title">${escapeHTML(entry.title)}</div>
          ${entry.detail ? `<div class="activity-detail" title="${escapeHTML(entry.detail)}">${escapeHTML(entry.detail)}</div>` : ""}
        </div>
        <time class="activity-time" datetime="${escapeHTML(entry.at)}" title="${escapeHTML(
          formatFullDate(entry.at)
        )}">${escapeHTML(timeAgo(entry.at))}</time>
      </div>
    `;
  }

  function renderActivities() {
    const recentSection = $("#recent-section");
    const recent = $("#recent-activity");
    const full = $("#full-activity");
    const empty = $("#activity-empty");
    const clearButton = $("#clear-activity-button");
    const hasActivity = state.activity.length > 0;

    if (recentSection && recent) {
      recentSection.hidden = !hasActivity;
      recent.innerHTML = state.activity.slice(0, 4).map(activityItemHTML).join("");
    }

    if (full && empty) {
      full.innerHTML = state.activity.map(activityItemHTML).join("");
      full.hidden = !hasActivity;
      empty.hidden = hasActivity;
    }

    if (clearButton) clearButton.hidden = !hasActivity;
  }

  function renderSidebarVault() {
    const button = $("#forget-tokens-button");
    if (!button) return;
    const count = Object.keys(state.tokens).length;
    button.hidden = count === 0;
    button.textContent =
      count === 1 ? "Olvidar el token guardado" : `Olvidar los ${count} tokens guardados`;
  }

  /* ============================================================
     Navegación y tema
     ============================================================ */

  function applyTheme(theme) {
    const finalTheme = theme === "dark" ? "dark" : "light";
    root.dataset.theme = finalTheme;
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", finalTheme === "dark" ? "#0e110d" : "#141814");
    const button = $("[data-action='toggle-theme']");
    if (button) {
      button.setAttribute(
        "aria-label",
        finalTheme === "dark" ? "Activar tema claro" : "Activar tema oscuro"
      );
      button.title = finalTheme === "dark" ? "Activar tema claro" : "Activar tema oscuro";
    }
  }

  function toggleTheme() {
    const next = root.dataset.theme === "dark" ? "light" : "dark";
    state.prefs.theme = next;
    applyTheme(next);
    savePrefs();
  }

  function route(scrollToTop = true) {
    const raw = window.location.hash.replace(/^#\/?/, "").trim();
    const view = ["panel", "actividad", "guia"].includes(raw) ? raw : "panel";
    const labels = {
      panel: "Panel",
      actividad: "Actividad",
      guia: "Guía rápida",
    };

    state.view = view;

    $$(".view").forEach((section) => {
      section.hidden = section.id !== `view-${view}`;
    });

    $$("[data-nav]").forEach((link) => {
      const active = link.dataset.nav === view;
      link.classList.toggle("is-active", active);
      if (active) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });

    const breadcrumb = $("#breadcrumb-current");
    if (breadcrumb) breadcrumb.textContent = labels[view];

    const search = $("#topbar-search");
    if (search) search.hidden = view !== "panel";

    document.title =
      view === "panel"
        ? "GitStore · Publica tus páginas en GitHub"
        : view === "actividad"
          ? "Actividad · GitStore"
          : "Guía rápida · GitStore";

    closeMobileNav();
    closeAllProjectMenus();

    if (scrollToTop) window.scrollTo({ top: 0, behavior: "auto" });
  }

  function openMobileNav() {
    const sidebar = $("#sidebar");
    const backdrop = $("#mobile-backdrop");
    const button = $("[data-action='toggle-mobile-nav']");
    if (!sidebar || !backdrop) return;

    state.mobileOpen = true;
    sidebar.classList.add("is-open");
    backdrop.hidden = false;
    if (button) button.setAttribute("aria-expanded", "true");
    syncBodyLock();
    requestAnimationFrame(() => {
      const firstLink = sidebar.querySelector("a, button");
      if (firstLink) firstLink.focus({ preventScroll: true });
    });
  }

  function closeMobileNav() {
    const sidebar = $("#sidebar");
    const backdrop = $("#mobile-backdrop");
    const button = $("[data-action='toggle-mobile-nav']");
    if (!sidebar || !backdrop) return;

    if (!state.mobileOpen) {
      backdrop.hidden = true;
      return;
    }

    state.mobileOpen = false;
    sidebar.classList.remove("is-open");
    backdrop.hidden = true;
    if (button) {
      button.setAttribute("aria-expanded", "false");
      if (window.innerWidth <= 900) button.focus({ preventScroll: true });
    }
    syncBodyLock();
  }

  function toggleMobileNav() {
    if (state.mobileOpen) closeMobileNav();
    else openMobileNav();
  }

  /* ============================================================
     Bloqueo de scroll / foco
     ============================================================ */

  function hasModalOverlay() {
    return Boolean(state.deploy || state.modal);
  }

  function syncBodyLock() {
    const locked = Boolean(state.drawerOpen || state.deploy || state.modal);
    document.body.classList.toggle("is-locked", locked || state.mobileOpen);

    const app = $(".app-shell");
    if (app) {
      if (locked) app.setAttribute("inert", "");
      else app.removeAttribute("inert");
    }
  }

  function rememberFocus() {
    const active = document.activeElement;
    if (
      active &&
      active !== document.body &&
      active !== document.documentElement &&
      !active.closest("[inert]")
    ) {
      state.lastFocused = active;
    }
  }

  function restoreFocus(fallback = null) {
    let element = state.lastFocused;
    state.lastFocused = null;
    if (!element || !element.isConnected || typeof element.focus !== "function") {
      element = fallback;
    }
    if (!element || !element.isConnected || typeof element.focus !== "function") return;
    requestAnimationFrame(() => {
      try {
        element.focus({ preventScroll: true });
      } catch {
        // sin foco
      }
    });
  }

  function getActiveDialog() {
    return $(".drawer[role='dialog']") || $(".modal[role='dialog']");
  }

  function trapFocus(event) {
    const dialog = getActiveDialog();
    if (!dialog) return;

    const focusable = $$(
      "a[href], button:not([disabled]), input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])",
      dialog
    ).filter((element) => element.offsetParent !== null || element === document.activeElement);

    if (focusable.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];

    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  /* ============================================================
     Drawer de creación
     ============================================================ */

  function openCreateDrawer() {
    if (state.deploy && state.deploy.running) {
      showToast("Espera un momento", "El despliegue actual todavía está en curso.", "error");
      return;
    }

    closeMobileNav();
    closeAllProjectMenus();
    if (state.modal) closeSmallModal();
    if (state.deploy) closeDeployModal();

    rememberFocus();
    state.drawerOpen = true;
    const drawerRoot = $("#drawer-root");
    if (!drawerRoot) return;

    const remembered = Boolean(state.prefs.rememberByDefault);

    drawerRoot.innerHTML = `
      <div class="overlay" data-action="close-drawer"></div>
      <aside class="drawer" role="dialog" aria-modal="true" aria-labelledby="create-drawer-title" tabindex="-1">
        <div class="drawer-head">
          <div>
            <p class="eyebrow"><span class="eyebrow-line"></span> Nueva página</p>
            <h2 id="create-drawer-title">Conecta tu repositorio</h2>
            <p>Pega la URL del repositorio y un token con acceso. Si el repositorio no existe, lo creamos como público para que Pages funcione.</p>
          </div>
          <button class="icon-button" type="button" data-action="close-drawer" aria-label="Cerrar">
            ${icon("x")}
          </button>
        </div>

        <form id="create-form" novalidate>
          <div class="drawer-body">
            <div class="form-stack">
              <div class="field">
                <label class="field-label" for="create-name">Nombre de la página <span>opcional</span></label>
                <div class="input-shell">
                  ${icon("sparkles")}
                  <input id="create-name" name="name" type="text" maxlength="60" placeholder="Mi portafolio" autocomplete="off" spellcheck="false">
                </div>
                <p class="field-hint">Solo se usa para mostrarla en este panel.</p>
              </div>

              <div class="field">
                <label class="field-label" for="create-repo">Repositorio de GitHub</label>
                <div class="input-shell">
                  ${icon("github")}
                  <input id="create-repo" name="repo" type="text" placeholder="https://github.com/usuario/mi-pagina" autocomplete="off" spellcheck="false" autocapitalize="off" required>
                </div>
                <p class="field-hint">Puedes pegar la URL o escribir <code>usuario/repositorio</code>.</p>
              </div>

              <div class="field">
                <label class="field-label" for="create-token">Token de acceso personal</label>
                <div class="input-shell">
                  ${icon("key")}
                  <input id="create-token" name="token" type="password" placeholder="ghp_… o github_pat_…" autocomplete="off" spellcheck="false" required>
                  <button class="input-action" type="button" data-action="toggle-token-visibility" data-target="create-token" aria-label="Mostrar token" title="Mostrar token">
                    ${icon("eye")}
                  </button>
                </div>
                <p class="field-hint">Necesita permisos de escritura en Contents y Pages. <a href="https://github.com/settings/tokens/new?scopes=repo&amp;description=GitStore" target="_blank" rel="noopener noreferrer">Crear token en GitHub ↗</a></p>
              </div>

              <div class="field">
                <span class="field-label">Si el repositorio no existe</span>
                <div class="segmented">
                  <label>
                    <input type="radio" name="visibility" value="public" checked>
                    ${icon("globe")}
                    <span>Público<small>GitHub Pages gratis</small></span>
                  </label>
                  <label>
                    <input type="radio" name="visibility" value="private">
                    ${icon("lock")}
                    <span>Privado<small>Requiere plan de pago</small></span>
                  </label>
                </div>
                <p class="field-hint">Los repositorios públicos pueden usar Pages sin costo. En repos privados depende de tu plan de GitHub.</p>
              </div>

              <label class="checkbox-row">
                <input type="checkbox" name="remember" id="create-remember" ${remembered ? "checked" : ""}>
                <span><strong>Guardar el token en este dispositivo</strong><br>Se almacena en <code>localStorage</code>. Si lo dejas desactivado, solo vivirá hasta cerrar esta pestaña.</span>
              </label>

              <div class="form-notice">
                ${icon("shield")}
                <span><strong>Directo a GitHub.</strong> El token se envía únicamente a <code>api.github.com</code> desde tu navegador. No hay servidores de GitStore de por medio.</span>
              </div>

              <div class="form-error" id="create-form-error" hidden></div>
            </div>
          </div>

          <div class="drawer-footer">
            <button class="btn btn--quiet" type="button" data-action="close-drawer">Cancelar</button>
            <button class="btn btn--primary" type="submit" id="create-submit">
              <span>Crear página</span>
              ${icon("arrow-right")}
            </button>
          </div>
        </form>
      </aside>
    `;

    syncBodyLock();
    requestAnimationFrame(() => {
      const input = $("#create-repo");
      if (input) input.focus({ preventScroll: true });
    });
  }

  function closeDrawer(force = false) {
    if (!state.drawerOpen) return;
    const createForm = $("#create-form");
    if (!force && createForm && createForm.dataset.busy === "true") {
      showToast(
        "Estamos conectando el repositorio",
        "Espera a que termine la comprobación antes de cerrar.",
        "error"
      );
      return;
    }
    state.drawerOpen = false;
    const rootElement = $("#drawer-root");
    if (rootElement) rootElement.innerHTML = "";
    syncBodyLock();
    restoreFocus();
  }

  async function handleCreateSubmit(form) {
    if (form.dataset.busy === "true") return;
    const errorBox = $("#create-form-error", form);
    const submitButton = $("#create-submit", form);
    const formData = new FormData(form);

    const name = String(formData.get("name") || "").trim().slice(0, 60);
    const repoInput = String(formData.get("repo") || "").trim();
    let token = String(formData.get("token") || "").trim();
    const visibility = String(formData.get("visibility") || "public");
    const remember = Boolean(formData.get("remember"));

    hideFormError(errorBox);

    let parsed;
    try {
      parsed = API.parseRepositoryInput(repoInput);
    } catch (error) {
      showFormError(errorBox, error.message);
      $("#create-repo", form).focus();
      return;
    }

    if (!token) {
      showFormError(errorBox, "Escribe el token de GitHub para conectar el repositorio.");
      $("#create-token", form).focus();
      return;
    }

    const duplicate = state.projects.find(
      (project) =>
        project.owner.toLowerCase() === parsed.owner.toLowerCase() &&
        project.repo.toLowerCase() === parsed.repo.toLowerCase()
    );
    if (duplicate) {
      showFormError(
        errorBox,
        "Ese repositorio ya está conectado en GitStore. Ábrelo desde el panel para actualizar su contenido o su token."
      );
      return;
    }

    form.dataset.busy = "true";
    setButtonLoading(submitButton, true);
    hideFormError(errorBox);

    try {
      const client = new API.GitHubClient(token);
      const user = await client.getUser();
      let repoInfo;
      let created = false;

      try {
        repoInfo = await client.getRepository(parsed.owner, parsed.repo);
      } catch (error) {
        if (error.status !== 404) throw error;

        try {
          repoInfo = await client.createRepository(parsed.owner, parsed.repo, {
            isPrivate: visibility === "private",
          });
          created = true;
        } catch (createError) {
          if (createError.status === 422) {
            throw new API.GitHubError(
              "No pudimos acceder a ese repositorio. Puede ser privado o el token no tiene permisos sobre él.",
              {
                status: createError.status,
                code: "repo_not_accessible",
                details: createError.details,
              }
            );
          }
          throw createError;
        }
      }

      if (
        repoInfo.permissions &&
        repoInfo.permissions.push === false
      ) {
        throw new API.GitHubError(
          "El token no tiene permiso de escritura sobre ese repositorio. Usa un token con Contents: Read & write (o el alcance clásico repo).",
          { status: 403, code: "no_push_access" }
        );
      }

      let pagesInfo = null;
      if (!created) {
        try {
          pagesInfo = await client.getPages(parsed.owner, parsed.repo);
        } catch {
          pagesInfo = null;
        }
      }

      const branch = repoInfo.default_branch || "main";
      const derivedName = humanizeRepoName(repoInfo.name || parsed.repo) || parsed.repo;
      const project = normalizeProject({
        id: uniqueId("page"),
        name: name || derivedName,
        owner: parsed.owner,
        repo: parsed.repo,
        repoUrl: repoInfo.html_url || parsed.repoUrl,
        branch,
        isPrivate: Boolean(repoInfo.private),
        createdAt: nowISO(),
        updatedAt: nowISO(),
        pages: pagesInfo
          ? {
              enabled: true,
              url:
                pagesInfo.html_url ||
                API.buildPagesUrl(parsed.owner, parsed.repo),
              expectedUrl:
                pagesInfo.html_url ||
                API.buildPagesUrl(parsed.owner, parsed.repo),
              status: pagesInfo.status || "",
              buildStatus: pagesInfo.status || "",
              sourceBranch:
                (pagesInfo.source && pagesInfo.source.branch) || branch,
              updatedAt: nowISO(),
            }
          : {
              enabled: false,
              url: "",
              expectedUrl: "",
            },
      });

      state.projects.unshift(project);
      saveTokenForProject(project.id, token, remember);
      state.prefs.rememberByDefault = remember;
      state.prefs.lastLogin = user.login || "";
      savePrefs();
      saveProjects();

      addActivity(
        "created",
        created ? "Repositorio creado y conectado" : "Página conectada",
        `${project.owner}/${project.repo}${created ? " · repo público creado" : ""}`,
        project.id
      );

      form.dataset.busy = "false";
      closeDrawer(true);
      renderAll();
      discoverProjectIcon(project);

      showToast(
        created ? "Repositorio creado" : "Página conectada",
        "Ahora sube la carpeta de tu sitio para publicarla en GitHub Pages."
      );

      setTimeout(() => {
        if (!state.drawerOpen && !state.modal && !state.deploy) {
          openDeployModal(project.id);
        }
      }, 260);
    } catch (error) {
      const message = describeError(error, "create");
      showFormError(errorBox, message);
      errorBox.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } finally {
      form.dataset.busy = "false";
      setButtonLoading(submitButton, false);
    }
  }

  /* ============================================================
     Modal de despliegue
     ============================================================ */

  function openDeployModal(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;

    closeMobileNav();
    closeAllProjectMenus();
    if (state.modal) closeSmallModal();

    rememberFocus();
    const stored = getProjectToken(project.id);
    const forceTokenInput = !stored;

    state.deploy = {
      projectId: project.id,
      files: [],
      folderName: "",
      ignored: 0,
      loadingFiles: false,
      selectionError: "",
      formError: "",
      mirror: true,
      forceTokenInput,
      enteredToken: "",
      remember: Boolean(state.prefs.rememberByDefault),
      running: false,
      startedAt: null,
      stepStates: emptyStepStates(),
      stepDetails: {},
      progress: 0,
      uploaded: 0,
      uploadBytes: 0,
      totalBytes: 0,
      result: null,
      error: null,
      warning: false,
    };

    renderDeployModal();
    focusDeployInitial();
  }

  function emptyStepStates() {
    return DEPLOY_STEP_DEFS.reduce((accumulator, step) => {
      accumulator[step.id] = "pending";
      return accumulator;
    }, {});
  }

  function focusDeployInitial() {
    requestAnimationFrame(() => {
      if (!state.deploy || state.deploy.result || state.deploy.error) return;
      if (state.deploy.forceTokenInput) {
        const input = $("#deploy-token");
        if (input) {
          input.focus({ preventScroll: true });
          return;
        }
      }
      const zone = $("#deploy-dropzone");
      if (zone) zone.focus({ preventScroll: true });
    });
  }

  function renderDeployModal() {
    const modalRoot = $("#modal-root");
    const deploy = state.deploy;
    if (!modalRoot || !deploy) return;

    const project = state.projects.find((item) => item.id === deploy.projectId);
    if (!project) {
      closeDeployModal();
      return;
    }

    let content;
    if (deploy.running) {
      content = deployRunningHTML(project);
    } else if (deploy.result) {
      content = deployResultHTML(project);
    } else if (deploy.error) {
      content = deployErrorHTML(project);
    } else {
      content = deploySetupHTML(project);
    }

    modalRoot.innerHTML = `
      <div class="modal-overlay">
        <div class="modal modal--wide" role="dialog" aria-modal="true" aria-labelledby="deploy-modal-title" tabindex="-1">
          ${content}
        </div>
      </div>
    `;
    syncBodyLock();

    if (deploy.running) updateDeployRunningUI();
  }

  function deployHeadHTML(project, options = {}) {
    const { running = false, title = "Subir carpeta" } = options;
    return `
      <div class="modal-head">
        <div>
          <h2 id="deploy-modal-title">${escapeHTML(title)}</h2>
          <p>${escapeHTML(project.owner)}/${escapeHTML(project.repo)} · rama <code>${escapeHTML(
            project.branch
          )}</code></p>
        </div>
        ${
          running
            ? ""
            : `<button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
                ${icon("x")}
              </button>`
        }
      </div>
    `;
  }

  function deployProjectStripHTML(project) {
    return `
      <div class="deploy-project">
        ${projectAvatarHTML(project)}
        <div class="deploy-project-main">
          <strong>${escapeHTML(project.name)}</strong>
          <span>${escapeHTML(project.owner)}/${escapeHTML(project.repo)}</span>
        </div>
        <span class="deploy-branch">${icon("branch")} ${escapeHTML(project.branch)}</span>
      </div>
    `;
  }

  function deploySetupHTML(project) {
    const deploy = state.deploy;
    const stored = getProjectToken(project.id);
    const showTokenField = deploy.forceTokenInput || !stored;
    const hasFiles = deploy.files.length > 0;
    const noIndex =
      hasFiles && !deploy.files.some((entry) => entry.path.toLowerCase() === "index.html");
    const disabled = !hasFiles || deploy.loadingFiles || Boolean(deploy.selectionError);
    const tokenHint = stored
      ? "Se usará el token guardado. Puedes reemplazarlo si cambió."
      : "Se necesita un token con permiso de escritura y Pages.";
    const dropTitle = deploy.selectionError
      ? "Haz clic para elegir la carpeta"
      : "Arrastra tu carpeta aquí";
    const dropCopy = deploy.selectionError
      ? "El selector del sistema no tiene los bloqueos del arrastre"
      : "o haz clic para buscarla en tu equipo";

    return `
      ${deployHeadHTML(project, { title: "Publicar en GitHub Pages" })}
      <div class="modal-body">
        ${deployProjectStripHTML(project)}

        <div id="deploy-credentials">
          ${
            showTokenField
              ? `<div class="field" style="margin-bottom: 14px;">
                  <label class="field-label" for="deploy-token">Token de GitHub <span>${
                    stored ? "reemplazar" : "requerido"
                  }</span></label>
                  <div class="input-shell">
                    ${icon("key")}
                    <input id="deploy-token" type="password" value="${escapeHTML(
                      deploy.enteredToken
                    )}" placeholder="ghp_… o github_pat_…" autocomplete="off" spellcheck="false">
                    <button class="input-action" type="button" data-action="toggle-token-visibility" data-target="deploy-token" aria-label="Mostrar token" title="Mostrar token">
                      ${icon("eye")}
                    </button>
                  </div>
                  <p class="field-hint">${escapeHTML(tokenHint)}</p>
                  <label class="checkbox-row" style="margin-top: 7px;">
                    <input type="checkbox" id="deploy-remember" ${deploy.remember ? "checked" : ""}>
                    <span><strong>Recordar este token en el dispositivo</strong><br>Si no, se guarda solo en esta pestaña.</span>
                  </label>
                  ${
                    stored
                      ? `<button class="text-link text-link--muted" type="button" data-action="cancel-token-change" style="margin-top: 8px; padding: 0;">Usar el token guardado</button>`
                      : ""
                  }
                </div>`
              : `<div class="credential-line">
                  ${icon("key")}
                  <span>Token guardado <strong>en ${
                    stored.persisted ? "este dispositivo" : "esta sesión"
                  }</strong></span>
                  <button type="button" data-action="change-deploy-token">Cambiar</button>
                </div>`
          }
        </div>

        ${
          deploy.loadingFiles
            ? `<div class="dropzone" id="deploy-dropzone" role="button" tabindex="0">
                <span class="dropzone-icon">${icon("folder")}</span>
                <strong>Leyendo la carpeta…</strong>
                <p>Estamos preparando la lista de archivos.</p>
              </div>`
            : hasFiles
              ? selectedFilesHTML()
              : `<div class="dropzone" id="deploy-dropzone" role="button" tabindex="0" aria-label="Elegir la carpeta de tu sitio">
                  <span class="dropzone-icon">${icon("upload")}</span>
                  <strong>${escapeHTML(dropTitle)}</strong>
                  <p>${escapeHTML(dropCopy)}</p>
                  <span class="dropzone-hint">${icon("folder")} HTML, CSS, JS, .py, imágenes y más</span>
                </div>`
        }

        <input class="file-input-hidden" type="file" id="deploy-folder-input" webkitdirectory directory multiple tabindex="-1" aria-hidden="true">

        <div id="deploy-selection-extra">
          ${
            deploy.selectionError
              ? `<div class="form-error" style="margin-top: 10px;">${icon(
                  "alert"
                )}<span>${escapeHTML(deploy.selectionError)}</span></div>`
              : ""
          }
          ${
            noIndex && !deploy.selectionError
              ? `<div class="drop-warning">${icon(
                  "alert"
                )}<span>No encontramos un <code>index.html</code> en la raíz de la carpeta. GitHub Pages mostrará un 404 hasta que lo agregues.</span></div>`
              : ""
          }
          ${
            deploy.ignored > 0
              ? `<p class="field-hint" style="margin-top: 8px;">Se omitieron ${deploy.ignored} ${pluralize(
                  deploy.ignored,
                  "archivo",
                  "archivos"
                )} del sistema o de dependencias.</p>`
              : ""
          }
        </div>

        <div class="deploy-options">
          <label class="checkbox-row">
            <input type="checkbox" id="deploy-mirror" ${deploy.mirror ? "checked" : ""}>
            <span><strong>Reemplazar el contenido del repositorio</strong><br>Los archivos que ya no estén en esta carpeta se eliminarán del repositorio. Recomendado para mantener el sitio igual a tu carpeta.</span>
          </label>
          ${
            hasFiles && !deploy.files.some((entry) => entry.path === ".nojekyll")
              ? `<p class="field-hint" style="margin-left: 24px;">Se agregará <code>.nojekyll</code> automáticamente para que Pages sirva los archivos tal cual.</p>`
              : ""
          }
        </div>

        <div id="deploy-form-error">
          ${
            deploy.formError
              ? `<div class="form-error" style="margin-top: 12px;">${icon(
                  "alert"
                )}<span>${escapeHTML(deploy.formError)}</span></div>`
              : ""
          }
        </div>

        <div class="deploy-submit-row">
          <button class="btn btn--primary" type="button" data-action="start-deploy" id="deploy-start" ${
            disabled ? "disabled" : ""
          }>
            ${icon("upload")}
            <span>Publicar en Pages</span>
          </button>
          <span class="deploy-submit-note">Commit a <strong>${escapeHTML(
            project.branch
          )}</strong><br>y activación de Pages</span>
        </div>
      </div>
    `;
  }

  function selectedFilesHTML() {
    const deploy = state.deploy;
    const totalBytes = deploy.files.reduce((sum, entry) => sum + entry.file.size, 0);
    const autoNoJekyll = !deploy.files.some((entry) => entry.path === ".nojekyll");
    const folderLabel = deploy.folderName || "Carpeta seleccionada";
    const rows = deploy.files
      .slice(0, 30)
      .map(
        (entry) => `
          <div class="file-tree-row">
            ${icon("file")}
            <span title="${escapeHTML(entry.path)}">${escapeHTML(entry.path)}</span>
            <em>${escapeHTML(formatBytes(entry.file.size))}</em>
          </div>
        `
      )
      .join("");

    const more = deploy.files.length - 30;

    return `
      <div class="selected-files">
        <div class="selected-files-head">
          <span class="selected-files-icon">${icon("folder")}</span>
          <div class="selected-files-info">
            <strong title="${escapeHTML(folderLabel)}">${escapeHTML(folderLabel)}</strong>
            <span>${formatNumber(deploy.files.length)} ${pluralize(
              deploy.files.length,
              "archivo",
              "archivos"
            )} · ${formatBytes(totalBytes)}${
              autoNoJekyll ? " · + .nojekyll" : ""
            }</span>
          </div>
          <button class="btn btn--quiet btn--small" type="button" data-action="choose-files">Cambiar</button>
        </div>
        <details class="file-list">
          <summary>Ver archivos ${icon("chevron-down")}</summary>
          <div class="file-tree">
            ${rows}
            ${more > 0 ? `<div class="file-tree-more">y ${formatNumber(more)} más…</div>` : ""}
          </div>
        </details>
      </div>
    `;
  }

  function deployRunningHTML(project) {
    const deploy = state.deploy;
    return `
      ${deployHeadHTML(project, { running: true, title: "Publicando tu página" })}
      <div class="modal-body">
        ${deployProjectStripHTML(project)}
        <div class="deploy-running-head">
          <span class="deploy-orbit">${icon("upload")}</span>
          <h3>Tu sitio está en camino</h3>
          <p id="deploy-progress-label">Preparando el despliegue…</p>
        </div>
        <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(
          deploy.progress
        )}" id="deploy-progressbar">
          <div class="progress-fill" id="deploy-progress-fill" style="width: ${Math.max(
            1,
            Math.round(deploy.progress)
          )}%"></div>
        </div>
        <div class="progress-meta">
          <span id="deploy-progress-count">${formatNumber(deploy.uploaded)} / ${formatNumber(
            deploy.files.length
          )} archivos</span>
          <span id="deploy-progress-percent">${Math.round(deploy.progress)}%</span>
        </div>
        <div class="deploy-steps" id="deploy-steps">
          ${DEPLOY_STEP_DEFS.map((step) => deployStepHTML(step)).join("")}
        </div>
        <p class="deploy-footnote">${icon(
          "lock"
        )} No cierres esta pestaña mientras termina el despliegue.</p>
      </div>
    `;
  }

  function deployStepHTML(step) {
    const deploy = state.deploy;
    const status = deploy.stepStates[step.id] || "pending";
    const stateLabel =
      status === "active"
        ? step.id === "upload"
          ? `${deploy.uploaded}/${deploy.files.length}`
          : "En curso"
        : status === "done"
          ? "Listo"
          : status === "error"
            ? "Error"
            : "En espera";

    return `
      <div class="deploy-step is-${status}" data-step="${step.id}">
        <span class="step-bullet"></span>
        <span class="step-label">${escapeHTML(step.label)}</span>
        <span class="step-state">${escapeHTML(stateLabel)}</span>
      </div>
    `;
  }

  function updateDeployRunningUI() {
    if (!state.deploy || !state.deploy.running) return;
    const deploy = state.deploy;
    const fill = $("#deploy-progress-fill");
    if (fill) fill.style.width = `${Math.max(1, Math.min(100, Math.round(deploy.progress)))}%`;
    const percent = $("#deploy-progress-percent");
    if (percent) percent.textContent = `${Math.round(deploy.progress)}%`;
    const bar = $("#deploy-progressbar");
    if (bar) bar.setAttribute("aria-valuenow", String(Math.round(deploy.progress)));
    const count = $("#deploy-progress-count");
    if (count) {
      count.textContent = `${formatNumber(deploy.uploaded)} / ${formatNumber(
        deploy.files.length
      )} archivos`;
    }

    const label = $("#deploy-progress-label");
    if (label) {
      const activeStep = DEPLOY_STEP_DEFS.find(
        (step) => deploy.stepStates[step.id] === "active"
      );
      if (activeStep) {
        if (activeStep.id === "upload") {
          label.textContent = `Subiendo ${formatNumber(deploy.uploaded)} de ${formatNumber(
            deploy.files.length
          )} archivos…`;
        } else if (activeStep.id === "repo") {
          label.textContent = "Verificando el repositorio y la rama…";
        } else if (activeStep.id === "commit") {
          label.textContent = "Creando el commit y moviendo la rama…";
        } else if (activeStep.id === "pages") {
          label.textContent = "Activando GitHub Pages…";
        } else {
          label.textContent = "Esperando la compilación de Pages…";
        }
      } else {
        label.textContent = "Terminando los últimos detalles…";
      }
    }

    DEPLOY_STEP_DEFS.forEach((step) => {
      const element = $(`[data-step="${step.id}"]`);
      if (!element) return;
      const status = deploy.stepStates[step.id] || "pending";
      element.classList.remove("is-pending", "is-active", "is-done", "is-error");
      element.classList.add(`is-${status}`);
      const stateElement = $(".step-state", element);
      if (stateElement) {
        stateElement.textContent =
          status === "active"
            ? step.id === "upload"
              ? `${deploy.uploaded}/${deploy.files.length}`
              : "En curso"
            : status === "done"
              ? "Listo"
              : status === "error"
                ? "Error"
                : "En espera";
      }
    });
  }

  function scheduleDeployUI() {
    if (progressFrame) return;
    progressFrame = requestAnimationFrame(() => {
      progressFrame = null;
      updateDeployRunningUI();
    });
  }

  function handleDeployStep(id, status, data = {}) {
    if (!state.deploy) return;
    const deploy = state.deploy;
    deploy.stepStates[id] = status;
    deploy.stepDetails[id] = data;

    if (status === "active") {
      if (id === "repo") deploy.progress = Math.max(deploy.progress, 3);
      if (id === "upload") deploy.progress = Math.max(deploy.progress, 10);
      if (id === "commit") deploy.progress = Math.max(deploy.progress, 68);
      if (id === "pages") deploy.progress = Math.max(deploy.progress, 86);
      if (id === "verify") deploy.progress = Math.max(deploy.progress, 95);
    }

    if (status === "done") {
      if (id === "repo") deploy.progress = Math.max(deploy.progress, 10);
      if (id === "upload") deploy.progress = Math.max(deploy.progress, 65);
      if (id === "commit") deploy.progress = Math.max(deploy.progress, 83);
      if (id === "pages") deploy.progress = Math.max(deploy.progress, 94);
      if (id === "verify") deploy.progress = 100;
    }

    if (status === "error") {
      deploy.progress = Math.max(deploy.progress, 94);
    }

    scheduleDeployUI();
  }

  function handleDeployProgress(completed, total, uploadedBytes, totalBytes) {
    if (!state.deploy) return;
    const deploy = state.deploy;
    deploy.uploaded = completed;
    deploy.uploadBytes = uploadedBytes;
    deploy.totalBytes = totalBytes;
    deploy.progress = Math.max(
      deploy.progress,
      10 + Math.round((completed / Math.max(total, 1)) * 55)
    );
    scheduleDeployUI();
  }

  async function startDeployment() {
    if (!state.deploy || state.deploy.running) return;
    const deploy = state.deploy;
    const project = state.projects.find((item) => item.id === deploy.projectId);
    if (!project) return;

    deploy.formError = "";

    if (deploy.files.length === 0) {
      deploy.formError = "Elige la carpeta que quieres publicar.";
      renderDeployModal();
      return;
    }

    if (deploy.selectionError) {
      deploy.formError = deploy.selectionError;
      renderDeployModal();
      return;
    }

    const stored = getProjectToken(project.id);
    const entered = deploy.enteredToken.trim();
    const token = deploy.forceTokenInput || !stored ? entered : stored.token;

    if (!token) {
      deploy.formError = "Escribe un token de GitHub para poder publicar.";
      deploy.forceTokenInput = true;
      renderDeployModal();
      focusDeployInitial();
      return;
    }

    deploy.forceTokenInput = deploy.forceTokenInput || !stored;
    deploy.running = true;
    deploy.startedAt = nowISO();
    deploy.progress = 2;
    deploy.uploaded = 0;
    deploy.uploadBytes = 0;
    deploy.totalBytes = deploy.files.reduce((sum, entry) => sum + entry.file.size, 0);
    deploy.stepStates = emptyStepStates();
    deploy.stepDetails = {};
    deploy.result = null;
    deploy.error = null;
    deploy.warning = false;
    renderDeployModal();

    const client = new API.GitHubClient(token);

    try {
      const result = await API.deployToGitHub(client, {
        owner: project.owner,
        repo: project.repo,
        files: deploy.files,
        mirror: deploy.mirror,
        onStep: (id, status, data) => handleDeployStep(id, status, data),
        onProgress: (completed, total, uploadedBytes, totalBytes) =>
          handleDeployProgress(completed, total, uploadedBytes, totalBytes),
      });

      await finalizeDeployment(project, result, token, Boolean(entered));

      if (state.deploy) {
        state.deploy.running = false;
        state.deploy.result = result;
        state.deploy.warning = Boolean(result.pagesError);
        state.deploy.progress = 100;
        state.deploy.error = null;
        renderDeployModal();
      }
      renderAll();
    } catch (error) {
      const message = describeError(error, "deploy");
      project.lastError = message;
      project.lastErrorAt = nowISO();
      project.updatedAt = nowISO();
      saveProjects();

      addActivity(
        "error",
        "Error al publicar la página",
        `${project.owner}/${project.repo} · ${message.slice(0, 170)}`,
        project.id
      );

      if (state.deploy) {
        state.deploy.running = false;
        state.deploy.error = {
          message,
          technical: error.message && error.message !== message ? error.message : "",
          status: error.status || 0,
          code: error.code || "",
        };
        renderDeployModal();
      }
      renderAll();
    }
  }

  async function finalizeDeployment(project, result, token, usedEnteredToken) {
    const now = nowISO();
    project.branch = result.branch;
    project.updatedAt = now;
    project.lastDeployAt = now;
    project.lastDeploy = {
      at: now,
      files: result.files,
      bytes: result.bytes,
      sha: result.commit.sha,
      url: result.commit.htmlUrl,
      branch: result.branch,
      pagesEnabled: Boolean(result.pages),
    };
    project.lastError = "";

    if (result.pages) {
      project.pages = {
        enabled: true,
        url: result.pages.url || result.pagesUrl,
        expectedUrl: result.pagesUrl,
        status: result.pages.status || "",
        buildStatus: result.buildStatus || result.pages.status || "building",
        sourceBranch: result.branch,
        updatedAt: now,
      };
      project.pagesError = "";
    } else {
      const pagesMessage = describePagesError(result.pagesError);
      project.pagesError = pagesMessage;
      project.lastError = pagesMessage;
      project.lastErrorAt = now;
      if (!project.pages.enabled) {
        project.pages = {
          ...project.pages,
          enabled: false,
          url: "",
          expectedUrl: result.pagesUrl,
          buildStatus: "blocked",
          updatedAt: now,
        };
      }
    }

    if (state.deploy && state.deploy.files.length > 0) {
      try {
        project.icon = await detectSiteIconFromFiles(state.deploy.files);
      } catch {
        // El despliegue no debe fallar porque no se pudo leer el favicon.
      }
    }

    if (usedEnteredToken) {
      saveTokenForProject(project.id, token, state.deploy ? state.deploy.remember : false);
    }

    saveProjects();

    if (result.pages) {
      addActivity(
        "deployed",
        "Página publicada",
        `${project.owner}/${project.repo} · ${result.files} archivos · ${safeShortenSHA(
          result.commit.sha
        )} · Pages activo`,
        project.id
      );
      showToast(
        "Página publicada",
        `${project.owner}/${project.repo} ya está en GitHub Pages. Puede tardar un minuto en cargar.`
      );
    } else {
      const pagesMessage = describePagesError(result.pagesError);
      addActivity(
        "deployed",
        "Sitio actualizado · Pages pendiente",
        `${project.owner}/${project.repo} · ${result.files} archivos · ${safeShortenSHA(
          result.commit.sha
        )}`,
        project.id
      );
      addActivity(
        "pages",
        "GitHub Pages necesita atención",
        `${project.owner}/${project.repo} · ${pagesMessage.slice(0, 170)}`,
        project.id
      );
      showToast(
        "Sitio actualizado",
        "El código está en GitHub, pero Pages no se pudo activar automáticamente.",
        "error",
        6500
      );
    }
  }

  function pagesSetupHTML(project, branch) {
    const pagesSettingsUrl = `${project.repoUrl}/settings/pages`;

    return `
      <div class="manual-steps">
        <div class="manual-steps-head">
          <span class="manual-steps-icon">${icon("settings")}</span>
          <div>
            <strong>Cómo activar Pages manualmente</strong>
            <span>Se configura una sola vez por repositorio.</span>
          </div>
        </div>
        <ol>
          <li>Abre <a href="${safeExternalUrl(
            pagesSettingsUrl
          )}" target="_blank" rel="noopener noreferrer">Settings → Pages</a> en el repositorio.</li>
          <li>En <strong>Build and deployment</strong>, elige <strong>Deploy from a branch</strong>.</li>
          <li>Selecciona la rama <code>${escapeHTML(
            branch || project.branch || "main"
          )}</code> y la carpeta <code>/ (root)</code>. Guarda los cambios.</li>
        </ol>
        <p>No necesitas volver a subir los archivos: GitHub va a publicar el commit que ya está en la rama. La primera compilación tarda cerca de un minuto.</p>
      </div>

      <p class="manual-token-note">Para que la próxima vez GitStore lo active solo, agrega el permiso <strong>Pages: Read &amp; write</strong> a tu token fine-grained (o usa un token clásico con <code>repo</code>). <a href="https://github.com/settings/tokens" target="_blank" rel="noopener noreferrer">Revisar mis tokens ↗</a></p>
    `;
  }

  function deployResultHTML(project) {
    const deploy = state.deploy;
    const result = deploy.result;
    const warning = Boolean(result.pagesError);
    const buildStatus = result.buildStatus || "building";
    const buildFailed = buildStatus === "errored";
    const pageUrl = result.pages ? result.pages.url || result.pagesUrl : result.pagesUrl;
    const commitShort = safeShortenSHA(result.commit.sha);
    const pagesDetail = warning ? "Pendiente" : pagesStatusLabel(buildStatus);

    if (warning) {
      const pagesSettingsUrl = `${project.repoUrl}/settings/pages`;
      const expectedPageUrl = result.pagesUrl;

      return `
        ${deployHeadHTML(project, { title: "Publicación con avisos" })}
        <div class="modal-body">
          <div class="result-screen result-screen--warning">
            <span class="result-icon">${icon("alert")}</span>
            <h3>Sitio actualizado. Pages quedó pendiente.</h3>
            <p>El commit con tus ${formatNumber(result.files)} ${pluralize(
              result.files,
              "archivo",
              "archivos"
            )} ya está en GitHub, pero no pudimos activar GitHub Pages automáticamente.</p>

            <div class="result-url result-url--pending">
              ${icon("globe")}
              <a href="${safeExternalUrl(
                expectedPageUrl
              )}" target="_blank" rel="noopener noreferrer">${escapeHTML(
                expectedPageUrl
              )}</a>
              <button class="icon-button" type="button" data-action="copy" data-copy="${escapeHTML(
                expectedPageUrl
              )}" aria-label="Copiar URL de Pages" title="Copiar URL">
                ${icon("copy")}
              </button>
            </div>
            <p class="result-url-caption">Esta es la URL que va a quedar activa cuando configures Pages. Todavía puede devolver un 404.</p>

            <div class="result-details">
              <div class="result-detail">
                <span>Commit</span>
                <strong><a href="${safeExternalUrl(
                  result.commit.htmlUrl
                )}" target="_blank" rel="noopener noreferrer">${escapeHTML(commitShort)}</a></strong>
              </div>
              <div class="result-detail">
                <span>Archivos</span>
                <strong>${formatNumber(result.files)}</strong>
              </div>
              <div class="result-detail">
                <span>Pages</span>
                <strong>${escapeHTML(pagesDetail)}</strong>
              </div>
            </div>

            <div class="result-warning">
              ${icon("alert")}
              <span>${escapeHTML(describePagesError(result.pagesError))}</span>
            </div>

            ${pagesSetupHTML(project, result.branch)}

            <div class="result-actions">
              <a class="btn btn--primary" href="${safeExternalUrl(
                pagesSettingsUrl
              )}" target="_blank" rel="noopener noreferrer">
                ${icon("arrow-up-right")} Configurar Pages
              </a>
              <button class="btn btn--quiet" type="button" data-action="close-modal">Entendido</button>
            </div>
          </div>
        </div>
      `;
    }

    return `
      ${deployHeadHTML(project, { title: "Publicación completada" })}
      <div class="modal-body">
        <div class="result-screen${buildFailed ? " result-screen--warning" : ""}">
          <span class="result-icon">${icon(buildFailed ? "alert" : "check")}</span>
          <h3>Tu página ya está en GitHub.</h3>
          <p>Subimos ${formatNumber(result.files)} ${pluralize(
            result.files,
            "archivo",
            "archivos"
          )} y activamos GitHub Pages en la rama <code>${escapeHTML(
            result.branch
          )}</code>. La primera compilación puede tardar hasta un minuto.</p>

          <div class="result-url">
            ${icon("globe")}
            <a href="${safeExternalUrl(pageUrl)}" target="_blank" rel="noopener noreferrer">${escapeHTML(
              pageUrl
            )}</a>
            <button class="icon-button" type="button" data-action="copy" data-copy="${escapeHTML(
              pageUrl
            )}" aria-label="Copiar URL de la página" title="Copiar URL">
              ${icon("copy")}
            </button>
          </div>

          <div class="result-details">
            <div class="result-detail">
              <span>Commit</span>
              <strong><a href="${safeExternalUrl(
                result.commit.htmlUrl
              )}" target="_blank" rel="noopener noreferrer">${escapeHTML(commitShort)}</a></strong>
            </div>
            <div class="result-detail">
              <span>Archivos</span>
              <strong>${formatNumber(result.files)} · ${escapeHTML(
                formatBytes(result.bytes)
              )}</strong>
            </div>
            <div class="result-detail">
              <span>Pages</span>
              <strong>${escapeHTML(pagesDetail)}</strong>
            </div>
          </div>

          ${
            buildFailed
              ? `<div class="result-warning">${icon(
                  "alert"
                )}<span>GitHub Pages reportó un error de compilación. Revisa el registro del build y la configuración del sitio en GitHub. <a href="${safeExternalUrl(
                  `${project.repoUrl}/settings/pages`
                )}" target="_blank" rel="noopener noreferrer">Ver ajustes de Pages ↗</a></span></div>`
              : buildStatus === "built"
                ? ""
                : `<div class="result-warning" style="border-color: var(--line-soft); background: var(--surface-soft); color: var(--muted);">${icon(
                    "clock"
                  )}<span>GitHub Pages está compilando tu sitio. Si abres la URL ahora y ves un 404, espera un minuto y recarga.</span></div>`
          }

          <div class="result-actions">
            <a class="btn btn--primary" href="${safeExternalUrl(
              pageUrl
            )}" target="_blank" rel="noopener noreferrer">
              ${icon("arrow-up-right")} Abrir página
            </a>
            <button class="btn btn--quiet" type="button" data-action="show-qr" data-id="${escapeHTML(
              project.id
            )}">
              ${icon("qr")} Código QR
            </button>
            <button class="btn btn--quiet" type="button" data-action="deploy-another">Subir otra carpeta</button>
          </div>
        </div>
      </div>
    `;
  }

  function deployErrorHTML(project) {
    const error = state.deploy.error;
    return `
      ${deployHeadHTML(project, { title: "Publicación interrumpida" })}
      <div class="modal-body">
        <div class="result-screen result-screen--error">
          <span class="result-icon">${icon("alert")}</span>
          <h3>No pudimos completar el despliegue.</h3>
          <p>${escapeHTML(error.message)}</p>
          ${
            error.technical
              ? `<details class="error-tech">
                  <summary>Ver detalle técnico</summary>
                  <p>${escapeHTML(error.technical)}</p>
                </details>`
              : ""
          }
          <div class="result-actions">
            <button class="btn btn--primary" type="button" data-action="deploy-retry-setup">
              ${icon("refresh")} Revisar y reintentar
            </button>
            <button class="btn btn--quiet" type="button" data-action="close-modal">Cerrar</button>
          </div>
        </div>
      </div>
    `;
  }

  function closeDeployModal() {
    if (!state.deploy) return;
    if (state.deploy.running) {
      showToast(
        "El despliegue sigue en curso",
        "Espera a que termine antes de cerrar esta ventana.",
        "error"
      );
      return;
    }
    const projectId = state.deploy.projectId;
    state.deploy = null;
    const modalRoot = $("#modal-root");
    if (modalRoot) modalRoot.innerHTML = "";
    syncBodyLock();
    const fallback = Array.from(
      document.querySelectorAll('[data-action="deploy"]')
    ).find((button) => button.dataset.id === projectId);
    restoreFocus(fallback || null);
  }

  function resetDeploySetup({ keepFiles = false, forceToken = false } = {}) {
    if (!state.deploy) return;
    const deploy = state.deploy;
    deploy.running = false;
    deploy.result = null;
    deploy.error = null;
    deploy.warning = false;
    deploy.formError = "";
    deploy.progress = 0;
    deploy.uploaded = 0;
    deploy.uploadBytes = 0;
    deploy.stepStates = emptyStepStates();
    deploy.stepDetails = {};
    deploy.forceTokenInput = forceToken || !getProjectToken(deploy.projectId);
    if (!keepFiles) {
      deploy.files = [];
      deploy.folderName = "";
      deploy.ignored = 0;
      deploy.selectionError = "";
    }
    renderDeployModal();
    focusDeployInitial();
  }

  /* ============================================================
     Lectura de carpetas
     ============================================================ */

  const IGNORED_DIRECTORIES = new Set([".git", "node_modules", "__MACOSX"]);
  const IGNORED_FILES = new Set([
    ".DS_Store",
    "Thumbs.db",
    "thumbs.db",
    "desktop.ini",
    ".localized",
  ]);

  function shouldIgnorePath(path) {
    const parts = String(path).split("/");
    const fileName = parts[parts.length - 1];
    if (parts.some((part) => IGNORED_DIRECTORIES.has(part))) return true;
    if (IGNORED_FILES.has(fileName)) return true;
    if (fileName.startsWith("~$")) return true;
    return false;
  }

  function filesFromInput(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return { files: [], folderName: "", ignored: 0 };

    const relativePaths = files.map((file) => file.webkitRelativePath || "");
    const allHaveRelative = relativePaths.every(Boolean);
    let rootPrefix = "";
    let folderName = "";

    if (allHaveRelative) {
      const roots = new Set(relativePaths.map((path) => path.split("/")[0]));
      if (roots.size === 1) {
        folderName = Array.from(roots)[0];
        rootPrefix = `${folderName}/`;
      }
    }

    const entries = [];
    let ignored = 0;
    let duplicateCount = 0;
    const seen = new Set();

    files.forEach((file, index) => {
      let path = relativePaths[index] || file.name;
      if (rootPrefix && path.startsWith(rootPrefix)) path = path.slice(rootPrefix.length);
      path = path.replace(/^\/+/, "");

      if (!path || shouldIgnorePath(path)) {
        ignored += 1;
        return;
      }
      if (seen.has(path)) {
        duplicateCount += 1;
        return;
      }
      seen.add(path);
      entries.push({ path, file });
    });

    return { files: entries, folderName, ignored: ignored + duplicateCount };
  }

  function readAllEntries(directoryReader) {
    return new Promise((resolve, reject) => {
      const all = [];
      const readBatch = () => {
        directoryReader.readEntries((entries) => {
          if (!entries.length) {
            resolve(all);
            return;
          }
          all.push(...entries);
          readBatch();
        }, reject);
      };
      readBatch();
    });
  }

  function getFileFromEntry(entry) {
    return new Promise((resolve, reject) => {
      entry.file(resolve, reject);
    });
  }

  async function walkEntry(entry, basePath, ignoredCounter) {
    if (!entry) return [];

    if (entry.isFile) {
      const path = basePath === null ? entry.name : `${basePath}${entry.name}`;
      if (shouldIgnorePath(path)) {
        ignoredCounter.count += 1;
        return [];
      }
      const file = await getFileFromEntry(entry);
      return [{ path, file }];
    }

    if (entry.isDirectory) {
      if (IGNORED_DIRECTORIES.has(entry.name)) {
        ignoredCounter.count += 1;
        return [];
      }
      const nextBase =
        basePath === null ? "" : `${basePath}${entry.name}/`;
      const entries = await readAllEntries(entry.createReader());
      const result = [];
      for (const child of entries) {
        const childFiles = await walkEntry(child, nextBase, ignoredCounter);
        result.push(...childFiles);
      }
      return result;
    }

    return [];
  }

  async function walkFileSystemHandle(handle, basePath, ignoredCounter) {
    if (!handle || !handle.kind) return [];

    if (handle.kind === "file") {
      const path = basePath === null ? handle.name : `${basePath}${handle.name}`;
      if (shouldIgnorePath(path)) {
        ignoredCounter.count += 1;
        return [];
      }
      const file = await handle.getFile();
      return [{ path, file }];
    }

    if (handle.kind === "directory") {
      if (IGNORED_DIRECTORIES.has(handle.name)) {
        ignoredCounter.count += 1;
        return [];
      }
      if (typeof handle.values !== "function") {
        throw new Error(
          "Este navegador no permite recorrer la carpeta con la API de archivos."
        );
      }

      const nextBase = basePath === null ? "" : `${basePath}${handle.name}/`;
      const files = [];

      for await (const child of handle.values()) {
        const childFiles = await walkFileSystemHandle(
          child,
          nextBase,
          ignoredCounter
        );
        files.push(...childFiles);
      }

      return files;
    }

    return [];
  }

  async function filesFromRootHandle(handle, ignoredCounter) {
    if (!handle) return { files: [], rootName: "" };

    if (handle.kind === "file") {
      if (shouldIgnorePath(handle.name)) {
        ignoredCounter.count += 1;
        return { files: [], rootName: "" };
      }
      const file = await handle.getFile();
      return { files: [{ path: handle.name, file }], rootName: "" };
    }

    if (handle.kind === "directory") {
      if (IGNORED_DIRECTORIES.has(handle.name)) {
        ignoredCounter.count += 1;
        return { files: [], rootName: "" };
      }
      const files = await walkFileSystemHandle(handle, null, ignoredCounter);
      return { files, rootName: handle.name };
    }

    return { files: [], rootName: "" };
  }

  /**
   * Captura las referencias del evento drop inmediatamente. Algunos navegadores
   * invalidan DataTransferItem después de que termina el evento.
   */
  function captureDropSnapshot(dataTransfer) {
    const items = [];
    let plainFiles = [];

    try {
      plainFiles = Array.from(dataTransfer.files || []);
    } catch {
      plainFiles = [];
    }

    let rawItems = [];
    try {
      rawItems = Array.from(dataTransfer.items || []);
    } catch {
      rawItems = [];
    }

    for (const item of rawItems) {
      if (!item || item.kind !== "file") continue;

      let entry = null;
      let file = null;
      let handlePromise = null;

      try {
        if (typeof item.webkitGetAsEntry === "function") {
          entry = item.webkitGetAsEntry();
        }
      } catch {
        entry = null;
      }

      try {
        if (typeof item.getAsFile === "function") {
          file = item.getAsFile();
        }
      } catch {
        file = null;
      }

      try {
        if (typeof item.getAsFileSystemHandle === "function") {
          const result = item.getAsFileSystemHandle();
          if (result && typeof result.then === "function") {
            // La promesa se captura como resultado para no perder el motivo
            // original del fallo si luego hay que usar los métodos antiguos.
            handlePromise = Promise.resolve(result).then(
              (handle) => ({ handle, error: null }),
              (error) => ({ handle: null, error })
            );
          }
        }
      } catch {
        handlePromise = null;
      }

      items.push({ entry, file, handlePromise });
    }

    return { items, plainFiles };
  }

  async function filesFromDropSnapshot(snapshot) {
    const items = snapshot.items || [];
    const rootNames = [];
    const ignoredCounter = { count: 0 };
    const collected = [];
    const failures = [];

    for (const item of items) {
      let handled = false;
      const itemErrors = [];

      // 1. File System Access API: evita las restricciones de webkitGetAsEntry
      //    que producen el error de "Data URL" al arrastrar carpetas.
      if (item.handlePromise) {
        let handle = null;
        try {
          const outcome = await item.handlePromise;
          if (outcome) {
            handle = outcome.handle;
            if (outcome.error) itemErrors.push(outcome.error);
          }
        } catch (error) {
          itemErrors.push(error);
        }

        if (handle) {
          try {
            const result = await filesFromRootHandle(handle, ignoredCounter);
            collected.push(...result.files);
            if (result.rootName) rootNames.push(result.rootName);
            handled = true;
          } catch (error) {
            itemErrors.push(error);
          }
        }
      }

      // 2. Fallback: la API antigua de entradas del sistema de archivos.
      if (!handled && item.entry) {
        try {
          const files = await walkEntry(item.entry, null, ignoredCounter);
          collected.push(...files);
          if (item.entry.isDirectory) rootNames.push(item.entry.name);
          handled = true;
        } catch (error) {
          itemErrors.push(error);
        }
      }

      // 3. Último recurso para archivos sueltos.
      if (!handled && item.file) {
        if (shouldIgnorePath(item.file.name)) {
          ignoredCounter.count += 1;
        } else {
          collected.push({ path: item.file.name, file: item.file });
        }
        handled = true;
      }

      if (!handled) {
        const preferredError =
          itemErrors.find((error) => isFolderReadRestriction(error)) ||
          itemErrors[itemErrors.length - 1] ||
          new Error("No se pudo acceder a uno de los elementos arrastrados.");
        failures.push(preferredError);
      }
    }

    if (
      collected.length === 0 &&
      failures.length === 0 &&
      snapshot.plainFiles &&
      snapshot.plainFiles.length > 0
    ) {
      return filesFromInput(snapshot.plainFiles);
    }

    if (failures.length > 0) {
      throw failures[0];
    }

    const seen = new Set();
    const uniqueFiles = [];
    let duplicates = 0;

    for (const entry of collected) {
      const path = entry.path.replace(/^\/+/, "");
      if (!path) continue;
      if (seen.has(path)) {
        duplicates += 1;
        continue;
      }
      seen.add(path);
      uniqueFiles.push({ path, file: entry.file });
    }

    return {
      files: uniqueFiles,
      folderName:
        rootNames.length === 1
          ? rootNames[0]
          : rootNames.length > 1
            ? `${rootNames.length} carpetas`
            : "",
      ignored: ignoredCounter.count + duplicates,
    };
  }

  function isFolderReadRestriction(error) {
    const raw = String((error && error.message) || "");
    const signature = `${(error && error.name) || ""} ${raw}`;
    return /data url|URI supplied|malformed|EncodingError/i.test(signature);
  }

  function describeFolderReadError(error) {
    const raw = String((error && error.message) || "");
    const signature = `${(error && error.name) || ""} ${raw}`;

    if (isFolderReadRestriction(error)) {
      return "El navegador bloqueó la lectura de la carpeta al arrastrarla. Es una limitación de la API de arrastre, no del tamaño ni del tipo de archivo. Haz clic en la zona de arriba y elige la carpeta con el explorador de archivos; también puedes iniciar GitStore con npm start en http://127.0.0.1:4173.";
    }

    if (/NotAllowed|permission|denied|Security/i.test(signature)) {
      return "El navegador no dio permiso para leer esa carpeta. Elige la carpeta con el explorador de archivos y evita arrastrarla desde unidades de red o almacenamiento en la nube.";
    }

    return `No pudimos leer la carpeta${
      raw ? `: ${raw}` : "."
    } Si el problema continúa, elige la carpeta con el explorador de archivos.`;
  }

  function getImageMime(file) {
    if (file && typeof file.type === "string" && file.type.startsWith("image/")) {
      return file.type;
    }
    const extension = String((file && file.name) || "")
      .split(".")
      .pop()
      .toLowerCase();
    return IMAGE_MIME_BY_EXTENSION[extension] || "";
  }

  function extractIconHrefsFromHtml(html) {
    if (!html || typeof DOMParser === "undefined") return [];

    let documentNode;
    try {
      documentNode = new DOMParser().parseFromString(html, "text/html");
    } catch {
      return [];
    }

    const hrefs = [];
    for (const link of documentNode.querySelectorAll("link[href]")) {
      const rel = String(link.getAttribute("rel") || "")
        .toLowerCase()
        .split(/\s+/);
      if (
        !rel.includes("icon") &&
        !rel.includes("apple-touch-icon") &&
        !rel.includes("mask-icon")
      ) {
        continue;
      }
      const href = String(link.getAttribute("href") || "").trim();
      if (!href || href.startsWith("#") || /^data:/i.test(href)) continue;
      hrefs.push(href);
      if (hrefs.length >= 12) break;
    }

    return hrefs;
  }

  function iconHrefToSitePath(href) {
    const clean = String(href || "").trim();
    if (!clean || clean.startsWith("#") || /^data:/i.test(clean)) return "";

    try {
      const parsed = new URL(clean, "https://gitstore.local/");
      if (parsed.origin !== "https://gitstore.local") return "";
      return decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    } catch {
      return "";
    }
  }

  async function detectSiteIconFromFiles(files) {
    if (!Array.isArray(files) || files.length === 0) return null;

    const fileMap = new Map();
    for (const entry of files) {
      fileMap.set(entry.path.toLowerCase(), entry);
    }

    const candidates = [];
    const seen = new Set();
    const addCandidate = (entry) => {
      if (!entry || seen.has(entry.path)) return;
      seen.add(entry.path);
      candidates.push(entry);
    };

    const indexEntry = fileMap.get("index.html");
    if (indexEntry && indexEntry.file.size <= 2 * 1024 * 1024) {
      try {
        const html = await indexEntry.file.text();
        for (const href of extractIconHrefsFromHtml(html)) {
          const path = iconHrefToSitePath(href);
          if (path) addCandidate(fileMap.get(path.toLowerCase()));
        }
      } catch {
        // Si no se puede leer el HTML, seguimos con las rutas habituales.
      }
    }

    for (const path of COMMON_ICON_PATHS) {
      addCandidate(fileMap.get(path.toLowerCase()));
    }

    const faviconLike = files
      .filter((entry) =>
        /(^|\/)(favicon|apple-touch-icon|icon)\.(ico|png|svg|jpe?g|webp|gif|avif)$/i.test(
          entry.path
        )
      )
      .sort((a, b) => a.path.split("/").length - b.path.split("/").length);
    faviconLike.forEach(addCandidate);

    let largeCandidate = null;

    for (const entry of candidates) {
      const mime = getImageMime(entry.file);
      if (!mime || entry.file.size === 0) continue;

      if (entry.file.size > ICON_MAX_DATA_BYTES) {
        if (!largeCandidate) largeCandidate = entry;
        continue;
      }

      try {
        const buffer = await entry.file.arrayBuffer();
        return {
          dataUrl: `data:${mime};base64,${API.arrayBufferToBase64(buffer)}`,
          remoteUrl: "",
          sourcePath: entry.path,
          updatedAt: nowISO(),
        };
      } catch {
        // Prueba con el siguiente candidato.
      }
    }

    if (largeCandidate) {
      return {
        dataUrl: "",
        remoteUrl: "",
        sourcePath: largeCandidate.path,
        updatedAt: nowISO(),
      };
    }

    return null;
  }

  async function discoverProjectIcon(project) {
    if (!project || !project.pages || !project.pages.enabled || !project.pages.url) {
      return;
    }
    if (project.icon && (project.icon.dataUrl || project.icon.remoteUrl)) return;
    if (iconDiscoveryAttempts.has(project.id)) return;
    iconDiscoveryAttempts.add(project.id);

    const base = projectSiteBase(project);
    if (!base) return;

    try {
      const response = await fetch(base, {
        method: "GET",
        headers: { Accept: "text/html" },
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
      });
      if (!response.ok) return;

      const contentType = response.headers.get("content-type") || "";
      if (!contentType.includes("text/html")) return;

      const contentLength = Number(response.headers.get("content-length") || 0);
      if (contentLength > 3 * 1024 * 1024) return;

      const html = await response.text();
      const baseUrl = new URL(base);

      for (const href of extractIconHrefsFromHtml(html)) {
        try {
          const iconUrl = new URL(href, base);
          if (iconUrl.protocol !== "https:") continue;
          if (iconUrl.origin !== baseUrl.origin) continue;
          project.icon = {
            dataUrl: "",
            remoteUrl: iconUrl.href,
            sourcePath: "",
            updatedAt: nowISO(),
          };
          project.updatedAt = nowISO();
          saveProjects();
          updateProjectAvatarInDom(project);
          return;
        } catch {
          // Siguiente icono.
        }
      }
    } catch {
      // La página puede no permitir CORS o todavía no estar disponible.
    }
  }

  function discoverMissingProjectIcons() {
    for (const project of state.projects) {
      discoverProjectIcon(project);
    }
  }

  function handleAvatarImageError(event) {
    const image = event.target;
    if (!(image instanceof HTMLImageElement) || !image.classList.contains("avatar-image")) {
      return;
    }

    let candidates = [];
    try {
      const parsed = JSON.parse(image.dataset.faviconCandidates || "[]");
      if (Array.isArray(parsed)) candidates = parsed;
    } catch {
      candidates = [];
    }

    const next = candidates.shift();
    if (next) {
      image.dataset.faviconCandidates = JSON.stringify(candidates);
      image.src = next;
    } else {
      image.remove();
    }
  }

  function handleAvatarImageLoad(event) {
    const image = event.target;
    if (image instanceof HTMLImageElement && image.classList.contains("avatar-image")) {
      image.classList.add("is-loaded");
    }
  }

  function validateSelectedFiles(entries) {
    if (entries.length === 0) {
      return "No hay archivos para publicar. La carpeta está vacía o solo contiene archivos ignorados.";
    }
    if (entries.length > LIMITS.maxFiles) {
      return `La carpeta tiene ${formatNumber(
        entries.length
      )} archivos. El máximo por despliegue es ${formatNumber(
        LIMITS.maxFiles
      )}. Divide el sitio o elimina archivos que no necesites.`;
    }

    const oversized = entries.filter((entry) => entry.file.size > LIMITS.maxFileBytes);
    if (oversized.length > 0) {
      const examples = oversized
        .slice(0, 3)
        .map((entry) => entry.path)
        .join(", ");
      return `${pluralize(
        oversized.length,
        "Un archivo supera",
        "Varios archivos superan"
      )} el límite de ${formatBytes(LIMITS.maxFileBytes)} por archivo${
        oversized.length === 1 ? "" : "s"
      }: ${examples}${oversized.length > 3 ? "…" : ""}.`;
    }

    const totalBytes = entries.reduce((sum, entry) => sum + entry.file.size, 0);
    if (totalBytes > LIMITS.maxTotalBytes) {
      return `La carpeta pesa ${formatBytes(
        totalBytes
      )}. El máximo por despliegue es ${formatBytes(
        LIMITS.maxTotalBytes
      )}. Optimiza imágenes, videos o archivos grandes antes de publicar.`;
    }

    return "";
  }

  async function acceptSelectedFiles(source, folderName = "") {
    if (!state.deploy || state.deploy.running) return;
    const deploySession = state.deploy;
    const ignored = source.ignored || 0;
    const entries = source.files || [];
    deploySession.loadingFiles = false;

    if (!entries.length) {
      deploySession.files = [];
      deploySession.folderName = "";
      deploySession.ignored = ignored;
      deploySession.loadingFiles = false;
      deploySession.selectionError =
        "No encontramos archivos utilizables en esa selección. Evita carpetas del sistema o de dependencias.";
      renderDeployModal();
      return;
    }

    deploySession.files = entries;
    deploySession.folderName = folderName || source.folderName || "";
    deploySession.ignored = ignored;
    deploySession.selectionError = validateSelectedFiles(entries);
    deploySession.formError = "";

    if (deploySession.selectionError) {
      deploySession.files = [];
      deploySession.folderName = "";
    }

    if (state.deploy !== deploySession) return;
    renderDeployModal();
    if (!deploySession.selectionError) {
      requestAnimationFrame(() => {
        const startButton = $("#deploy-start");
        if (startButton) startButton.focus({ preventScroll: true });
      });
    }
  }

  async function handleFileInputChange(input) {
    if (!state.deploy || !input.files) return;
    const source = filesFromInput(input.files);
    input.value = "";
    if (!state.deploy) return;
    if (state.deploy.selectionError) state.deploy.selectionError = "";
    await acceptSelectedFiles(source, source.folderName);
  }

  async function handleDroppedFiles(snapshot) {
    if (!state.deploy || state.deploy.running) return;
    state.deploy.loadingFiles = true;
    state.deploy.selectionError = "";
    renderDeployModal();

    try {
      const source = await filesFromDropSnapshot(snapshot);
      if (!state.deploy) return;
      await acceptSelectedFiles(source, source.folderName);
    } catch (error) {
      if (!state.deploy) return;
      state.deploy.loadingFiles = false;
      state.deploy.selectionError = describeFolderReadError(error);
      renderDeployModal();
    }
  }

  function openFolderPicker() {
    if (!state.deploy || state.deploy.running) return;
    const input = $("#deploy-folder-input");
    if (input) input.click();
  }

  /* ============================================================
     Modales pequeños
     ============================================================ */

  function openQrModal(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;
    if (!project.pages || !project.pages.enabled || !project.pages.url) {
      showToast(
        "Pages todavía no está activo",
        "Activa Pages primero y luego podrás generar el QR de la página.",
        "error"
      );
      return;
    }

    if (state.deploy) {
      if (state.deploy.running) {
        showToast(
          "El despliegue sigue en curso",
          "Espera a que termine para generar el código QR.",
          "error"
        );
        return;
      }
      closeDeployModal();
    }
    if (state.modal) closeSmallModal();

    closeAllProjectMenus();
    closeMobileNav();
    rememberFocus();
    state.modal = { type: "qr", projectId };
    renderSmallModal();
  }

  function drawQrCode(project) {
    const canvas = $("#qr-canvas");
    const errorBox = $("#qr-error");
    if (!canvas || !project || !project.pages || !project.pages.url) return;

    try {
      if (typeof window.qrcode !== "function") {
        throw new Error("La librería de QR no está disponible.");
      }

      const qr = window.qrcode(0, "M");
      qr.addData(project.pages.url);
      qr.make();

      const count = qr.getModuleCount();
      const quietZone = 4;
      const targetSize = 880;
      let scale = Math.floor(targetSize / (count + quietZone * 2));
      scale = Math.max(4, Math.min(scale, 24));
      const size = (count + quietZone * 2) * scale;

      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext("2d");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, size, size);
      context.fillStyle = "#111611";

      for (let row = 0; row < count; row += 1) {
        for (let column = 0; column < count; column += 1) {
          if (qr.isDark(row, column)) {
            context.fillRect(
              (column + quietZone) * scale,
              (row + quietZone) * scale,
              scale,
              scale
            );
          }
        }
      }

      canvas.hidden = false;
      if (errorBox) errorBox.hidden = true;
    } catch (error) {
      if (canvas) canvas.hidden = true;
      if (errorBox) {
        errorBox.hidden = false;
        errorBox.textContent =
          "No pudimos generar el QR en este navegador. Puedes usar el enlace de abajo.";
      }
    }
  }

  function downloadQrCode(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    const canvas = $("#qr-canvas");
    if (!project || !canvas || canvas.hidden) {
      showToast(
        "No hay un QR para descargar",
        "Cierra esta ventana y vuelve a intentarlo.",
        "error"
      );
      return;
    }

    try {
      const filename = `qr-${String(project.repo || "pagina")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")}.png`;
      const link = document.createElement("a");
      link.href = canvas.toDataURL("image/png");
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      showToast("QR descargado", `${filename} está listo para compartir.`);
    } catch {
      showToast(
        "No se pudo descargar el QR",
        "Prueba con otro navegador o toma una captura de pantalla.",
        "error"
      );
    }
  }

  function openPagesHelpModal(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project || (project.pages && project.pages.enabled)) return;
    closeAllProjectMenus();
    closeMobileNav();
    if (state.deploy) return;

    rememberFocus();
    state.modal = { type: "pages-help", projectId };
    renderSmallModal();
  }

  function openTokenModal(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;
    closeAllProjectMenus();
    closeMobileNav();
    if (state.deploy) return;

    rememberFocus();
    const stored = getProjectToken(projectId);
    state.modal = {
      type: "token",
      projectId,
      remember: stored ? stored.persisted : Boolean(state.prefs.rememberByDefault),
    };

    renderSmallModal();
    requestAnimationFrame(() => {
      const input = $("#token-update-input");
      if (input) input.focus({ preventScroll: true });
    });
  }

  function openDeleteModal(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;
    closeAllProjectMenus();
    closeMobileNav();
    if (state.deploy) return;

    rememberFocus();
    state.modal = { type: "delete", projectId };
    renderSmallModal();
  }

  function openForgetTokensModal() {
    if (!hasAnyToken()) return;
    closeMobileNav();
    if (state.deploy) return;
    rememberFocus();
    state.modal = { type: "forget-tokens" };
    renderSmallModal();
  }

  function openClearActivityModal() {
    if (!state.activity.length) return;
    closeMobileNav();
    if (state.deploy) return;
    rememberFocus();
    state.modal = { type: "clear-activity" };
    renderSmallModal();
  }

  function renderSmallModal() {
    const modalRoot = $("#modal-root");
    const modal = state.modal;
    if (!modalRoot || !modal) return;

    let content = "";

    if (modal.type === "qr") {
      const project = state.projects.find((item) => item.id === modal.projectId);
      if (!project || !project.pages || !project.pages.enabled) {
        state.modal = null;
        return;
      }
      const pageUrl = project.pages.url;
      const displayUrl = pageUrl.replace(/^https?:\/\//i, "").replace(/\/$/, "");

      content = `
        <div class="modal modal--qr" role="dialog" aria-modal="true" aria-labelledby="small-modal-title" tabindex="-1">
          <div class="modal-head">
            <div>
              <h2 id="small-modal-title">Código QR</h2>
              <p>${escapeHTML(project.name)} · ${escapeHTML(displayUrl)}</p>
            </div>
            <button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
              ${icon("x")}
            </button>
          </div>
          <div class="modal-body qr-body">
            <div class="qr-frame">
              <canvas id="qr-canvas" class="qr-canvas" role="img" aria-label="Código QR para ${escapeHTML(
                pageUrl
              )}"></canvas>
              <div class="qr-error" id="qr-error" hidden></div>
            </div>
            <p class="qr-caption">Apunta la cámara de tu teléfono al código para abrir la página.</p>
            <div class="qr-url-row">
              ${icon("link")}
              <span title="${escapeHTML(pageUrl)}">${escapeHTML(pageUrl)}</span>
              <button class="site-copy" type="button" data-action="copy" data-copy="${escapeHTML(
                pageUrl
              )}" aria-label="Copiar URL de la página" title="Copiar URL">
                ${icon("copy")}
              </button>
            </div>
          </div>
          <div class="modal-footer">
            <button class="btn btn--quiet" type="button" data-action="download-qr" data-id="${escapeHTML(
              project.id
            )}">
              ${icon("download")} Descargar PNG
            </button>
            <a class="btn btn--primary" href="${safeExternalUrl(
              pageUrl
            )}" target="_blank" rel="noopener noreferrer">
              ${icon("arrow-up-right")} Abrir página
            </a>
          </div>
        </div>
      `;
    } else if (modal.type === "pages-help") {
      const project = state.projects.find((item) => item.id === modal.projectId);
      if (!project) {
        state.modal = null;
        return;
      }
      const expectedUrl =
        (project.pages && project.pages.expectedUrl) ||
        API.buildPagesUrl(project.owner, project.repo);
      const settingsUrl = `${project.repoUrl}/settings/pages`;

      content = `
        <div class="modal modal--help" role="dialog" aria-modal="true" aria-labelledby="small-modal-title" tabindex="-1">
          <div class="modal-head">
            <div>
              <h2 id="small-modal-title">Activar GitHub Pages</h2>
              <p>${escapeHTML(project.owner)}/${escapeHTML(project.repo)} · rama <code>${escapeHTML(
                project.branch || "main"
              )}</code></p>
            </div>
            <button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
              ${icon("x")}
            </button>
          </div>
          <div class="modal-body">
            <div class="result-url result-url--pending" style="margin-top: 0;">
              ${icon("globe")}
              <a href="${safeExternalUrl(
                expectedUrl
              )}" target="_blank" rel="noopener noreferrer">${escapeHTML(
                expectedUrl
              )}</a>
              <button class="icon-button" type="button" data-action="copy" data-copy="${escapeHTML(
                expectedUrl
              )}" aria-label="Copiar URL de Pages" title="Copiar URL">
                ${icon("copy")}
              </button>
            </div>
            <p class="result-url-caption">La URL todavía puede devolver 404 hasta que Pages termine de compilar.</p>
            ${pagesSetupHTML(project, project.branch)}
          </div>
          <div class="modal-footer">
            <button class="btn btn--quiet" type="button" data-action="verify-pages" data-id="${escapeHTML(
              project.id
            )}">
              ${icon("refresh")} Verificar si ya está activo
            </button>
            <a class="btn btn--primary" href="${safeExternalUrl(
              settingsUrl
            )}" target="_blank" rel="noopener noreferrer">
              ${icon("arrow-up-right")} Configurar Pages
            </a>
          </div>
        </div>
      `;
    } else if (modal.type === "token") {
      const project = state.projects.find((item) => item.id === modal.projectId);
      if (!project) {
        state.modal = null;
        return;
      }
      content = `
        <div class="modal modal--small" role="dialog" aria-modal="true" aria-labelledby="small-modal-title" tabindex="-1">
          <div class="modal-head">
            <div>
              <h2 id="small-modal-title">Actualizar token</h2>
              <p>${escapeHTML(project.owner)}/${escapeHTML(project.repo)}</p>
            </div>
            <button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
              ${icon("x")}
            </button>
          </div>
          <form id="token-update-form" novalidate>
            <div class="modal-body">
              <div class="token-form">
                <div class="field">
                  <label class="field-label" for="token-update-input">Nuevo token de GitHub</label>
                  <div class="input-shell">
                    ${icon("key")}
                    <input id="token-update-input" type="password" placeholder="ghp_… o github_pat_…" autocomplete="off" spellcheck="false" required>
                    <button class="input-action" type="button" data-action="toggle-token-visibility" data-target="token-update-input" aria-label="Mostrar token" title="Mostrar token">
                      ${icon("eye")}
                    </button>
                  </div>
                  <p class="field-hint">Validaremos el acceso a este repositorio antes de guardarlo.</p>
                </div>
                <label class="checkbox-row">
                  <input type="checkbox" id="token-update-remember" ${modal.remember ? "checked" : ""}>
                  <span><strong>Recordar en este dispositivo</strong><br>Si no, el token vivirá solo en esta pestaña.</span>
                </label>
                <div class="form-error" id="token-form-error" hidden></div>
              </div>
            </div>
            <div class="modal-footer">
              <button class="btn btn--quiet" type="button" data-action="close-modal">Cancelar</button>
              <button class="btn btn--primary" type="submit" id="token-update-submit">
                <span>Guardar token</span>
                ${icon("check")}
              </button>
            </div>
          </form>
        </div>
      `;
    } else if (modal.type === "delete") {
      const project = state.projects.find((item) => item.id === modal.projectId);
      if (!project) {
        state.modal = null;
        return;
      }
      content = `
        <div class="modal modal--small" role="dialog" aria-modal="true" aria-labelledby="small-modal-title" tabindex="-1">
          <div class="modal-head">
            <div>
              <h2 id="small-modal-title">Eliminar página</h2>
              <p>Esta acción solo afecta a GitStore.</p>
            </div>
            <button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
              ${icon("x")}
            </button>
          </div>
          <div class="modal-body">
            <span class="confirm-icon">${icon("trash")}</span>
            <h3 class="confirm-title">¿Quitar ${escapeHTML(project.name)} del panel?</h3>
            <p class="confirm-copy">El repositorio y el sitio publicado seguirán existiendo en GitHub. Lo único que se elimina es la conexión y el token guardado en este navegador.</p>
            <div class="confirm-project">${escapeHTML(project.owner)}/${escapeHTML(project.repo)}</div>
          </div>
          <div class="modal-footer">
            <button class="btn btn--quiet" type="button" data-action="close-modal">Cancelar</button>
            <button class="btn btn--danger" type="button" data-action="confirm-delete" data-id="${escapeHTML(
              project.id
            )}">Eliminar del panel</button>
          </div>
        </div>
      `;
    } else if (modal.type === "forget-tokens") {
      const count = Object.keys(state.tokens).length;
      content = `
        <div class="modal modal--small" role="dialog" aria-modal="true" aria-labelledby="small-modal-title" tabindex="-1">
          <div class="modal-head">
            <div>
              <h2 id="small-modal-title">Olvidar tokens</h2>
              <p>Los proyectos siguen conectados.</p>
            </div>
            <button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
              ${icon("x")}
            </button>
          </div>
          <div class="modal-body">
            <span class="confirm-icon">${icon("key")}</span>
            <h3 class="confirm-title">¿Borrar ${count === 1 ? "el token guardado" : `los ${count} tokens guardados`}?</h3>
            <p class="confirm-copy">Tendrás que ingresar un token de nuevo la próxima vez que quieras desplegar. Tus repositorios y sitios en GitHub no se modifican.</p>
          </div>
          <div class="modal-footer">
            <button class="btn btn--quiet" type="button" data-action="close-modal">Cancelar</button>
            <button class="btn btn--danger" type="button" data-action="confirm-forget-tokens">Olvidar tokens</button>
          </div>
        </div>
      `;
    } else if (modal.type === "clear-activity") {
      content = `
        <div class="modal modal--small" role="dialog" aria-modal="true" aria-labelledby="small-modal-title" tabindex="-1">
          <div class="modal-head">
            <div>
              <h2 id="small-modal-title">Limpiar historial</h2>
              <p>El historial vive solo en este navegador.</p>
            </div>
            <button class="icon-button" type="button" data-action="close-modal" aria-label="Cerrar">
              ${icon("x")}
            </button>
          </div>
          <div class="modal-body">
            <span class="confirm-icon">${icon("trash")}</span>
            <h3 class="confirm-title">¿Borrar toda la actividad?</h3>
            <p class="confirm-copy">Se eliminará el registro local de despliegues, páginas y avisos. No se toca nada en GitHub.</p>
          </div>
          <div class="modal-footer">
            <button class="btn btn--quiet" type="button" data-action="close-modal">Cancelar</button>
            <button class="btn btn--danger" type="button" data-action="confirm-clear-activity">Limpiar historial</button>
          </div>
        </div>
      `;
    }

    modalRoot.innerHTML = `<div class="modal-overlay">${content}</div>`;
    syncBodyLock();

    if (modal.type === "qr") {
      const project = state.projects.find((item) => item.id === modal.projectId);
      requestAnimationFrame(() => {
        if (project) drawQrCode(project);
      });
    }

    requestAnimationFrame(() => {
      const safeAction =
        $("[data-action='close-modal']", modalRoot) ||
        $(".btn--quiet", modalRoot) ||
        $(".modal", modalRoot);
      if (safeAction) safeAction.focus({ preventScroll: true });
    });
  }

  function closeSmallModal() {
    if (!state.modal) return;
    state.modal = null;
    const modalRoot = $("#modal-root");
    if (modalRoot) modalRoot.innerHTML = "";
    syncBodyLock();
    restoreFocus();
  }

  function closeModalUnified() {
    if (state.deploy) {
      closeDeployModal();
      return;
    }
    if (state.modal) {
      closeSmallModal();
    }
  }

  /* ============================================================
     Acciones de página
     ============================================================ */

  async function verifyProjectPages(projectId, button) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;

    const stored = getProjectToken(project.id);
    if (!stored) {
      showToast(
        "Necesitas un token",
        "Actualiza el token para consultar el estado de Pages.",
        "error"
      );
      closeSmallModal();
      openTokenModal(project.id);
      return;
    }

    setButtonLoading(button, true);

    try {
      const client = new API.GitHubClient(stored.token);
      const pages = await client.getPages(project.owner, project.repo);
      const pagesUrl =
        pages.html_url || API.buildPagesUrl(project.owner, project.repo);
      const now = nowISO();

      project.pages = {
        enabled: true,
        url: pagesUrl,
        expectedUrl: pagesUrl,
        status: pages.status || "",
        buildStatus: pages.status || "building",
        sourceBranch:
          (pages.source && pages.source.branch) || project.branch || "main",
        updatedAt: now,
      };
      project.pagesError = "";
      project.lastError = "";
      project.updatedAt = now;
      saveProjects();

      addActivity(
        "pages",
        "GitHub Pages verificado",
        `${project.owner}/${project.repo} · ${pagesUrl}`,
        project.id
      );

      closeSmallModal();
      renderAll();
      discoverProjectIcon(project);
      showToast(
        "GitHub Pages está activo",
        `${pagesUrl} · la compilación puede tardar un minuto.`
      );
    } catch (error) {
      const message =
        error && error.status === 404
          ? "GitHub todavía no reporta Pages para este repositorio. Si ya lo activaste, espera un minuto y verifica de nuevo. También revisa que el token tenga el permiso Pages."
          : describePagesError(error);
      showToast("No pudimos verificar Pages", message, "error", 7000);
    } finally {
      setButtonLoading(button, false);
    }
  }

  async function handleTokenUpdate(form) {
    if (!state.modal || state.modal.type !== "token") return;
    if (form.dataset.busy === "true") return;
    const project = state.projects.find((item) => item.id === state.modal.projectId);
    if (!project) return;

    const input = $("#token-update-input", form);
    const rememberInput = $("#token-update-remember", form);
    const errorBox = $("#token-form-error", form);
    const submit = $("#token-update-submit", form);
    const token = String(input ? input.value : "").trim();
    const remember = Boolean(rememberInput && rememberInput.checked);

    hideFormError(errorBox);
    if (!token) {
      showFormError(errorBox, "Escribe el nuevo token.");
      if (input) input.focus();
      return;
    }

    form.dataset.busy = "true";
    setButtonLoading(submit, true);

    try {
      const client = new API.GitHubClient(token);
      const user = await client.getUser();
      const repoInfo = await client.getRepository(project.owner, project.repo);
      if (repoInfo.permissions && repoInfo.permissions.push === false) {
        throw new API.GitHubError(
          "El token no tiene permiso de escritura sobre ese repositorio.",
          { status: 403, code: "no_push_access" }
        );
      }
      saveTokenForProject(project.id, token, remember);
      state.prefs.rememberByDefault = remember;
      state.prefs.lastLogin = user.login || state.prefs.lastLogin;
      savePrefs();
      addActivity(
        "token",
        "Token actualizado",
        `${project.owner}/${project.repo}`,
        project.id
      );
      closeSmallModal();
      renderAll();
      showToast("Token actualizado", "Ya puedes desplegar esta página con la nueva credencial.");
    } catch (error) {
      showFormError(errorBox, describeError(error, "token"));
    } finally {
      form.dataset.busy = "false";
      setButtonLoading(submit, false);
    }
  }

  function confirmDeleteProject(projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    if (!project) return;
    const name = project.name;
    const fullName = `${project.owner}/${project.repo}`;

    state.projects = state.projects.filter((item) => item.id !== projectId);
    removeTokenForProject(projectId);
    saveProjects();
    addActivity("deleted", "Página eliminada del panel", fullName, null);
    closeSmallModal();
    renderAll();
    showToast("Página eliminada del panel", `${name} sigue disponible en GitHub.`);
  }

  function confirmForgetTokens() {
    const count = Object.keys(state.tokens).length;
    forgetAllTokens();
    closeSmallModal();
    renderAll();
    showToast(
      "Tokens olvidados",
      `${count} ${pluralize(count, "credencial eliminada", "credenciales eliminadas")} de este navegador.`
    );
  }

  function confirmClearActivity() {
    state.activity = [];
    saveActivity();
    closeSmallModal();
    renderAll();
    showToast("Historial limpio", "El registro local de actividad está vacío.");
  }

  /* ============================================================
     Errores legibles
     ============================================================ */

  function rateLimitMessage(error) {
    const reset = error.rateLimit && error.rateLimit.resetAt;
    if (reset) {
      return `GitHub limitó las solicitudes. Intenta de nuevo a las ${new Intl.DateTimeFormat(
        "es",
        { hour: "2-digit", minute: "2-digit" }
      ).format(reset)}.`;
    }
    return "GitHub limitó las solicitudes. Espera unos minutos y vuelve a intentarlo.";
  }

  function describeError(error, context = "generic") {
    if (!(error instanceof API.GitHubError)) {
      return error && error.message
        ? error.message
        : "Ocurrió un error inesperado. Vuelve a intentarlo.";
    }

    if (error.code === "network_error") {
      return "No pudimos conectar con GitHub. Revisa tu conexión a internet y vuelve a intentarlo.";
    }
    if (error.code === "rate_limited") {
      return rateLimitMessage(error);
    }
    if (error.code === "missing_token") {
      return "Falta el token de GitHub.";
    }
    if (error.status === 401) {
      return "El token no es válido o expiró. Crea uno nuevo y actualízalo.";
    }
    if (error.code === "no_push_access" || error.code === "repo_not_accessible") {
      return error.message;
    }
    if (error.status === 403) {
      if (error.code === "rate_limited") return rateLimitMessage(error);
      return "GitHub rechazó la operación. El token necesita permisos de escritura sobre Contents y Pages.";
    }
    if (error.status === 404) {
      if (String(error.path || "").includes("/pages")) {
        return "GitHub no encontró la configuración de Pages. Puede que el repositorio esté vacío o que el token no tenga el permiso Pages.";
      }
      if (context === "token") {
        return "No encontramos el repositorio con ese token. Verifica que el token tenga acceso.";
      }
      if (context === "create") {
        return "No encontramos el repositorio. Verifica la URL y que el token tenga acceso. Si el repositorio es privado, el token necesita permisos sobre él.";
      }
      return "No encontramos el repositorio. Verifica que siga existiendo y que el token tenga acceso.";
    }
    if (error.status === 409) {
      if (error.code === "missing_branch") return error.message;
      return "GitHub reportó un conflicto. Puede que el repositorio haya cambiado mientras publicabas; vuelve a intentarlo.";
    }
    if (error.status === 422) {
      return `GitHub rechazó el cambio: ${error.message}`;
    }
    return error.message || "GitHub rechazó la operación.";
  }

  function describePagesError(error) {
    if (!error) {
      return "No se pudo activar GitHub Pages.";
    }
    if (error.code === "rate_limited") {
      return rateLimitMessage(error);
    }
    if (error.status === 401) {
      return "El token no es válido o expiró.";
    }
    if (error.status === 403) {
      return 'GitHub no autorizó la activación de Pages. Revisa que el token tenga el permiso "Pages: Read & write" (fine-grained) o el alcance "repo" (clásico), y que tu plan permita Pages en este repositorio.';
    }
    if (error.status === 404) {
      return "El repositorio no está listo para Pages o el token no tiene permiso para administrarlo.";
    }
    if (error.status === 409) {
      return "GitHub Pages ya estaba configurado de una forma incompatible. Revisa su origen en los ajustes del repositorio.";
    }
    return `GitHub no activó Pages automáticamente: ${error.message}`;
  }

  function showFormError(container, message) {
    if (!container) return;
    container.innerHTML = `${icon("alert")}<span>${escapeHTML(message)}</span>`;
    container.hidden = false;
  }

  function hideFormError(container) {
    if (!container) return;
    container.hidden = true;
    container.innerHTML = "";
  }

  /* ============================================================
     Eventos
     ============================================================ */

  function closeProjectMenuForAction(target) {
    if (!target.closest(".project-menu-wrap")) closeAllProjectMenus();
  }

  async function handleActionClick(event) {
    // Un clic en el fondo del modal (no dentro de la tarjeta) cierra.
    if (
      event.target.classList &&
      event.target.classList.contains("modal-overlay")
    ) {
      event.preventDefault();
      closeModalUnified();
      return;
    }

    const actionElement = event.target.closest("[data-action]");
    if (!actionElement) return;

    const action = actionElement.dataset.action;
    const id = actionElement.dataset.id;

    if (!actionElement.closest(".project-menu-wrap")) closeAllProjectMenus();

    switch (action) {
      case "new-page":
        event.preventDefault();
        openCreateDrawer();
        break;

      case "toggle-theme":
        toggleTheme();
        break;

      case "toggle-mobile-nav":
        toggleMobileNav();
        break;

      case "close-drawer":
        closeDrawer();
        break;

      case "close-modal":
        closeModalUnified();
        break;

      case "deploy":
        event.preventDefault();
        openDeployModal(id);
        break;

      case "update-token":
        event.preventDefault();
        openTokenModal(id);
        break;

      case "pages-help":
        event.preventDefault();
        openPagesHelpModal(id);
        break;

      case "verify-pages":
        event.preventDefault();
        await verifyProjectPages(id, actionElement);
        break;

      case "show-qr":
        event.preventDefault();
        openQrModal(id);
        break;

      case "download-qr":
        event.preventDefault();
        downloadQrCode(id);
        break;

      case "delete-project":
        event.preventDefault();
        openDeleteModal(id);
        break;

      case "toggle-project-menu": {
        event.preventDefault();
        const wrap = actionElement.closest(".project-menu-wrap");
        const menu = wrap ? $(".card-menu", wrap) : null;
        if (!menu) break;
        const open = menu.classList.contains("is-open");
        closeAllProjectMenus();
        if (!open) {
          menu.classList.add("is-open");
          actionElement.setAttribute("aria-expanded", "true");
          state.openMenu = id;
        }
        break;
      }

      case "copy": {
        event.preventDefault();
        closeAllProjectMenus();
        await copyText(actionElement.dataset.copy || "", "URL copiada al portapapeles");
        break;
      }

      case "choose-files":
        event.preventDefault();
        openFolderPicker();
        break;

      case "change-deploy-token":
        if (!state.deploy) break;
        state.deploy.forceTokenInput = true;
        state.deploy.formError = "";
        state.deploy.enteredToken = "";
        renderDeployModal();
        requestAnimationFrame(() => {
          const input = $("#deploy-token");
          if (input) input.focus({ preventScroll: true });
        });
        break;

      case "cancel-token-change":
        if (!state.deploy) break;
        state.deploy.forceTokenInput = false;
        state.deploy.enteredToken = "";
        state.deploy.formError = "";
        renderDeployModal();
        break;

      case "start-deploy":
        event.preventDefault();
        await startDeployment();
        break;

      case "deploy-another":
        event.preventDefault();
        resetDeploySetup({ keepFiles: false });
        break;

      case "deploy-retry-setup":
        event.preventDefault();
        resetDeploySetup({
          keepFiles: true,
          forceToken: Boolean(
            state.deploy &&
              state.deploy.error &&
              (state.deploy.error.status === 401 || state.deploy.error.status === 403)
          ),
        });
        break;

      case "toggle-token-visibility": {
        event.preventDefault();
        const targetId = actionElement.dataset.target;
        const input = targetId ? document.getElementById(targetId) : null;
        if (!input) break;
        const visible = input.type === "text";
        input.type = visible ? "password" : "text";
        actionElement.setAttribute("aria-label", visible ? "Mostrar token" : "Ocultar token");
        actionElement.title = visible ? "Mostrar token" : "Ocultar token";
        const use = actionElement.querySelector("use");
        if (use) use.setAttribute("href", visible ? "#i-eye" : "#i-eye-off");
        break;
      }

      case "forget-tokens":
        event.preventDefault();
        openForgetTokensModal();
        break;

      case "clear-activity":
        event.preventDefault();
        openClearActivityModal();
        break;

      case "confirm-delete":
        event.preventDefault();
        confirmDeleteProject(id);
        break;

      case "confirm-forget-tokens":
        event.preventDefault();
        confirmForgetTokens();
        break;

      case "confirm-clear-activity":
        event.preventDefault();
        confirmClearActivity();
        break;

      case "reset-projects": {
        event.preventDefault();
        state.query = "";
        state.filter = "all";
        const searchInput = $("#project-search");
        if (searchInput) {
          searchInput.value = "";
          searchInput.focus();
        }
        $$(".filter").forEach((filterButton) => {
          const active = filterButton.dataset.filter === "all";
          filterButton.classList.toggle("is-active", active);
          filterButton.setAttribute("aria-pressed", String(active));
        });
        renderProjects();
        break;
      }

      case "dismiss-toast": {
        const toast = actionElement.closest(".toast");
        if (toast) toast.remove();
        break;
      }

      default:
        break;
    }
  }

  function handleSubmit(event) {
    const form = event.target;
    if (!(form instanceof HTMLFormElement)) return;

    if (form.id === "create-form") {
      event.preventDefault();
      handleCreateSubmit(form);
    } else if (form.id === "token-update-form") {
      event.preventDefault();
      handleTokenUpdate(form);
    }
  }

  function handleInputChange(event) {
    const target = event.target;

    if (target.id === "deploy-token") {
      if (!state.deploy) return;
      state.deploy.enteredToken = target.value;
      state.deploy.formError = "";
      const errorBox = $("#deploy-form-error");
      if (errorBox) errorBox.innerHTML = "";
    } else if (target.id === "deploy-remember") {
      if (!state.deploy) return;
      state.deploy.remember = target.checked;
    } else if (target.id === "deploy-mirror") {
      if (!state.deploy) return;
      state.deploy.mirror = target.checked;
    } else if (target.id === "token-update-remember") {
      if (!state.modal) return;
      state.modal.remember = target.checked;
    }
  }

  function handleChange(event) {
    const target = event.target;

    if (target.id === "deploy-folder-input") {
      handleFileInputChange(target);
    } else if (target.id === "deploy-mirror") {
      if (!state.deploy) return;
      state.deploy.mirror = target.checked;
    } else if (target.id === "deploy-remember") {
      if (!state.deploy) return;
      state.deploy.remember = target.checked;
    } else if (target.id === "token-update-remember") {
      if (!state.modal) return;
      state.modal.remember = target.checked;
    }
  }

  function handleKeydown(event) {
    const activeDialog = getActiveDialog();
    const target = event.target;

    if (event.key === "Tab" && activeDialog) {
      trapFocus(event);
      return;
    }

    if (
      (event.key === "Enter" || event.key === " ") &&
      target &&
      target.closest &&
      target.closest("#deploy-dropzone") &&
      state.deploy &&
      !state.deploy.running
    ) {
      event.preventDefault();
      openFolderPicker();
      return;
    }

    if (event.key === "Escape") {
      if (state.deploy && state.deploy.running) {
        showToast(
          "El despliegue sigue en curso",
          "Espera a que termine antes de cerrar esta ventana.",
          "error"
        );
        return;
      }
      if (state.deploy || state.modal) {
        event.preventDefault();
        closeModalUnified();
        return;
      }
      if (state.drawerOpen) {
        event.preventDefault();
        closeDrawer();
        return;
      }
      if (state.mobileOpen) {
        event.preventDefault();
        closeMobileNav();
        return;
      }
      if (state.openMenu) {
        closeAllProjectMenus();
        return;
      }
      const search = $("#project-search");
      if (search && document.activeElement === search) {
        search.value = "";
        state.query = "";
        renderProjects();
        search.blur();
      }
      return;
    }

    if (state.deploy || state.modal || state.drawerOpen) return;

    const isTyping =
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable);

    if (isTyping) {
      return;
    }

    if (event.key === "/" && state.view === "panel") {
      event.preventDefault();
      const search = $("#project-search");
      if (search) search.focus();
      return;
    }

    if (
      (event.key === "n" || event.key === "N") &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      event.preventDefault();
      openCreateDrawer();
    }
  }

  function handleDragOver(event) {
    if (!state.deploy || state.deploy.running) return;
    const zone = event.target.closest && event.target.closest("#deploy-dropzone");
    if (!zone) return;

    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    zone.classList.add("is-dragging");
  }

  function handleDragLeave(event) {
    if (!state.deploy) return;
    const zone = event.target.closest && event.target.closest("#deploy-dropzone");
    if (!zone) return;
    if (event.relatedTarget && zone.contains(event.relatedTarget)) return;
    zone.classList.remove("is-dragging");
  }

  function handleDrop(event) {
    if (!state.deploy || state.deploy.running) return;
    const zone = event.target.closest && event.target.closest("#deploy-dropzone");
    if (!zone) return;

    event.preventDefault();
    zone.classList.remove("is-dragging");

    // Captura las entradas antes de cualquier await: el DataTransfer deja de
    // ser válido al terminar el evento en varios navegadores.
    if (event.dataTransfer) {
      const snapshot = captureDropSnapshot(event.dataTransfer);
      handleDroppedFiles(snapshot);
    }
  }

  function bindEvents() {
    document.addEventListener("click", (event) => {
      const clickedModalContent = event.target.closest(".modal");
      if (!clickedModalContent && !event.target.closest(".drawer")) {
        closeAllProjectMenus();
      }
      handleActionClick(event);
    });

    document.addEventListener("submit", handleSubmit);
    document.addEventListener("input", handleInputChange);
    document.addEventListener("change", handleChange);
    document.addEventListener("keydown", handleKeydown);

    document.addEventListener("dragover", handleDragOver);
    document.addEventListener("dragleave", handleDragLeave);
    document.addEventListener("drop", handleDrop);
    document.addEventListener("error", handleAvatarImageError, true);
    document.addEventListener("load", handleAvatarImageLoad, true);

    const backdrop = $("#mobile-backdrop");
    if (backdrop) backdrop.addEventListener("click", closeMobileNav);

    const search = $("#project-search");
    if (search) {
      search.addEventListener("input", () => {
        state.query = search.value;
        renderProjects();
      });
    }

    $$(".filter").forEach((button) => {
      button.addEventListener("click", () => {
        state.filter = button.dataset.filter || "all";
        $$(".filter").forEach((filterButton) => {
          const active = filterButton === button;
          filterButton.classList.toggle("is-active", active);
          filterButton.setAttribute("aria-pressed", String(active));
        });
        renderProjects();
      });
    });

    $$("[data-nav]").forEach((link) => {
      link.addEventListener("click", () => closeMobileNav());
    });

    window.addEventListener("hashchange", () => route(true));

    window.addEventListener("resize", () => {
      if (window.innerWidth > 900 && state.mobileOpen) closeMobileNav();
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) renderStats();
    });
  }

  /* ============================================================
     Inicio
     ============================================================ */

  function startUiRefresh() {
    window.setInterval(() => {
      if (document.hidden) return;
      if (state.drawerOpen || state.deploy || state.modal || state.openMenu || state.busy) {
        return;
      }
      const active = document.activeElement;
      if (active && active.closest && active.closest("#projects-grid, .activity-list")) {
        return;
      }
      renderStats();
      renderProjects();
      renderActivities();
    }, 60000);
  }

  function init() {
    loadState();
    applyTheme(state.prefs.theme);
    bindEvents();
    route(false);
    renderAll();
    startUiRefresh();
    window.setTimeout(discoverMissingProjectIcons, 1200);
  }

  // Exponer un pequeño namespace para depuración y pruebas manuales.
  window.GitStore = {
    state,
    renderAll,
    openCreateDrawer,
    openDeployModal,
    refresh: () => {
      loadState();
      renderAll();
    },
  };

  init();
})();
