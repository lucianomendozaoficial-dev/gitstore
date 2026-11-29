/* ============================================================
   GitStore — cliente mínimo de la API de GitHub
   Sin dependencias. Se ejecuta directamente en el navegador.
   ============================================================ */

(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.GitHubAPI = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const API_BASE = "https://api.github.com";
  const API_VERSION = "2022-11-28";
  const BLOB_CONCURRENCY = 4;

  class GitHubError extends Error {
    constructor(message, options = {}) {
      super(message);
      this.name = "GitHubError";
      this.status = options.status || 0;
      this.code = options.code || "github_error";
      this.details = options.details || null;
      this.rateLimit = options.rateLimit || null;
      this.path = options.path || "";
    }
  }

  function encodePathPart(value) {
    return encodeURIComponent(String(value));
  }

  function encodeRef(branch) {
    return String(branch)
      .split("/")
      .map(encodePathPart)
      .join("/");
  }

  function repoEndpoint(owner, repo) {
    return `/repos/${encodePathPart(owner)}/${encodePathPart(repo)}`;
  }

  function parseRepositoryInput(rawValue) {
    let input = String(rawValue || "").trim();

    if (!input) {
      throw new GitHubError("Escribe la URL de un repositorio de GitHub.", {
        code: "invalid_repo",
      });
    }

    if (/\s/.test(input)) {
      throw new GitHubError("La URL del repositorio no puede tener espacios.", {
        code: "invalid_repo",
      });
    }

    // git@github.com:usuario/repositorio.git
    const sshMatch = input.match(/^git@github\.com:([^/]+)\/(.+?)(?:\.git)?\/?$/i);
    if (sshMatch) {
      return finish(sshMatch[1], sshMatch[2]);
    }

    // github.com/usuario/repositorio
    if (/^(?:www\.)?github\.com\//i.test(input)) {
      input = `https://${input}`;
    }

    // https://github.com/usuario/repositorio(.git)
    if (/^https?:\/\//i.test(input)) {
      let parsed;
      try {
        parsed = new URL(input);
      } catch {
        throw new GitHubError("La URL no es válida. Revisa el formato.", {
          code: "invalid_repo",
        });
      }

      const host = parsed.hostname.toLowerCase();
      if (host !== "github.com" && host !== "www.github.com") {
        throw new GitHubError("La URL debe pertenecer a github.com.", {
          code: "invalid_repo",
        });
      }

      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts.length < 2) {
        throw new GitHubError(
          "La URL debe incluir el usuario y el repositorio: github.com/usuario/repositorio.",
          { code: "invalid_repo" }
        );
      }

      if (parts.length > 2) {
        throw new GitHubError(
          "Esa URL apunta a una carpeta o archivo. Usa la URL principal del repositorio.",
          { code: "invalid_repo" }
        );
      }

      return finish(decodeURIComponent(parts[0]), decodeURIComponent(parts[1]));
    }

    // usuario/repositorio
    const parts = input.split("/").filter(Boolean);
    if (parts.length !== 2) {
      throw new GitHubError(
        "No pudimos reconocer el repositorio. Usa github.com/usuario/repositorio o usuario/repositorio.",
        { code: "invalid_repo" }
      );
    }

    return finish(parts[0], parts[1]);

    function finish(owner, repo) {
      owner = String(owner).trim().replace(/\.git$/i, "");
      repo = String(repo).trim().replace(/\.git$/i, "").replace(/\/+$/, "");

      if (!isValidOwner(owner)) {
        throw new GitHubError(
          "El usuario u organización del repositorio no es válido.",
          { code: "invalid_repo" }
        );
      }
      if (!isValidRepoName(repo)) {
        throw new GitHubError("El nombre del repositorio no es válido.", {
          code: "invalid_repo",
        });
      }

      return {
        owner,
        repo,
        fullName: `${owner}/${repo}`,
        repoUrl: `https://github.com/${owner}/${repo}`,
      };
    }
  }

  function isValidOwner(owner) {
    return /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner);
  }

  function isValidRepoName(repo) {
    return (
      /^[A-Za-z0-9._-]{1,100}$/.test(repo) &&
      repo !== "." &&
      repo !== ".." &&
      !repo.endsWith(".git")
    );
  }

  function normalizeFilePath(path) {
    const normalized = String(path || "")
      .replace(/\\/g, "/")
      .replace(/^\/+/, "")
      .replace(/\/{2,}/g, "/");

    if (!normalized || normalized.split("/").some((part) => !part || part === "." || part === "..")) {
      throw new GitHubError(`La ruta "${path}" no es válida para GitHub.`, {
        code: "invalid_path",
      });
    }

    return normalized;
  }

  function arrayBufferToBase64(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const chunkSize = 0x8000;
    const chunks = [];

    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      chunks.push(String.fromCharCode.apply(null, bytes.subarray(offset, offset + chunkSize)));
    }

    return btoa(chunks.join(""));
  }

  function utf8ToBase64(text) {
    return arrayBufferToBase64(new TextEncoder().encode(text));
  }

  function buildPagesUrl(owner, repo) {
    const login = String(owner).toLowerCase();
    const name = String(repo).toLowerCase();
    if (name === `${login}.github.io`) {
      return `https://${login}.github.io/`;
    }
    return `https://${login}.github.io/${name}/`;
  }

  function isRateLimited(response, data) {
    const remaining = response.headers.get("x-ratelimit-remaining");
    if (response.status === 429) return true;
    if (response.status === 403 && remaining === "0") return true;
    const message = String((data && data.message) || "").toLowerCase();
    return (
      response.status === 403 &&
      (message.includes("rate limit") || message.includes("abuse detection"))
    );
  }

  function buildApiError(response, data, path) {
    const remaining = Number(response.headers.get("x-ratelimit-remaining"));
    const resetHeader = Number(response.headers.get("x-ratelimit-reset"));
    const retryAfter = Number(response.headers.get("retry-after"));
    const rateLimit = {
      remaining: Number.isFinite(remaining) ? remaining : null,
      resetAt: resetHeader ? new Date(resetHeader * 1000) : null,
      retryAfter: Number.isFinite(retryAfter) ? retryAfter : null,
    };

    if (isRateLimited(response, data)) {
      return new GitHubError(
        "GitHub limitó las solicitudes. Espera unos minutos y vuelve a intentarlo.",
        {
          status: response.status,
          code: "rate_limited",
          details: data || null,
          rateLimit,
          path,
        }
      );
    }

    let message = data && data.message ? data.message : `GitHub respondió ${response.status}.`;
    if (Array.isArray(data && data.errors) && data.errors.length) {
      const details = data.errors
        .map((item) => item.message || item.code)
        .filter(Boolean)
        .join(". ");
      if (details) message = `${message}: ${details}`;
    }

    const codes = {
      401: "unauthorized",
      403: "forbidden",
      404: "not_found",
      409: "conflict",
      422: "validation_failed",
    };

    return new GitHubError(message, {
      status: response.status,
      code: codes[response.status] || "github_error",
      details: data || null,
      rateLimit,
      path,
    });
  }

  class GitHubClient {
    constructor(token) {
      this.token = String(token || "").trim();
      this._user = null;

      if (!this.token) {
        throw new GitHubError("Falta el token de GitHub.", {
          code: "missing_token",
        });
      }
    }

    async request(method, path, options = {}) {
      const headers = {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": API_VERSION,
        Authorization: `Bearer ${this.token}`,
        ...(options.headers || {}),
      };

      const init = {
        method,
        headers,
        cache: "no-store",
      };

      if (options.body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(options.body);
      }

      let response;
      try {
        response = await fetch(`${API_BASE}${path}`, init);
      } catch (error) {
        if (error && error.name === "AbortError") {
          throw new GitHubError("La solicitud a GitHub se canceló.", {
            code: "aborted",
            path,
          });
        }
        throw new GitHubError(
          "No pudimos conectar con GitHub. Revisa tu conexión a internet e inténtalo de nuevo.",
          { code: "network_error", path }
        );
      }

      let data = null;
      const text = await response.text();
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = { message: text.slice(0, 300) };
        }
      }

      if (!response.ok) {
        throw buildApiError(response, data, path);
      }

      return {
        data,
        headers: response.headers,
        status: response.status,
      };
    }

    async getUser() {
      if (this._user) return this._user;
      const { data } = await this.request("GET", "/user");
      this._user = data;
      return data;
    }

    async getRepository(owner, repo) {
      const { data } = await this.request("GET", repoEndpoint(owner, repo));
      return data;
    }

    async createRepository(owner, repo, { isPrivate = false, description = "" } = {}) {
      const user = await this.getUser();
      const sameOwner = String(owner).toLowerCase() === String(user.login).toLowerCase();
      const endpoint = sameOwner
        ? "/user/repos"
        : `/orgs/${encodePathPart(owner)}/repos`;

      const { data } = await this.request("POST", endpoint, {
        body: {
          name: repo,
          private: Boolean(isPrivate),
          auto_init: false,
          has_issues: true,
          has_projects: false,
          has_wiki: false,
          description:
            description || "Sitio publicado con GitStore · GitHub Pages",
        },
      });
      return data;
    }

    async listBranches(owner, repo, perPage = 1) {
      const { data } = await this.request(
        "GET",
        `${repoEndpoint(owner, repo)}/branches?per_page=${perPage}`
      );
      return Array.isArray(data) ? data : [];
    }

    async getRef(owner, repo, branch) {
      const { data } = await this.request(
        "GET",
        `${repoEndpoint(owner, repo)}/git/ref/heads/${encodeRef(branch)}`
      );
      return data;
    }

    async getCommit(owner, repo, sha) {
      const { data } = await this.request(
        "GET",
        `${repoEndpoint(owner, repo)}/git/commits/${encodePathPart(sha)}`
      );
      return data;
    }

    async createBlob(owner, repo, base64Content) {
      const { data } = await this.request("POST", `${repoEndpoint(owner, repo)}/git/blobs`, {
        body: {
          content: base64Content,
          encoding: "base64",
        },
      });
      return data;
    }

    async createTree(owner, repo, tree, baseTree) {
      const body = { tree };
      if (baseTree) body.base_tree = baseTree;
      const { data } = await this.request("POST", `${repoEndpoint(owner, repo)}/git/trees`, {
        body,
      });
      return data;
    }

    async createCommit(owner, repo, { message, tree, parents = [] }) {
      const { data } = await this.request(
        "POST",
        `${repoEndpoint(owner, repo)}/git/commits`,
        { body: { message, tree, parents } }
      );
      return data;
    }

    async updateRef(owner, repo, branch, sha) {
      const { data } = await this.request(
        "PATCH",
        `${repoEndpoint(owner, repo)}/git/refs/heads/${encodeRef(branch)}`,
        { body: { sha, force: false } }
      );
      return data;
    }

    async initializeEmptyRepository(owner, repo) {
      const { data } = await this.request(
        "PUT",
        `${repoEndpoint(owner, repo)}/contents/.nojekyll`,
        {
          body: {
            message: "Inicializar GitHub Pages con GitStore",
            content: utf8ToBase64("\n"),
          },
        }
      );
      return data;
    }

    async getPages(owner, repo) {
      const { data } = await this.request("GET", `${repoEndpoint(owner, repo)}/pages`);
      return data;
    }

    async createPages(owner, repo, branch) {
      const { data } = await this.request("POST", `${repoEndpoint(owner, repo)}/pages`, {
        body: {
          source: {
            branch,
            path: "/",
          },
        },
      });
      return data;
    }

    async updatePages(owner, repo, branch) {
      const { data } = await this.request("PUT", `${repoEndpoint(owner, repo)}/pages`, {
        body: {
          source: {
            branch,
            path: "/",
          },
        },
      });
      return data;
    }

    async ensurePages(owner, repo, branch) {
      let current = null;

      try {
        current = await this.getPages(owner, repo);
      } catch (error) {
        if (error.status !== 404) throw error;
      }

      if (!current) {
        try {
          return await this.createPages(owner, repo, branch);
        } catch (error) {
          if (error.status !== 409) throw error;

          // Pages se creó en paralelo o ya existía: leer y actualizar la rama.
          current = await this.getPages(owner, repo);
          if (!current) throw error;
        }
      }

      const sourceBranch = current.source && current.source.branch;
      const sourcePath = (current.source && current.source.path) || "/";

      if (sourceBranch !== branch || sourcePath !== "/") {
        return this.updatePages(owner, repo, branch);
      }

      return current;
    }

    async getLatestPagesBuild(owner, repo) {
      try {
        const { data } = await this.request(
          "GET",
          `${repoEndpoint(owner, repo)}/pages/builds/latest`
        );
        return data;
      } catch (error) {
        if (error.status === 404) return null;
        throw error;
      }
    }

    async setRepositoryHomepage(owner, repo, homepage) {
      const { data } = await this.request("PATCH", repoEndpoint(owner, repo), {
        body: { homepage },
      });
      return data;
    }
  }

  async function mapWithConcurrency(items, limit, worker) {
    let nextIndex = 0;
    const results = new Array(items.length);
    const workers = Array.from(
      { length: Math.min(limit, Math.max(items.length, 1)) },
      async () => {
        while (nextIndex < items.length) {
          const index = nextIndex;
          nextIndex += 1;
          results[index] = await worker(items[index], index);
        }
      }
    );
    await Promise.all(workers);
    return results;
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Publica un conjunto de archivos en un repositorio y activa GitHub Pages.
   *
   * files: [{ path: "index.html", file: File }]
   * onStep(id, status, data): id ∈ repo | upload | commit | pages | verify
   * onProgress(completed, total, bytes): avance de la subida de blobs.
   */
  async function deployToGitHub(client, options) {
    const {
      owner,
      repo,
      files,
      mirror = true,
      onStep = () => {},
      onProgress = () => {},
    } = options;

    if (!Array.isArray(files) || files.length === 0) {
      throw new GitHubError("La carpeta está vacía. Agrega al menos un archivo.", {
        code: "empty_folder",
      });
    }

    const prepared = [];
    const seen = new Set();
    let totalBytes = 0;

    for (const entry of files) {
      const path = normalizeFilePath(entry.path);
      if (seen.has(path)) {
        throw new GitHubError(`Hay dos archivos con la misma ruta: ${path}.`, {
          code: "duplicate_path",
        });
      }
      seen.add(path);
      totalBytes += entry.file.size;
      prepared.push({ path, file: entry.file });
    }

    const hasNoJekyll = prepared.some((entry) => entry.path === ".nojekyll");
    if (!hasNoJekyll) {
      const noJekyllFile = new File(["\n"], ".nojekyll", { type: "text/plain" });
      totalBytes += noJekyllFile.size;
      prepared.push({ path: ".nojekyll", file: noJekyllFile });
    }

    prepared.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

    onStep("repo", "active");
    let repoInfo = await client.getRepository(owner, repo);
    let branch = repoInfo.default_branch || "main";
    let initialized = false;
    let parentSha = null;
    let baseTreeSha = null;

    try {
      const ref = await client.getRef(owner, repo, branch);
      parentSha = ref.object.sha;
      const parentCommit = await client.getCommit(owner, repo, parentSha);
      baseTreeSha = parentCommit.tree.sha;
    } catch (error) {
      if (error.status !== 404 && error.status !== 409) throw error;

      const branches = await client.listBranches(owner, repo, 1);
      if (branches.length > 0) {
        throw new GitHubError(
          `La rama "${branch}" no existe en el repositorio. Cambia la rama predeterminada en GitHub o vuelve a conectar la página.`,
          { status: 409, code: "missing_branch" }
        );
      }

      // Un repositorio vacío no permite crear un commit por la API de Git.
      // Inicializamos la rama con .nojekyll y luego reemplazamos el árbol.
      await client.initializeEmptyRepository(owner, repo);
      initialized = true;
      await sleep(550);

      repoInfo = await client.getRepository(owner, repo);
      branch = repoInfo.default_branch || branch || "main";

      let ref = null;
      for (let attempt = 0; attempt < 3 && !ref; attempt += 1) {
        try {
          ref = await client.getRef(owner, repo, branch);
        } catch (retryError) {
          if (retryError.status !== 404 || attempt === 2) throw retryError;
          await sleep(450);
        }
      }

      parentSha = ref.object.sha;
      const parentCommit = await client.getCommit(owner, repo, parentSha);
      baseTreeSha = parentCommit.tree.sha;
    }

    onStep("repo", "done", {
      branch,
      initialized,
      repo: repoInfo,
    });

    onStep("upload", "active", { total: prepared.length, bytes: totalBytes });
    let uploadedBytes = 0;
    let completed = 0;

    const shas = await mapWithConcurrency(prepared, BLOB_CONCURRENCY, async (entry) => {
      const buffer = await entry.file.arrayBuffer();
      const content = arrayBufferToBase64(buffer);
      const blob = await client.createBlob(owner, repo, content);
      uploadedBytes += entry.file.size;
      completed += 1;
      onProgress(completed, prepared.length, uploadedBytes, totalBytes);
      return blob.sha;
    });

    onStep("upload", "done", {
      total: prepared.length,
      bytes: totalBytes,
      uploaded: completed,
    });

    onStep("commit", "active");
    const treeEntries = prepared.map((entry, index) => ({
      path: entry.path,
      mode: "100644",
      type: "blob",
      sha: shas[index],
    }));

    const tree = await client.createTree(
      owner,
      repo,
      treeEntries,
      mirror ? null : baseTreeSha
    );

    const commit = await client.createCommit(owner, repo, {
      message: `Publicar sitio con GitStore · ${prepared.length} archivo${
        prepared.length === 1 ? "" : "s"
      }`,
      tree: tree.sha,
      parents: parentSha ? [parentSha] : [],
    });

    await client.updateRef(owner, repo, branch, commit.sha);
    onStep("commit", "done", {
      sha: commit.sha,
      htmlUrl: `${repoInfo.html_url}/commit/${commit.sha}`,
      branch,
      files: prepared.length,
      bytes: totalBytes,
      initialized,
    });

    onStep("pages", "active");
    let pages = null;
    let pagesError = null;

    try {
      pages = await client.ensurePages(owner, repo, branch);
    } catch (error) {
      pagesError = error;
    }

    const pagesUrl =
      (pages && (pages.html_url || pages.url)) || buildPagesUrl(owner, repo);

    if (pagesError) {
      onStep("pages", "error", { error: pagesError });
    } else {
      onStep("pages", "done", { branch, pages });
    }

    onStep("verify", "active");
    let build = null;
    if (!pagesError) {
      try {
        build = await client.getLatestPagesBuild(owner, repo);
      } catch {
        build = null;
      }
    }
    const buildStatus = build && build.status ? build.status : pagesError ? "blocked" : "building";
    onStep("verify", pagesError ? "error" : "done", {
      build,
      buildStatus,
      pagesUrl,
    });

    return {
      repo: repoInfo,
      branch,
      initialized,
      files: prepared.length,
      bytes: totalBytes,
      commit: {
        sha: commit.sha,
        htmlUrl: `${repoInfo.html_url}/commit/${commit.sha}`,
        message: commit.message,
      },
      pages: pages
        ? {
            ...pages,
            url: pagesUrl,
            source: pages.source || { branch, path: "/" },
          }
        : null,
      pagesError,
      pagesUrl,
      build,
      buildStatus,
    };
  }

  return {
    API_BASE,
    GitHubClient,
    GitHubError,
    deployToGitHub,
    parseRepositoryInput,
    buildPagesUrl,
    normalizeFilePath,
    arrayBufferToBase64,
    utf8ToBase64,
    mapWithConcurrency,
  };
});
