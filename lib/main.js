const { Disposable, CompositeDisposable, ServiceSelection } = require("lumine");
const path = require("path");
const fs = require("fs");

const WINDOWS_SEPARATORS = path.sep === "\\";
const TRAILING_SEPARATOR = WINDOWS_SEPARATORS ? /[\\/]+$/ : /\/+$/;
const SEPARATORS = WINDOWS_SEPARATORS ? /[\\/]/g : /\//g;
let graphemeSegmenter;

function completeMatchIndices(text, indices) {
  const matches = [...new Set(indices)].sort((a, b) => a - b);
  const completed = [];
  let next = 0;
  graphemeSegmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" });
  // Matching maps folded text back to original UTF-16 indexes. Cover
  // whole graphemes so surrogate pairs, combining marks and emoji stay intact.
  for (const { index, segment } of graphemeSegmenter.segment(text)) {
    while (next < matches.length && matches[next] < index) next++;
    if (next === matches.length) break;
    if (matches[next] < index + segment.length) {
      for (let offset = 0; offset < segment.length; offset++) completed.push(index + offset);
    }
  }
  return completed;
}

function normalizeProjectPath(projectPath) {
  let normalized = path.normalize(projectPath);
  if (WINDOWS_SEPARATORS)
    normalized = normalized.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
  const root = path.parse(normalized).root;
  const trimmed = normalized.replace(TRAILING_SEPARATOR, "");
  return trimmed.length < root.length ? root : trimmed;
}

function withTrailingSeparator(projectPath) {
  const normalized = normalizeProjectPath(projectPath);
  return normalized.endsWith(path.sep) ? normalized : normalized + path.sep;
}

class RecentList {
  constructor(window, launcherSelection) {
    this.window = window;
    this.launcherSelection = launcherSelection;
    this.items = [];
    this.destroyed = false;
    this.historyMutationCount = 0;
    this.historyDirty = false;
    this.pendingRefresh = null;
    this.selectListHost = null;
    this.selectList = null;
    this.disposables = new CompositeDisposable();
    this.disposables.add(lumine.history.onDidChangeProjects(() => this.historyChanged()));
  }

  historyChanged() {
    if (this.destroyed) return;
    this.historyDirty = true;
    if (this.historyMutationCount || !this.selectListHost?.isVisible() || this.pendingRefresh)
      return;
    // Multiple writes in one turn need only the latest snapshot. A new
    // opening or an explicit reload consumes any queued change as well.
    const refresh = () => {
      if (this.pendingRefresh !== refresh) return;
      this.pendingRefresh = null;
      if (!this.historyMutationCount && this.selectListHost?.isVisible())
        void this.selectList.reload();
    };
    this.pendingRefresh = refresh;
    queueMicrotask(refresh);
  }

  ensureSelectList() {
    if (this.destroyed) return null;
    if (this.selectListHost) return this.selectListHost;

    const selectListOptions = {
      emptyMessage: "No matches found",
      items: [],
      getItemId: (item) => this.projectId(item),
      search: { filter: (items, query) => this.filter(items, query) },
      renderItem: (item, options) =>
        this.renderItem(item, options, this.selectList?.getQuery() ?? ""),
      source: {
        mode: "snapshot",
        loadingMessage: "Loading recent projects…",
        load: () => this.loadItems(),
      },
      commands: {
        "recent-list:open": {
          description: "Choose how and where to open the selected project.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "choose-opener"),
        },
        "recent-list:open-in-new-window": {
          description: "Open the project in a new window.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "open-in-new-window"),
        },
        "recent-list:open-in-this-window": {
          description: "Open the project here, restoring the editors it was last left with.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "open-in-this-window"),
        },
        "recent-list:add-to-project": {
          description: "Add the project paths to the folders of the current window.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "add-to-project"),
        },
        "recent-list:insert-paths": {
          description: "Insert the project paths into the active editor.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "insert-paths"),
        },
        "recent-list:open-in-dev-mode": {
          description: "Open the project in a new window in dev mode.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "open-in-dev-mode"),
        },
        "recent-list:open-in-safe-mode": {
          description: "Open the project in a new window in safe mode.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "open-in-safe-mode"),
        },
        "recent-list:refresh": {
          description: "Read the recent projects from the history again.",
          didDispatch: () => this.refresh(),
        },
        "recent-list:open-external": {
          description: "Open each project folder in the default external program.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "open-external"),
        },
        "recent-list:show-in-folder": {
          description: "Show each project folder in the system file manager.",
          didDispatch: ({ detail }) => this.performAction(detail.item, "show-in-folder"),
        },
        "recent-list:remove-from-history": {
          description: "Remove the project from the history, keeping the list open.",
          didDispatch: ({ detail }) => this.deleteSelected(detail.item),
        },
      },
      actions: this.projectActions(),
    };
    this.selectListHost = lumine.workspace.addSelectList(selectListOptions, {
      window: this.window,
      className: "recent-list",
      crumb: "Recent",
    });
    this.selectList = this.selectListHost.getModel();
    this.disposables.add(
      this.selectListHost.onDidOpen(() => {
        this.openingEditor = this.window.getEditorContainer().getActiveEmbeddedTextEditor();
        lumine.commands.invalidateAvailability({ target: this.selectList.getElement() });
      }),
      this.selectListHost.onDidResume(() => {
        if (this.historyDirty) this.historyChanged();
      }),
      this.selectListHost.onDidHide(() => {
        this.pendingRefresh = null;
        this.openingEditor = null;
      }),
    );
    return this.selectListHost;
  }

  projectActions() {
    const itemAction = (command, group, options = {}) => ({
      command,
      context: "item",
      group,
      disposition: "close",
      dispatch: "local",
      ...options,
      enabled: () =>
        !this.historyDirty && !this.selectList?.isLoading() && (options.enabled?.() ?? true),
    });
    return [
      itemAction("recent-list:open-in-new-window", "Open", { primary: true }),
      itemAction("recent-list:open", "Open", { disposition: "push" }),
      itemAction("recent-list:open-in-this-window", "Open"),
      itemAction("recent-list:open-in-dev-mode", "Open"),
      itemAction("recent-list:open-in-safe-mode", "Open"),
      itemAction("recent-list:open-external", "Open", {
        enabled: () => Boolean(this.openExternalService),
        disabledReason: "The open-external package is not available.",
      }),
      itemAction("recent-list:show-in-folder", "Open", {
        enabled: () => Boolean(this.openExternalService),
        disabledReason: "The open-external package is not available.",
      }),
      itemAction("recent-list:add-to-project", "Use"),
      itemAction("recent-list:insert-paths", "Use", {
        enabled: () => Boolean(this.insertionEditor()),
      }),
      itemAction("recent-list:remove-from-history", "History", { disposition: "stay" }),
      {
        command: "recent-list:refresh",
        context: "dialog",
        group: "History",
        disposition: "stay",
        dispatch: "local",
      },
      {
        command: "application:clear-project-history",
        context: "dialog",
        group: "History",
        disposition: "stay",
        dispatch: "workspace",
        when: () => lumine.history.hasProjects?.() ?? lumine.history.getProjects().length > 0,
      },
    ];
  }

  setOpenExternalService(service) {
    this.openExternalService = service;
    if (this.selectList)
      lumine.commands.invalidateAvailability({ target: this.selectList.getElement() });
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.pendingRefresh = null;
    this.items = [];
    this.loadedPaths = null;
    this.pathMatcherCache = null;
    this.openingEditor = null;
    this.launcherSelection = null;
    this.openExternalEdge = null;
    this.openExternalService = null;
    this.disposables.dispose();
    this.selectListHost?.destroy();
    this.selectListHost = null;
    this.selectList = null;
  }

  toggle() {
    return this.ensureSelectList()?.toggle();
  }

  projectId(item) {
    return item.id ?? JSON.stringify(item.originalPaths);
  }

  refresh() {
    this.ensureSelectList();
    return this.selectList?.reload();
  }

  loadItems() {
    this.pendingRefresh = null;
    this.loadedPaths = null;
    this.items = lumine.history.getProjects().map(({ paths }) => ({
      id: JSON.stringify(paths),
      paths: Object.freeze([...new Set(paths.map(withTrailingSeparator))]),
      // History removal uses its exact original spelling and folder order.
      originalPaths: Object.freeze(paths.slice()),
    }));
    this.historyDirty = false;
    return this.items;
  }

  matcherFor(items) {
    // SelectList passes a new array to custom filters. The rows from our source
    // still identify the same immutable path snapshot across query changes.
    const fromSource =
      items.length === this.items.length &&
      items.every((item, index) => item === this.items[index]);
    const paths = fromSource
      ? (this.loadedPaths ??= this.items.flatMap((item) => item.paths))
      : items.flatMap((item) => item.paths);
    if (!this.pathMatcherCache) {
      const matcher = lumine.tools.fuzzyMatcher.setCandidates(paths, { ignoreDiacritics: true });
      this.pathMatcherCache = { paths, matcher };
      return matcher;
    }
    const cache = this.pathMatcherCache;
    if (cache.paths !== paths) {
      if (paths.length !== cache.paths.length || paths.some((path, i) => path !== cache.paths[i]))
        cache.matcher.setCandidates(paths);
      cache.paths = paths;
    }
    return cache.matcher;
  }

  filter(items, query) {
    if (query.length === 0) {
      for (const item of items) {
        item.score = 0;
        item.ibest = -1;
        item.matchIndices = null;
        item.matchOffsets = null;
      }
      return items;
    }
    const matches = new Map(
      this.matcherFor(items)
        .match(query, {
          recordMatchIndexes: true,
          algorithm: "command-t",
        })
        .map((match) => [match.id, match]),
    );
    const scoredItems = [];
    let pathId = 0;
    for (let idx = 0; idx < items.length; idx++) {
      const item = items[idx];
      let best = null;
      let bestIndex = -1;
      for (let i = 0; i < item.paths.length; i++) {
        const result = matches.get(pathId++);
        if (result && result.score > (best?.score ?? 0)) {
          best = result;
          bestIndex = i;
        }
      }
      item.score = best?.score ?? 0;
      item.ibest = bestIndex;
      item.matchIndices = null;
      item.matchOffsets = best?.matchIndexes ?? null;
      if (best) {
        const bestPath = item.paths[bestIndex];
        // Recency bonus: earlier items in history are more recent
        const recencyBonus = 1 + (items.length - idx) / (items.length * 10);
        // Depth bonus: shallower paths are often more important
        const depth = (bestPath.match(SEPARATORS) || []).length;
        const depthBonus = 1 / Math.sqrt(depth || 1);
        item.score *= recencyBonus * depthBonus;
        scoredItems.push(item);
      }
    }
    return scoredItems.sort((a, b) => b.score - a.score);
  }

  renderItem(item, { highlight }, query) {
    // SelectList deliberately skips custom filtering for an empty query.
    // Rendering must therefore discard highlights from the preceding search.
    if (query === "") {
      item.score = 0;
      item.ibest = -1;
      item.matchIndices = null;
      item.matchOffsets = null;
    } else if (item.matchOffsets) {
      // Only visible rows need grapheme boundaries. Expanding folds such
      // as ß → ss can match one character twice.
      item.matchIndices = completeMatchIndices(item.paths[item.ibest], item.matchOffsets);
      item.matchOffsets = null;
    }
    // Indices come from this package's own filter(), not the built-in matcher,
    // so they are passed explicitly rather than left to highlight's default.
    const indices = item.matchIndices || [];
    const li = this.window.getDocument().createElement("li");

    for (let i = 0; i < item.paths.length; i++) {
      const line = this.window.getDocument().createElement("div");
      line.classList.add("primary-line");
      lumine.icons.applyTo(
        line,
        {
          path: item.paths[i],
          context: "recent-list",
          hints: { directory: true },
        },
        { setData: false },
      );
      if (i > 0) {
        line.classList.add("icon-line");
      }
      if (i === item.ibest && indices.length > 0) {
        line.appendChild(highlight(item.paths[i], indices));
      } else {
        line.textContent = item.paths[i];
      }
      li.appendChild(line);
    }

    return li;
  }

  performAction(item, mode = "open-in-new-window") {
    if (this.destroyed || !item) return false;
    const insertionEditor = mode === "insert-paths" ? this.insertionEditor() : null;
    if (mode === "insert-paths" && !insertionEditor) return false;
    const data = this.prepareData(item);
    if (mode === "choose-opener" && data.errs.length)
      throw new Error("Every project folder must be available to use Launcher.");
    if (!data.pathsToOpen.length) {
      return false;
    }
    if (mode === "choose-opener") {
      const launcher = this.launcherSelection.current;
      if (!launcher) throw new Error("The Launcher package is not available.");
      return launcher.open({
        pane: this.window.getEditorContainer().getActivePane(),
        project: { paths: data.pathsToOpen },
      });
    } else if (mode === "open-in-new-window") {
      lumine.application.openWindow({ ...data, newWindow: true });
    } else if (mode === "open-in-dev-mode") {
      lumine.application.openWindow({ ...data, newWindow: true, devMode: true });
    } else if (mode === "open-in-safe-mode") {
      lumine.application.openWindow({ ...data, newWindow: true, safeMode: true });
    } else if (mode === "open-in-this-window") {
      // A partial folder set has a different session key from this history entry.
      if (data.errs.length) return false;
      return lumine.project.setState(data.pathsToOpen);
    } else if (mode === "add-to-project") {
      lumine.project.addPaths(data.pathsToOpen, { mustExist: true });
    } else if (mode === "open-external") {
      if (!this.openExternalService) {
        lumine.notifications.addWarning("The `open-external` package is not available");
        return false;
      }
      return Promise.all(
        data.pathsToOpen.map((projectPath) => this.openExternalService.openExternal(projectPath)),
      );
    } else if (mode === "show-in-folder") {
      if (!this.openExternalService) {
        lumine.notifications.addWarning("The `open-external` package is not available");
        return false;
      }
      return Promise.all(
        data.pathsToOpen.map((projectPath) => this.openExternalService.showInFolder(projectPath)),
      );
    } else if (mode === "insert-paths") {
      if (this.insertionEditor() !== insertionEditor) return false;
      insertionEditor.insertText(data.pathsToOpen.join("\n"), { selection: true });
    }
    return true;
  }

  insertionEditor() {
    const editor = this.openingEditor;
    if (this.destroyed || !editor || editor.isDestroyed() || editor.isReadOnly()) return null;
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(editor);
    if (pane) return pane.getContainer()?.getWindow() === this.window ? editor : null;
    const element = editor.getElement();
    return element.isConnected && workspace.getWindowForElement(element) === this.window
      ? editor
      : null;
  }

  async deleteSelected(item) {
    if (this.destroyed || !item || !this.selectList) return;
    const model = this.selectList;
    const host = this.selectListHost;
    const sessionId = model.getActionContext().sessionId;
    const query = model.getQuery();
    const selectedId = model.getSelectedItemId();
    const ownsModel = () =>
      !this.destroyed &&
      !model.destroyed &&
      this.selectList === model &&
      this.selectListHost === host;
    const ownsSession = () => ownsModel() && model.getActionContext().sessionId === sessionId;
    this.historyMutationCount++;
    try {
      // Persist the requested removal even if the package closes in the meantime.
      // The history event is coalesced with this update so it cannot reset selection.
      await lumine.history.removeProject(item.originalPaths);
      if (!ownsModel() || (!ownsSession() && !host.isVisible())) return;
      const preservePosition =
        ownsSession() && model.getQuery() === query && model.getSelectedItemId() === selectedId;
      const scrollTop = preservePosition ? model.getScrollTop() : null;
      // This snapshot consumes all history events seen so far. A later event
      // while the rows render must still publish a fresh snapshot in finally.
      const updating = model.setItems(
        this.loadItems(),
        preservePosition ? { selection: { mode: "preserve-position" } } : undefined,
      );
      // The custom filter publishes the selection before the rows finish rendering.
      const intendedId = model.getSelectedItemId();
      await updating;
      if (
        preservePosition &&
        ownsSession() &&
        model.getQuery() === query &&
        model.getSelectedItemId() === intendedId
      ) {
        model.setScrollTop(scrollTop);
      }
    } finally {
      this.historyMutationCount--;
      if (!this.historyMutationCount && this.historyDirty && ownsModel() && host.isVisible())
        await model.setItems(this.loadItems());
    }
  }

  prepareData(item) {
    const pathsToOpen = [];
    const errs = [];
    for (let projectPath of item.paths) {
      try {
        if (!fs.statSync(projectPath).isDirectory()) throw new Error("Not a directory");
        pathsToOpen.push(normalizeProjectPath(projectPath));
      } catch {
        errs.push(projectPath);
      }
    }
    if (errs.length) {
      const multiple = errs.length > 1;
      const message = multiple
        ? `${errs.length} project directories are unavailable`
        : "Project directory is unavailable";
      lumine.notifications.addError(message, {
        detail: errs.join("\n"),
        detailCollapsed: multiple,
        ...(multiple ? { dismissable: true } : {}),
      });
    }
    return { pathsToOpen, errs };
  }
}

module.exports = {
  provideBackgroundTips() {
    return {
      packageName: "recent-list",
      tips: [
        "You can reopen a project you worked on earlier with {{ 'recent-list:toggle' | keystroke }}",
      ],
    };
  },

  activate() {
    this.windows = new Map();
    this.externalEdges = new Map();
    this.launcherSelection = new ServiceSelection();
    this.recentList = this.forWindow(lumine.workspace.getMainWindow());
    this.subscriptions = new CompositeDisposable(
      lumine.commands.add("lumine-workspace", {
        "recent-list:toggle": (event) =>
          this.forWindow(event.context?.window ?? lumine.workspace.getMainWindow()).toggle(),
      }),
    );
  },

  forWindow(window) {
    let record = this.windows.get(window);
    if (!record) {
      const view = new RecentList(window, this.launcherSelection);
      view.setOpenExternalService([...this.externalEdges.values()].at(-1) ?? null);
      const lease = window.onWillDestroy(() => {
        this.windows.delete(window);
        lease.dispose();
        view.destroy();
      });
      record = { view, lease };
      this.windows.set(window, record);
    }
    return record.view;
  },

  deactivate() {
    this.launcherSelection?.dispose();
    this.subscriptions?.dispose();
    for (const { view, lease } of this.windows?.values() ?? []) {
      lease.dispose();
      view.destroy();
    }
    this.windows?.clear();
    this.externalEdges?.clear();
    this.launcherSelection = null;
    this.recentList = null;
  },

  provideRecentList() {
    const windows = this.windows;
    return {
      toggle: ({
        window = lumine.workspace.getFocusedWindow() ?? lumine.workspace.getMainWindow(),
      } = {}) => {
        if (this.windows !== windows || !this.subscriptions || this.subscriptions.disposed) return;
        return this.forWindow(window).toggle();
      },
    };
  },

  consumeLauncher(service, delivery) {
    return this.launcherSelection?.add(service, delivery) ?? new Disposable();
  },

  consumeOpenExternal(service) {
    const edges = this.externalEdges,
      token = {};
    const select = () => {
      for (const { view } of this.windows.values())
        view.setOpenExternalService([...edges.values()].at(-1) ?? null);
    };
    edges.set(token, service);
    select();
    return new Disposable(() => {
      edges.delete(token);
      if (this.externalEdges === edges) select();
    });
  },
};
