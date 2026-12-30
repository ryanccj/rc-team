# rc-team

<div align="center">

![Version](https://img.shields.io/badge/version-0.1.0-3b82f6?style=flat-square)
![Node.js](https://img.shields.io/badge/node-%3E%3D22-339933?style=flat-square&logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178c6?style=flat-square&logo=typescript&logoColor=white)
![Roles](https://img.shields.io/badge/roles-5-6366f1?style=flat-square)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b?style=flat-square)](./LICENSE)

[English](./README.md) | [zh-TW](./README_zh.md)

</div>

**rc-team** 是一套輕量級的虛擬開發團隊編排與跨專案狀態管理工具，支援 **Antigravity**、**Claude Code**、**Codex** 與 **Copilot CLI**。它將常駐的 **PM** 與 **TM** 搭配按需啟動的 **Dev**、**DS** 與 **QA** 角色，把跨專案進度、外部 Issue Tracker 與人工審核閘門與產品程式碼庫乾淨隔離。

- **[herdr-core](https://github.com/herdrdev/herdr-core) — 終端多工與跨機執行層**：讓各角色的終端 session 在斷線或關閉視窗後持續存活，原生偵測 `idle` / `working` / `blocked` 狀態，並透過 `--on <host>` 指揮遠端 SSH / GPU 節點；支援桌面端 `herdr-app` 與遠端 SSH 終端 [`hc-tui`](https://github.com/followcat/hc-tui) / `rct attach`。
- **[rc-flow](https://github.com/ryanccj/rc-flow) — 單專案規格與交付管線**：作為每個納管 repo 內部的工程協定（`specs/`、`rc lint`、`/rc-explore` → `/rc-plan` → `/rc-gate` → `/rc-apply` → `/rc-review` → `/rc-pr` → `/rc-archive` 與 `/rc-research`），確保每個實作與實驗都有可追溯的規格與測試證據。
- **跨專案雙層狀態管理（`~/.team/`）**：透過 Node.js 內建 `node:sqlite`（WAL 模式 + `ledger.jsonl` 匯出），將 PM 的業務交付 **`status`**（`backlog | todo | in_progress | blocked | done`）與 TM 的工程階段 **`stage`**（`none | explore | plan | gate | research | apply | review | pr | archive`）及任務依賴圖獨立管理，免裝任何外部資料庫 daemon。

## 架構與工作流

```mermaid
flowchart TD
    Lead["Lead (人類)"] --> PM["PM Pane (~/.team，對程式碼唯讀)"]
    Lead --> TM["TM Pane (~/.team，輕量調度大腦)"]

    PM <--> Tracker["Tracker Adapter (Linear / Jira / GitHub / GitLab)"]
    PM -->|"status: todo"| Ledger["~/.team/ledger.db (node:sqlite WAL + JSONL)"]
    TM <-->|"stage 與任務依賴圖"| Ledger
    TM -.->|"單向里程碑通知"| PM

    TM --> Gates["~/.team/gates.yaml (allow / ask 護欄)"]
    TM --> Herdr["Herdr Driver (hc CLI + nodes.yaml)"]
    Herdr --> Dev["Dev Pane (本機 / 開發機 -> rc-flow)"]
    Herdr --> QA["QA Pane / Subagent (唯讀 -> rc-gate / rc-review)"]
    Herdr --> DS["DS Pane (CPU 或遠端 GPU 節點 -> rc-research)"]
    Dev --> Forge["Forge Adapter (GitHub gh / GitLab glab)"]
```

- **雙層狀態機隔離**：PM 維護對齊 Jira / Linear 看板的業務 `status`；TM 維護對齊 `rc-flow` 的工程 `stage` 與執行任務 `tasks`。兩邊透過單向里程碑提示聯動（`todo` 浮現給 TM 接單；進入 `explore/plan` 建議轉 `in_progress`；`archive` 後通知 PM 驗收 AC 並結案為 `done`）。
- **保持 TM 上下文乾淨**：TM 常駐 pane 不直接掃描大型程式碼庫或寫產品碼，而是每個階段透過 `hc` 啟動全新的短命 Worker（天然對齊 `rc-flow` 的上下文隔離）；僅在同一個本機 repo 同時開啟第 2 個寫碼 `dev` 時才自動建立 `git worktree`。

## 快速開始

環境需求：**Node.js `>= 22.0.0`**、**[herdr-core](https://github.com/herdrdev/herdr-core)**，以及至少一個支援的 AI CLI（`claude`、`codex`、`copilot` 或 `agy`）。

> **遠端 / SSH 終端介面提示**：`herdr` TUI 不適用於 `herdr-core`。遠端伺服器可直接安裝 [`hc-tui`](https://github.com/followcat/hc-tui)（`curl -fsSL https://followcat.github.io/hc-tui/install.sh | sh`，或安裝 `herdr-core`（`curl -fsSL https://releases.herdr.dev/core/install.sh | sh`）並搭配 `rc-team attach` 使用。

```bash
# 全域安裝（提供 `rc-team` 與簡寫 `rct`）
npm install -g rc-team

# 初始化跨專案狀態目錄（~/.team）
rc-team init

# 註冊納管的專案資料夾白名單
rc-team project add ~/projects/my-app --tracker linear --forge github
rc-team project add ~/projects/api-svc --tracker jira --forge gitlab

# 選配：註冊 ~/.ssh/config 裡的遠端 GPU / 叢集節點
rc-team node add gpu-01 --ssh jupyter-gpu-node --caps gpu,cuda --max-jobs 1

# 健檢 Node、herdr-core、AI CLI、專案與 SSH 節點狀態
rc-team doctor

# 透過 herdr-core 啟動常駐的 PM 與 TM panes（同步顯示於 herdr-app 或 hc-tui）
# 在 herdr-app 下會立刻開出全大寫「PM」與「TM」分頁，首次發話時自動透過 ~/.team/AGENTS.md 載入角色
rc-team up
```

> **首次啟動提示**：第一次在 `~/.team/` 啟動 `claude` 等具備資料夾信任機制的 CLI 時，會先停在 `blocked` 狀態請你按一次「Trust this folder」；確認過一次後，之後直接對 `PM` 或 `TM` 發話即可自動載入對應角色憲法與帳本狀態。

常用分頁與生命週期操作：

```bash
rc-team up --layout split     # 將活著的 PM + TM 原地切換成左右並排（不重啟對話）
rc-team up --layout tab       # 切回各自獨立分頁（不重啟對話）
rc-team up tm                 # 單獨重開被關掉或 /exit 退出的 TM（不影響 PM）
rc-team up tm --restart       # 強制重啟 TM 以洗淨上下文或套用剛切換的新 CLI
rc-team attach pm             # 在遠端 SSH 伺服器直接接管畫面（Ctrl+\ 脫離）
rc-team down                  # 停止並移除 PM/TM 紀錄，不留 exit 屍體
rc-team clean --worktrees     # 清理已結束的終端紀錄與過期 .worktrees/
```

升級全域套件後，安全更新內建角色範本（絕不覆蓋本機設定、改過的角色檔、記憶或自訂 Adapter）：

```bash
npm install -g rc-team@latest
rc-team update --dry-run
rc-team update
```

## 日常開發流程

### 1. 標準功能開發（PM → TM → Dev / QA）

```text
You -> PM pane：
  幫我看 Linear ENG-42（或 Jira PROJ-123），釐清驗收條件後排進 api-svc。
PM：
  透過 Tracker Adapter 讀單、與你確認範圍與 Non-Goals，寫入 ledger.db：
  `rc-team item create -p api-svc -t "Batch inference queue" --ref PROJ-123 --status todo --ac "p95 < 200ms"`
  以 idle 守衛喚醒 TM：`rc-team send tm "Ready: WI-001 (api-svc)"`。

TM：
  更新 `rc-team item stage WI-001 explore`（自動提示 PM 將 status 推升為 `in_progress`）。
  建立執行任務依賴圖，並在目標 repo 按需求啟動暫時性 Worker：
  1. `dev`（規劃 session）：執行 `/rc-explore` + `/rc-plan` -> 產出 `specs/changes/<id>/`
  2. `qa`（唯讀 session）：執行 `/rc-gate` -> 輸出 APPROVE / REVISE / BLOCK
  3. 跑 `rc-team gate check` 對照 `~/.team/gates.yaml`：
     - `allow`：自動開新 `dev` session 跑 `/rc-apply` + TDD + `rc lint`
     - `ask`：輸出 5 行決策摘要並停等 Lead 簽核
  4. `qa`（唯讀 session）：執行 `/rc-review` -> 審查 diff 與測試覆蓋
  5. `dev`：透過 Forge Adapter（`gh` / `glab`）跑 `/rc-pr`，合併後歸檔
  通知 PM 已歸檔 -> PM 確認 AC 達標後依 `gates.yaml` 同步更新 Linear / Jira。
```

### 2. 遠端實驗流程（`ds` + `nodes.yaml`）

```text
TM：
  建立需要 GPU 能力的下游研究任務：
  `rc-team task create -i WI-001 -t "Tune batch size on GPU" -r ds -s research --caps gpu --after T-001`
  待 T-001 完成收單後，T-002 會自動在 `rc-team task ready` 解鎖浮出。
  TM 執行 `rc-team gate action gpu`（確認 `allow` / `ask`），接著派工：
  `rc-team spawn -r ds -p api-svc -t T-002`
  -> 自動匹配 `nodes.yaml` 的 `gpu-01`，執行 `hc run --bg --name ds-t-002 --on jupyter-gpu-node ...`
DS：
  在 GPU 節點執行 `/rc-research`（固定 baseline 與行為護欄），產出 `specs/research/.../report.md`，
  收單並通知 TM 將勝出參數交給 `dev` 走 `/rc-plan` 正式上線。
```

<details>
<summary><strong>3. 多 AI CLI 角色熱切換（<code>rc-team use</code>）</strong></summary>

`rc-team` 依三層優先序解析每個角色使用的 CLI（`--agent` 參數 > 角色覆寫 > 全域預設）：

```bash
rc-team use                                # 查看全域預設與各角色目前使用的 CLI
rc-team use copilot                        # 切換全域預設為 Copilot CLI
rc-team use dev codex                      # 只將 dev 切換為 Codex
rc-team use qa agy                         # 只將 qa 切換為 Antigravity
rc-team use dev --clear                    # 清除 dev 覆寫，回到全域預設
rc-team up --pm claude --tm agy            # 啟動 PM / TM 時單次指定
rc-team spawn -r dev -p my-app -t T-001 --agent copilot
```

若要接入其他自訂 CLI 指令或額外旗標，可在 `~/.team/config.yaml` 的 `agents:` 區塊擴充。

</details>

<details>
<summary><strong>CLI 指令速查表</strong></summary>

| 指令 | 用途 |
| :--- | :--- |
| `rc-team init` | 初始化 `~/.team/` 設定檔、5 份角色範本與 SQLite 帳本 |
| `rc-team update [--dry-run] [--force]` | 安全更新未經本機修改的內建角色範本 |
| `rc-team use [role] [agent] [-m <model>] [--clear]` | 檢視或熱切換全域與各角色使用的 AI CLI |
| `rc-team project add\|list\|remove` | 管理 `~/.team/projects.yaml` 納管專案白名單 |
| `rc-team node add\|list\|remove` | 管理 `~/.team/nodes.yaml` 本機與遠端 SSH / GPU 節點 |
| `rc-team doctor [--skip-ssh] [--json]` | 檢查 Node、`herdr-core`、AI CLI、專案、Adapter 與 SSH 連線 |
| `rc-team item create\|list\|show\|status\|stage` | 管理 Work Item（PM `status` 與 TM `stage` 雙層狀態） |
| `rc-team task create\|ready\|claim\|close [--cleanup]` | 管理 TM 執行任務依賴圖（支援原子認領、自動解鎖與收工清理） |
| `rc-team tracker list\|import\|comment\|sync` | 透過 Linear/GitHub/GitLab/Jira 列出、匯入單據，或在 `gates.yaml` 把關下回寫 |
| `rc-team remember <fact> [--scope] [--kind]` | 寫入跨 session 的技術決策、習慣偏好或經驗教訓 |
| `rc-team prime [-r <role>] [-p <project>]` | 輸出精簡的跨 session 上下文摘要供角色 pane 載入 |
| `rc-team gate check\|action [--json]` | 依據 `~/.team/gates.yaml` 評估工程或外部操作（`allow` / `ask`） |
| `rc-team up [pm\|tm] [--layout tab\|split\|headless] [--restart]` | 啟動、單獨補開或原地重排常駐 `pm` 與 `tm` panes |
| `rc-team down [pm\|tm] [--all]` | 停止並移除受管 panes（加 `--all` 一併停止執行中的 Worker） |
| `rc-team attach <pane>` | 以互動方式接管指定 Herdr pane（按 `Ctrl+\` 脫離） |
| `rc-team clean [--worktrees]` | 清理已結束的 Herdr 終端紀錄與過期 `.worktrees/` |
| `rc-team status [--json]` | 一覽所有專案進度、任務狀態、`rc-flow` 快照與即時 `hc` panes |
| `rc-team spawn -r <role> -p <slug> [-t <id>] [--node] [--caps] [--agent]` | 啟動短命 Worker pane 並於 `~/.team/inbox/` 自動產生任務交接單 |
| `rc-team send <pane> <message> [--force]` | 具 `idle` 狀態守衛的跨 pane 傳訊指令 |

</details>

## 角色總覽

| 角色 | 生命週期 | 核心職責與邊界 | 範本 |
| :--- | :--- | :--- | :--- |
| **PM** | 常駐（`~/.team/`） | 外部需求彙整（Linear/Jira/GitHub）、商業範圍與 Non-Goals、Given/When/Then 驗收條件、維護 `status`。對程式碼嚴格唯讀。 | [`pm.md`](./templates/roles/pm.md) |
| **TM** | 常駐（`~/.team/`） | 輕量技術調度：架構權衡、影響半徑評估、維護 `stage` 與任務依賴圖、執行閘門檢查與跨機派工。不直接寫產品碼。 | [`tm.md`](./templates/roles/tm.md) |
| **QA** | 按需（唯讀） | 執行 `/rc-gate` 與 `/rc-review`：拿 AC 與 Spec ID 追核 L1/L2/L3 測試覆蓋、邊界條件、錯誤恢復與冗碼。 | [`qa.md`](./templates/roles/qa.md) |
| **Dev** | 按需（repo / worktree） | Track A 工程交付：`/rc-explore`、`/rc-plan`、獨立乾淨上下文的 `/rc-apply` TDD、`/rc-debug`、`/rc-pr`。 | [`dev.md`](./templates/roles/dev.md) |
| **DS** | 按需（叢集節點） | Track B 資料科學／實證研究（`/rc-research`）：模型與演算法開發、系統效能 autoresearch、GPU 訓練與調參，產出可重現的 `report.md`。 | [`ds.md`](./templates/roles/ds.md) |

## 跨工具與外部系統相容性

| 層級 | 內建支援 | 本機 / 自訂擴充方式 |
| :--- | :--- | :--- |
| **AI CLI** | `claude`、`codex`、`copilot`、`agy` | 可於 `~/.team/config.yaml` 的 `agents:` 自訂任意指令 |
| **Tracker Adapter（PM）** | `linear`（GraphQL API）、`github`（`gh`）、`gitlab`（`glab`）、`jira`（可插拔 CLI 橋接） | 使用者本機自訂 Adapter 或 CLI 封裝放於 `~/.team/adapters/` |
| **Forge Adapter（Dev / TM）** | `github`（`gh`）、`gitlab`（`glab`） | 依專案於 `~/.team/projects.yaml` 個別指定 |
| **終端執行層** | `herdr-app`（ADE）與 `hc-tui` (第三方 TUI)，統一走 `herdr-core` | 遠端 SSH 節點宣告於 `~/.team/nodes.yaml` |

## 選配：Herdr 並排模式的側邊欄標籤

使用 `rc-team up --layout split` 時，**PM** 與 **TM** 共用 `PM | TM` 分頁，Herdr 側邊欄預設可能兩列都只顯示分頁名稱。把這句交給你的 coding agent 即可自動處理：

```text
檢視我目前的 Herdr 設定，客製化 Agents 側邊欄讓並排中的 pane 優先顯示各自名稱（`PM` / `TM`）而非只顯示共用分頁名稱；保留我既有設定，勿直接覆蓋內建檔案。
```

## 狀態目錄與設定架構

所有執行期狀態集中在 **`~/.team/`**（可透過 `RC_TEAM_HOME` 覆寫），讓外部 Issue 追蹤資料與跨專案進度完全獨立於目標 Git 倉庫之外：

```text
~/.team/
├── AGENTS.md           # PM/TM 按需自舉與角色辨識規則（同步軟連結至 CLAUDE.md 與 copilot-instructions.md）
├── config.yaml         # 全域預設 CLI（`claude`）、排版模式（`tab|split|headless`）與各角色覆寫
├── projects.yaml       # 納管專案白名單、Tracker/Forge 設定與自治等級
├── nodes.yaml          # 本機與遠端 SSH 運算節點與能力標籤（`cpu`、`gpu`）
├── gates.yaml          # 工程關卡與外部寫入政策（`allow` / `ask`）
├── roles/              # 已安裝的角色憲法（`pm.md`、`tm.md`、`qa.md`、`dev.md`、`ds.md`）
├── adapters/           # 使用者本機 Adapter 或自訂 skills（`rc-team update` 絕不覆蓋）
├── memory/             # 跨專案 ADR 與團隊長期筆記
├── inbox/              # 外部單據摘要與 Worker 任務交接單（`task-<T-ID>.md`）
├── ledger.db           # Node 內建 node:sqlite（WAL 模式）：`items`、`tasks`、`memories`
└── ledger.jsonl        # 自動匯出的 JSONL 快照，方便檢視與備份
```

- **分級自治（`gates.yaml`）**：只有當 QA 審查為 `APPROVE`、`rc lint` 通過、變更檔案數在 `max_files` 內、未觸及敏感路徑（`migrations/**`、`k8s/**`、`**/auth/**`）且專案自治等級非 `conservative` 時，工程關卡才會回傳 `allow`。對外寫入（`comment`、`merge`、`email`、`gpu`）預設皆為 `ask`，建立信任後再依需求放寬。
- **並行上限控管（`max_workers` 與 `max_jobs`）**：`config.yaml` 中的 `max_workers`（預設 `3`）僅限制執行型 Worker（`dev` + `ds`）的並行數，不包含 `qa` Worker（避免死鎖）。此外，可在 `nodes.yaml` 為個別節點設定選配 `max_jobs`（例如 GPU 節點設 `max_jobs: 1`），防止同一台運算節點同時被塞入多個衝突任務。

## 參考來源

`rc-team` 的架構設計借鏡以下開源專案的核心思維：

| 參考專案 | 主要借鏡 |
| :--- | :--- |
| [bmad-code-org/BMAD-METHOD](https://github.com/bmad-code-org/BMAD-METHOD) | 提煉資深角色思考框架（PM、Architect/TM、QA/Test Architect、Developer）與檔案契約交接，去除過於厚重的多角色流程 |
| [gastownhall/beads](https://github.com/gastownhall/beads) *(原 `steveyegge/beads`)* | 任務依賴圖帳本（`ready`、原子 `claim`、`close` 自動解鎖）、跨 session `remember` 記憶、`prime` 上下文注入與 JSONL 匯出 |
| [herdrdev/herdr-core](https://github.com/herdrdev/herdr-core) | 原生支援 Agent `idle` / `working` / `blocked` 狀態偵測與遠端 `--on <machine>` SSH 派工的常駐終端執行層 |
| [followcat/hc-tui](https://github.com/followcat/hc-tui) | 對應 `herdr-core` 的社群終端介面，於 SSH 環境提供即時側邊欄、分頁與分割視窗 |
| [ryanccj/rc-flow](https://github.com/ryanccj/rc-flow) | 單專案規格驅動管線（`specs/`、`rc lint`、Track A 交付 + Track B `rc-research`）、上下文隔離與安全升級機制 |

## 開發與驗證

```bash
npm install
npm run typecheck && npm run lint && npm test && npm run build
```
