window.__ModuleLoader__.load({
  id: "yxl-dsh-daily-report",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    /**
     * 设置页（浏览器半边）：在 设置 → 日报 里配置
     *   * 日报目录（reportRoot）
     *   * 参考来源：Git 提交 / 目录素材（可同时勾选）
     *   * 目录素材的路径、当日判定、深度/数量、图片识别开关
     *
     * 数据面不经过自定义 RPC：DSH 的 ctx.configForms 把 host 侧 entry config 的
     * volatile 字段投影成可读写表单，写回 profile 的 cordis.patch.yml。host 的
     * daily_report 每次执行都会重新 .get() 这些引用，所以保存后立即生效。
     *
     * 命名空间 = 当前 profile 条目的 id：patch 注入时是 `daily-report`，bundle
     * 装载时可能是 `include:daily-report`；都不受这里硬编码，先按候选找，再由
     * schema 特征（reportRoot + includeDirectoryEvidence）兜底。
     */
    const React = require("react");
    const h = React.createElement;

    const NS = "settings.dailyReport";

    const zh = {
      title: "日报",
      description: "配置日报目录与参考来源。保存后立即生效，无需重启。",
      loading: "正在读取日报设置…",
      missing: "没有找到 daily-report 的配置条目：请确认插件已加载。",
      unavailable: "设置当前不可写（可能被更高层配置覆盖）。",
      reportRootTitle: "日报目录",
      reportRoot: "日报目录",
      reportRootHint: "日报会写入该目录下的 {yyyy-mm}\\{yyyy-mm-dd}-日报.txt",
      inputPlaceholder: "例如 D:\\www\\xt-api\\.kilo\\daily_reports",
      sourcesTitle: "参考来源",
      sourcesHint: "勾选后，取证时把对应来源一起带进日报草稿；它们只作归纳依据，不会原样写进正文。",
      git: "Git 提交",
      gitHint: "当天本人的提交标题与改动集中的模块（按日期过滤、按作者归纳）。",
      gitRepo: "Git 仓库目录",
      gitRepoHint: "留空则从日报目录反推（祖父目录），一般不用填。",
      gitMaxCommits: "最多提交条数",
      dir: "目录素材",
      dirHint: "扫描所选目录里当日新建（或修改）的文本、图片与文件夹。",
      dirPath: "素材目录",
      dirPathHint: "例如放今日笔记、截图、交付物的文件夹；日报目录本身会被自动排除。",
      dirMatch: "当日判定",
      created: "按创建时间",
      modified: "按修改时间",
      maxDepth: "递归层数",
      maxFiles: "最多素材条数",
      readImages: "读取图片内容",
      readImagesHint: "用当前配置的大模型识别图片并给出描述；关闭后只列文件名。",
      maxImages: "最多识别图片数",
      textChars: "每个文本摘录字数",
      choose: "选择目录",
      chooseUnavailable: "当前环境没有目录选择器，请手动填写路径。",
      pickFailed: "选择目录失败：{message}",
      save: "保存",
      saving: "保存中…",
      saved: "已保存，下一次取证 / 草稿立即生效。",
      discard: "放弃修改",
      dirty: "有未保存的修改",
      saveFailed: "保存失败：{message}",
      invalidNumber: "「{field}」必须是大于等于 1 的整数",
      rootEmpty: "日报目录不能为空",
      sourceNote: "设置保存在 profile 的 cordis.patch.yml；插件会把生效值同步给独立 CLI。",
    };

    const en = {
      title: "Daily report",
      description: "Configure the report directory and evidence sources. Changes apply immediately.",
      loading: "Loading daily report settings…",
      missing: "No daily-report configuration entry was found. Check that the plugin is loaded.",
      unavailable: "Settings are read-only right now (a higher configuration layer may override them).",
      reportRootTitle: "Report directory",
      reportRoot: "Report directory",
      reportRootHint: "Reports are written under this directory as {yyyy-mm}\\{yyyy-mm-dd}-日报.txt",
      inputPlaceholder: "e.g. D:\\www\\xt-api\\.kilo\\daily_reports",
      sourcesTitle: "Evidence sources",
      sourcesHint: "Checked sources feed the report draft as evidence only; they are never copied verbatim.",
      git: "Git commits",
      gitHint: "Today's own commit subjects and the modules they touch.",
      gitRepo: "Git repository directory",
      gitRepoHint: "Empty derives it from the report directory (grandparent). Usually not needed.",
      gitMaxCommits: "Max commits",
      dir: "Directory files",
      dirHint: "Scan the chosen directory for files, images and folders created (or modified) today.",
      dirPath: "Source directory",
      dirPathHint: "e.g. a folder of today's notes, screenshots and deliverables; the report directory is excluded.",
      dirMatch: "Today's date by",
      created: "Creation time",
      modified: "Modification time",
      maxDepth: "Max depth",
      maxFiles: "Max items",
      readImages: "Read image content",
      readImagesHint: "Describe images with the configured model; when off, only file names are listed.",
      maxImages: "Max images read",
      textChars: "Text excerpt length",
      choose: "Choose directory",
      chooseUnavailable: "No directory picker is available here; type the path manually.",
      pickFailed: "Cannot pick a directory: {message}",
      save: "Save",
      saving: "Saving…",
      saved: "Saved. Applies to the next evidence collection or draft.",
      discard: "Discard",
      dirty: "Unsaved changes",
      saveFailed: "Save failed: {message}",
      invalidNumber: "“{field}” must be an integer greater than or equal to 1",
      rootEmpty: "The report directory cannot be empty",
      sourceNote: "Settings persist in the profile cordis.patch.yml; the plugin mirrors them to the standalone CLI.",
    };

    const NS_CANDIDATES = [
      "yxl-dsh-daily-report",
      "include:yxl-dsh-daily-report",
      "daily-report",
      "include:daily-report",
    ];

    /** 极简 store：满足 useSyncExternalStore 所需的 getSnapshot/subscribe。 */
    function createStore(initial) {
      let snapshot = initial;
      const listeners = new Set();
      return {
        getSnapshot() { return snapshot; },
        subscribe(listener) {
          listeners.add(listener);
          return () => { listeners.delete(listener); };
        },
        set(next) {
          snapshot = next;
          for (const listener of [...listeners]) listener();
        },
      };
    }

    /** 在 schema JSON 里找 reportRoot + includeDirectoryEvidence 两个键。 */
    function looksLikeDailyConfig(node) {
      if (node === null || typeof node !== "object") return false;
      const dict = node.dict;
      if (dict !== null && typeof dict === "object" &&
          Object.prototype.hasOwnProperty.call(dict, "reportRoot") &&
          Object.prototype.hasOwnProperty.call(dict, "includeDirectoryEvidence")) {
        return true;
      }
      for (const child of Object.values(node)) {
        if (looksLikeDailyConfig(child)) return true;
      }
      return false;
    }

    function findNamespace(namespaces) {
      for (const candidate of NS_CANDIDATES) {
        const hit = namespaces.find((row) => row.ns === candidate);
        if (hit !== undefined) return hit.ns;
      }
      for (const row of namespaces) {
        if (looksLikeDailyConfig(row.schema)) return row.ns;
      }
      return undefined;
    }

    function num(value, fallback) {
      const n = typeof value === "number" ? value : Number(value);
      return Number.isFinite(n) ? n : fallback;
    }

    /** 把 host 的 schema-resolved value 收敛成表单草稿。 */
    function draftFromValue(value) {
      const v = value !== null && typeof value === "object" ? value : {};
      return {
        reportRoot: typeof v.reportRoot === "string" ? v.reportRoot : "",
        includeGitEvidence: v.includeGitEvidence !== false,
        gitRepo: typeof v.gitRepo === "string" ? v.gitRepo : "",
        gitMaxCommits: num(v.gitMaxCommits, 40),
        includeDirectoryEvidence: v.includeDirectoryEvidence === true,
        directoryPath: typeof v.directoryPath === "string" ? v.directoryPath : "",
        directoryMatch: v.directoryMatch === "modified" ? "modified" : "created",
        directoryMaxDepth: num(v.directoryMaxDepth, 3),
        directoryMaxFiles: num(v.directoryMaxFiles, 40),
        directoryReadImages: v.directoryReadImages !== false,
        directoryMaxImages: num(v.directoryMaxImages, 6),
        directoryTextChars: num(v.directoryTextChars, 800),
      };
    }

    /** 设置页的数据控制器：订阅 settings.describe 镜像，写入通过 ConfigForm.mutate。 */
    class PageController {
      constructor(ctx) {
        this.ctx = ctx;
        this.describe = ctx.configForms.describe();
        this.form = undefined;
        this.namespace = undefined;
        this.offForm = undefined;
        this.error = undefined;
        this.store = createStore({
          status: "loading",
          value: undefined,
          revision: undefined,
          writable: false,
          namespace: undefined,
          error: undefined,
        });
        this.offDescribe = this.describe.subscribe(() => this.sync());
        this.sync();
        this.describe.ensure().catch((error) => {
          this.error = error instanceof Error ? error.message : String(error);
          this.publish();
        });
      }

      sync() {
        const snapshot = this.describe.getSnapshot();
        const view = snapshot.view;
        const namespaces = view === undefined ? [] : view.namespaces;
        const next = view === undefined ? undefined : findNamespace(namespaces);
        if (next !== this.namespace) {
          if (this.offForm !== undefined) {
            this.offForm();
            this.offForm = undefined;
          }
          this.namespace = next;
          this.form = next === undefined ? undefined : this.ctx.configForms.get(next);
          if (this.form !== undefined) {
            this.offForm = this.form.subscribe(() => this.publish());
          }
        }
        this.publish();
      }

      publish() {
        const describe = this.describe.getSnapshot();
        const form = this.form === undefined ? undefined : this.form.getSnapshot();
        let status;
        if (this.namespace === undefined) {
          status = describe.status === "ready" ? "missing" : (describe.status === "idle" ? "loading" : describe.status);
        } else if (form === undefined) {
          status = "loading";
        } else {
          status = form.status;
        }
        this.store.set({
          status,
          value: form === undefined ? undefined : form.value,
          revision: form === undefined ? undefined : form.revision,
          writable: form === undefined ? false : form.writable === true,
          namespace: this.namespace,
          error: describe.error ?? this.error ?? undefined,
        });
      }

      async save(patch) {
        if (this.form === undefined) throw new Error("配置表单尚未就绪。");
        const snapshot = this.form.getSnapshot();
        const ops = Object.keys(patch).map((key) => ({ op: "set", path: [key], value: patch[key] }));
        const accepted = await this.form.mutate(ops, snapshot.revision);
        if (accepted === false) {
          throw new Error("Host 拒绝了这次写入（可能是配置被更高层覆盖或版本冲突）。");
        }
      }

      async pick() {
        const workspace = this.ctx.uiWorkspace;
        if (workspace === undefined || typeof workspace.pickDirectory !== "function") {
          throw new Error("目录选择器不可用");
        }
        return await workspace.pickDirectory();
      }

      dispose() {
        if (this.offDescribe !== undefined) this.offDescribe();
        if (this.offForm !== undefined) this.offForm();
      }

      inject() {
        return {
          hooks: { dailyReportSettings: this.store },
          save: (patch) => this.save(patch),
          pickDirectory: () => this.pick(),
        };
      }
    }

    function Checkbox(props) {
      return h("label", { className: "dr-check" },
        h("input", {
          type: "checkbox",
          checked: props.checked === true,
          disabled: props.disabled === true,
          onChange: (event) => props.onChange(event.target.checked),
        }),
        h("span", null, props.label),
      );
    }

    function Field(props) {
      return h("label", { className: "dr-field" },
        h("span", { className: "dr-label" }, props.label),
        props.children,
        props.hint === undefined ? null : h("span", { className: "dr-hint" }, props.hint),
      );
    }

    function TextInput(props) {
      const { onChange, ...rest } = props;
      return h("input", {
        ...rest,
        className: "dr-input",
        type: "text",
        onChange: (event) => onChange(event.target.value),
      });
    }

    function NumberInput(props) {
      const { onChange, ...rest } = props;
      return h("input", {
        ...rest,
        className: "dr-input dr-number",
        type: "number",
        min: 1,
        step: 1,
        onChange: (event) => onChange(Number(event.target.value)),
      });
    }

    /** 设置页主体。 */
    function DailyReportSettingsPage(props) {
      const t = typeof props.t === "function" ? props.t : (key) => key;
      const state = props.useDailyReportSettings((snapshot) => snapshot);
      const [draft, setDraft] = React.useState(null);
      const [baseline, setBaseline] = React.useState("");
      const [notice, setNotice] = React.useState(null);
      const [saving, setSaving] = React.useState(false);
      const seeded = React.useRef(undefined);

      React.useEffect(() => {
        if (state.status !== "ready" || state.value === undefined) return;
        const stamp = `${state.revision ?? ""}:${state.namespace ?? ""}`;
        if (seeded.current === stamp) return;
        seeded.current = stamp;
        const seededDraft = draftFromValue(state.value);
        setDraft(seededDraft);
        setBaseline(JSON.stringify(seededDraft));
        setNotice(null);
      }, [state.status, state.revision, state.namespace]);

      if (state.status !== "ready" || draft === null) {
        const message = state.status === "missing" ? t("missing")
          : state.status === "unavailable" ? t("unavailable")
          : t("loading");
        return h("div", { className: "dr-page" },
          h("h2", { className: "dr-title" }, t("title")),
          h("p", { className: "dr-hint" }, message),
          state.error ? h("p", { className: "dr-error" }, String(state.error)) : null,
        );
      }

      const dirty = JSON.stringify(draft) !== baseline;
      const readonly = state.writable !== true;
      const update = (patch) => setDraft((prev) => ({ ...prev, ...patch }));

      const pickInto = async (field) => {
        if (typeof props.pickDirectory !== "function") {
          setNotice({ kind: "error", text: t("chooseUnavailable") });
          return;
        }
        try {
          const picked = await props.pickDirectory();
          if (typeof picked === "string" && picked.trim().length > 0) {
            update({ [field]: picked });
          }
        } catch (error) {
          setNotice({ kind: "error", text: t("pickFailed", { message: error instanceof Error ? error.message : String(error) }) });
        }
      };

      const pickButton = (field) => h("button", {
        type: "button",
        className: "dr-btn",
        disabled: readonly || saving,
        onClick: () => { void pickInto(field); },
      }, t("choose"));

      const save = async () => {
        const root = draft.reportRoot.trim();
        if (root.length === 0) {
          setNotice({ kind: "error", text: t("rootEmpty") });
          return;
        }
        const numeric = [
          ["directoryMaxDepth", draft.directoryMaxDepth],
          ["directoryMaxFiles", draft.directoryMaxFiles],
          ["directoryMaxImages", draft.directoryMaxImages],
          ["directoryTextChars", draft.directoryTextChars],
          ["gitMaxCommits", draft.gitMaxCommits],
        ];
        for (const [key, value] of numeric) {
          if (!Number.isFinite(value) || value < 1 || Math.floor(value) !== value) {
            setNotice({ kind: "error", text: t("invalidNumber", { field: key }) });
            return;
          }
        }
        setSaving(true);
        setNotice(null);
        try {
          await props.save({
            reportRoot: root,
            includeGitEvidence: draft.includeGitEvidence === true,
            gitRepo: draft.gitRepo.trim(),
            gitMaxCommits: Math.floor(draft.gitMaxCommits),
            includeDirectoryEvidence: draft.includeDirectoryEvidence === true,
            directoryPath: draft.directoryPath.trim(),
            directoryMatch: draft.directoryMatch === "modified" ? "modified" : "created",
            directoryMaxDepth: Math.floor(draft.directoryMaxDepth),
            directoryMaxFiles: Math.floor(draft.directoryMaxFiles),
            directoryReadImages: draft.directoryReadImages === true,
            directoryMaxImages: Math.floor(draft.directoryMaxImages),
            directoryTextChars: Math.floor(draft.directoryTextChars),
          });
          setBaseline(JSON.stringify(draft));
          setNotice({ kind: "ok", text: t("saved") });
        } catch (error) {
          setNotice({ kind: "error", text: t("saveFailed", { message: error instanceof Error ? error.message : String(error) }) });
        } finally {
          setSaving(false);
        }
      };

      const discard = () => {
        if (state.value !== undefined) {
          const next = draftFromValue(state.value);
          setDraft(next);
          setBaseline(JSON.stringify(next));
          setNotice(null);
        }
      };

      return h("div", { className: "dr-page" },
        h("header", { className: "dr-head" },
          h("div", null,
            h("h2", { className: "dr-title" }, t("title")),
            h("p", { className: "dr-sub" }, t("description")),
          ),
          draft !== null && dirty ? h("span", { className: "dr-dirty" }, t("dirty")) : null,
        ),

        h("section", { className: "dr-card" },
          h("h3", { className: "dr-card-title" }, t("reportRootTitle")),
          h("p", { className: "dr-hint" }, t("reportRootHint")),
          h("div", { className: "dr-row" },
            h(TextInput, {
              value: draft.reportRoot,
              placeholder: t("inputPlaceholder"),
              disabled: readonly || saving,
              onChange: (value) => update({ reportRoot: value }),
            }),
            pickButton("reportRoot"),
          ),
        ),

        h("section", { className: "dr-card" },
          h("h3", { className: "dr-card-title" }, t("sourcesTitle")),
          h("p", { className: "dr-hint" }, t("sourcesHint")),

          h("div", { className: "dr-source" },
            h(Checkbox, {
              checked: draft.includeGitEvidence,
              disabled: readonly || saving,
              label: t("git"),
              onChange: (checked) => update({ includeGitEvidence: checked }),
            }),
            h("p", { className: "dr-hint dr-indent" }, t("gitHint")),
            draft.includeGitEvidence ? h("div", { className: "dr-sub" },
              h(Field, { label: t("gitRepo"), hint: t("gitRepoHint") },
                h("div", { className: "dr-row" },
                  h(TextInput, {
                    value: draft.gitRepo,
                    placeholder: t("inputPlaceholder"),
                    disabled: readonly || saving,
                    onChange: (value) => update({ gitRepo: value }),
                  }),
                  pickButton("gitRepo"),
                ),
              ),
              h(Field, { label: t("gitMaxCommits") },
                h(NumberInput, {
                  value: draft.gitMaxCommits,
                  disabled: readonly || saving,
                  onChange: (value) => update({ gitMaxCommits: value }),
                }),
              ),
            ) : null,
          ),

          h("div", { className: "dr-source" },
            h(Checkbox, {
              checked: draft.includeDirectoryEvidence,
              disabled: readonly || saving,
              label: t("dir"),
              onChange: (checked) => update({ includeDirectoryEvidence: checked }),
            }),
            h("p", { className: "dr-hint dr-indent" }, t("dirHint")),
            draft.includeDirectoryEvidence ? h("div", { className: "dr-sub" },
              h(Field, { label: t("dirPath"), hint: t("dirPathHint") },
                h("div", { className: "dr-row" },
                  h(TextInput, {
                    value: draft.directoryPath,
                    placeholder: t("inputPlaceholder"),
                    disabled: readonly || saving,
                    onChange: (value) => update({ directoryPath: value }),
                  }),
                  pickButton("directoryPath"),
                ),
              ),
              h(Field, { label: t("dirMatch") },
                h("select", {
                  className: "dr-input",
                  value: draft.directoryMatch,
                  disabled: readonly || saving,
                  onChange: (event) => update({ directoryMatch: event.target.value }),
                },
                  h("option", { value: "created" }, t("created")),
                  h("option", { value: "modified" }, t("modified")),
                ),
              ),
              h("div", { className: "dr-grid" },
                h(Field, { label: t("maxDepth") },
                  h(NumberInput, {
                    value: draft.directoryMaxDepth,
                    disabled: readonly || saving,
                    onChange: (value) => update({ directoryMaxDepth: value }),
                  }),
                ),
                h(Field, { label: t("maxFiles") },
                  h(NumberInput, {
                    value: draft.directoryMaxFiles,
                    disabled: readonly || saving,
                    onChange: (value) => update({ directoryMaxFiles: value }),
                  }),
                ),
                h(Field, { label: t("maxImages") },
                  h(NumberInput, {
                    value: draft.directoryMaxImages,
                    disabled: readonly || saving || !draft.directoryReadImages,
                    onChange: (value) => update({ directoryMaxImages: value }),
                  }),
                ),
                h(Field, { label: t("textChars") },
                  h(NumberInput, {
                    value: draft.directoryTextChars,
                    disabled: readonly || saving,
                    onChange: (value) => update({ directoryTextChars: value }),
                  }),
                ),
              ),
              h("div", { className: "dr-source" },
                h(Checkbox, {
                  checked: draft.directoryReadImages,
                  disabled: readonly || saving,
                  label: t("readImages"),
                  onChange: (checked) => update({ directoryReadImages: checked }),
                }),
                h("p", { className: "dr-hint dr-indent" }, t("readImagesHint")),
              ),
            ) : null,
          ),
        ),

        notice === null ? null : h("p", { className: notice.kind === "ok" ? "dr-ok" : "dr-error" }, notice.text),

        h("footer", { className: "dr-foot" },
          h("p", { className: "dr-hint dr-source-note" }, t("sourceNote")),
          h("div", { className: "dr-actions" },
            h("button", {
              type: "button", className: "dr-btn", onClick: discard,
              disabled: !dirty || saving, title: dirty ? "" : undefined,
            }, t("discard")),
            h("button", {
              type: "button", className: "dr-btn dr-btn-primary", onClick: () => { void save(); },
              disabled: readonly || saving || !dirty,
            }, saving ? t("saving") : t("save")),
          ),
        ),
      );
    }

    function injectStyles() {
      if (typeof document === "undefined") return () => {};
      const id = "dsh-plugins-daily-report/settings.css";
      const existing = document.querySelector(`style[data-plugin-css="${id}"]`);
      if (existing !== null) existing.remove();
      const style = document.createElement("style");
      style.dataset.plugin = "yxl-dsh-daily-report";
      style.dataset.pluginCss = id;
      style.textContent = `
.dr-page{display:flex;flex-direction:column;gap:14px;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary,#f9fafb)}
.dr-title{margin:0;font-size:16px;font-weight:600}
.dr-sub{margin:4px 0 0;color:var(--dsw-alias-label-tertiary,#8b909a);font-size:12px}
.dr-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.dr-dirty{font-size:12px;color:var(--dsw-alias-state-warn-label,#e2b25a);white-space:nowrap}
.dr-card{border:1px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2,#ffffff1f));border-radius:10px;background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-2,#1f2023));padding:14px;display:flex;flex-direction:column;gap:10px}
.dr-card-title{margin:0;font-size:14px;font-weight:600}
.dr-hint{margin:0;color:var(--dsw-alias-label-tertiary,#8b909a);font-size:12px}
.dr-indent{margin-left:24px}
.dr-source{display:flex;flex-direction:column;gap:4px}
.dr-sub{border-top:1px dashed var(--dsw-alias-border-l2,#ffffff1f);margin:4px 0 6px 24px;padding:10px 0 0;display:flex;flex-direction:column;gap:10px}
.dr-row{display:flex;gap:8px;align-items:flex-end}
.dr-row .dr-input{flex:1;min-width:0}
.dr-field{display:flex;flex-direction:column;gap:4px;min-width:0}
.dr-label{font-size:12px;color:var(--dsw-alias-label-tertiary,#8b909a)}
.dr-input{box-sizing:border-box;width:100%;padding:6px 8px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);border-radius:6px;background:var(--dsw-alias-bg-layer-1,#151517);color:var(--dsw-alias-label-primary,#f9fafb);font:inherit}
.dr-input::placeholder{color:var(--dsw-alias-label-tertiary,#8b909a)}
.dr-input:focus{outline:2px solid var(--dsw-alias-link,#4d8dfa);outline-offset:1px;border-color:transparent}
.dr-input:disabled{opacity:.55}
.dr-number{max-width:140px}
.dr-check{display:inline-flex;align-items:center;gap:7px;cursor:pointer;font-weight:500}
.dr-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px}
.dr-btn{font:inherit;font-size:12px;line-height:20px;padding:5px 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#ffffff1f);background:var(--dsw-alias-bg-layer-2,#1f2023);color:var(--dsw-alias-label-primary,#f9fafb);cursor:pointer;white-space:nowrap}
.dr-btn:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3,#2a2b2f)}
.dr-btn:disabled{opacity:.5;cursor:not-allowed}
.dr-btn-primary{background:var(--dsw-alias-button-info-fill,#2b6cf6);border-color:transparent;color:#fff}
.dr-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover,#1d5ce0)}
.dr-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;border-top:1px solid var(--dsw-alias-border-l2,#ffffff1f);padding-top:12px}
.dr-actions{display:flex;gap:8px}
.dr-source-note{max-width:56ch}
.dr-error{margin:0;color:var(--dsw-alias-state-error-primary,#ff6b6b);font-size:12px;white-space:pre-wrap}
.dr-ok{margin:0;color:var(--dsw-alias-state-success-primary,#4ade80);font-size:12px}
`;
      document.head.appendChild(style);
      return () => { style.remove(); };
    }

    const inject = ["slots", "locale", "configForms", "uiWorkspace"];

    /** 注册设置页。 */
    function apply(ctx) {
      const t = ctx.locale.bind(NS);
      ctx.effect(() => ctx.locale.register(NS, { zh, en }), "daily-report: dictionaries");
      const controller = new PageController(ctx);
      ctx.effect(() => () => controller.dispose(), "daily-report: settings subscriptions");
      ctx.effect(() => ctx.slots.inject("settings.section", () => ctx.slots.register({
        name: "settings.section",
        id: "daily-report",
        order: 70,
        label: () => t("title"),
        locale: NS,
        inject: () => controller.inject(),
      }, DailyReportSettingsPage)), "daily-report: settings page");
      ctx.effect(() => injectStyles(), "daily-report: styles");
    }

    exports.NS = NS;
    exports.apply = apply;
    exports.inject = inject;
    exports.__test = { draftFromValue, findNamespace, looksLikeDailyConfig };

    return module.exports;
  },
});
