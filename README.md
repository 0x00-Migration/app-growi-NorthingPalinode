# GROWI for Dopame OS

GROWI 是支持多人协同编辑的 Markdown 团队维基。此仓库将 GROWI 迁移到 Dopame OS Linux x86_64。

## 原项目

- [GROWI v8.0.13](https://github.com/growilabs/growi/releases/tag/v8.0.13)，固定提交 `ec9958498ff4c6b41fbe6d11ea265923a4b67243`。
- [MIT 许可证](LICENSE)。原作者与第三方依赖的署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 改了什么

- [应用配置](acde.config.jsonc)声明多窗口。[窗口适配层](src/window.js)增加 Wiki 菜单和页面里的 **Create page by path**、**Open new window** 按钮，从当前页面打开一个新的 Dopame 窗口。
- [后端适配层](src/server.js)在应用数据目录里启动共享的上游 Express、Next.js 和 Yjs，并由随包目录提供 OpenSSL 3.5.9 与 `libz.so.1`（供 Prisma 引擎使用，不依赖宿主机额外库路径）。Dopame 的同源 HTTP 和 WebSocket 走各自的私有套接字，协同会话共用 GROWI 服务。
- [Linux 监听适配](src/unix-listen.cjs)让 Bun 中的 GROWI 在 Unix 套接字上监听。后端适配层也处理运行时的垃圾回收和页面启动兼容性。
- 启动时显示进度，探测现场 MongoDB 并运行上游数据库迁移。连接失败时，启动页会显示原因，并提供连接设置。页面、评论和 GridFS 附件保存在 MongoDB。

应用构建使用上游预编译发布层，Dopame 改动集中在上述适配文件及构建脚本，仓库因此没有应用级 `patches/` 目录。

## 服务

- **随包携带** GROWI v8.0.13 及其 Linux x86_64 应用依赖。随包附带固定 SHA-256 的 Debian OpenSSL 3.5.9 与 `zlib1g`（`libz.so.1`）共享库，供 Prisma 使用。[构建脚本](scripts/stage-release.mjs)从公开的 GROWI 容器注册表下载固定应用层并校验 SHA-256。安装和启动无需 Docker。
- **现场安装（硬性要求）** MongoDB 6.0 或以上并配置副本集（单节点即可；验证使用 MongoDB 8.0.16）。**硬性要求：在 Dopame OS 正式沙箱环境下，现场 MongoDB 必须通过 `--unixSocketPrefix` 将 Unix Socket 放入 GROWI 的应用数据目录 `$XDG_DATA_HOME/acde/apps/growi/mongodb-27017.sock`**（默认 `~/.local/share/acde/apps/growi/mongodb-27017.sock`，并授予启动 Dopame 的用户读写权限）。原因：Dopame 应用沙箱启用了独立网络命名空间（`--unshare-net`）和独立 `/tmp`（`--tmpfs /tmp`），已在公开镜像真实 GROWI 窗口实测确认——仅开 TCP（`127.0.0.1:27017`）或仅放宿主机 `/tmp/mongodb-27017.sock` 均无法从沙箱内连通，只有放入应用数据目录的 Socket 可达。非沙箱开发态下，应用仍会顺次兼容探测应用数据目录 Socket、`/tmp/mongodb-27017.sock` 与 `127.0.0.1:27017`，也可在启动页或 **Wiki → Database connection…** 填写自定义 URI（默认库名 `growi`）。保存新连接后，关闭所有 GROWI 窗口并重开生效。空库用于首次设置，第二轮验收复用同一数据库。
- **通信** Dopame 为每个窗口提供私有 `3000.sock`。共享 GROWI 服务使用应用数据目录下的 `.runtime/growi.sock`。本次迁移关闭全文搜索，现场无需启动 Elasticsearch。

#### 首次启动的现场诊断

- 首次打开时，若尚无可达的本地 MongoDB，保持准备页面打开即可。应用会以 2、4、8、15、30、30 秒间隔再次探测；服务晚于应用启动时，不必重设 URI 或关闭窗口。最后一次之后仍可手动点 **Retry startup**。
- 若现场 Socket 已存在但应用用户无权访问，启动页会区分权限问题和服务尚未启动，并显示应用期望的路径。请由现场管理员核对目录和 Socket 权限，应用不会自行改变宿主权限。未启动副本集的 standalone 实例不能支持评论事务，不会被应用自动修改。
- **Initialize single-node replica set** 只处理用户点选的、应用数据目录内未初始化的副本集服务；若另一窗口或管理员已经初始化，则等待可写主节点，不重复发起初始化。
- 在仓库执行 `node --test tests/mongo-site.test.js` 可复测真实本地 Unix Socket 延迟出现、权限诊断、退避时序及初始化保护。此测试不是正式镜像验收；未配好现场服务时不声称可以直接完成安装。

### 评测机准备单节点 MongoDB

**硬性要求**：在评测机上必须以启动 Dopame 的同一用户运行以下命令，使用 `--unixSocketPrefix "$app_data"` 将 MongoDB Unix Socket 放入 GROWI 应用数据目录（仅开 TCP 或只用 `/tmp` Socket 在 Dopame 沙箱内均不可达）。命令假设本机端口 27017 空闲。

~~~sh
app_data="${XDG_DATA_HOME:-$HOME/.local/share}/acde/apps/growi"
mongo_data="${XDG_STATE_HOME:-$HOME/.local/state}/growi-acceptance/mongodb"
install -d -m 700 "$app_data" "$mongo_data"
mongod --dbpath "$mongo_data" --logpath "$mongo_data/mongod.log" --fork \
  --replSet rs0 --bind_ip 127.0.0.1 --port 27017 \
  --unixSocketPrefix "$app_data" --filePermissions 0700
mongosh 'mongodb://127.0.0.1:27017/admin?directConnection=true' \
  --eval 'rs.initiate({_id:"rs0", members:[{_id:0,host:"localhost:27017"}]})'
~~~

也可在启动 `mongod` 后打开 GROWI，点击 **Initialize single-node replica set** 并等待选出主节点。按钮仅对 GROWI 数据目录现场 Socket 上检测到的未初始化副本集显示。当前服务为 standalone 时，现场需先将其配置为副本集，评论功能使用 MongoDB 事务。通过 TCP 或自定义 URI 使用单节点副本集时，若成员公布的地址无法从应用访问，GROWI 会尝试直连已验证的可写主节点。

## 安装与首次使用

1. **先准备现场 MongoDB（Dopame 沙箱硬性前置）**：由于 Dopame OS 正式沙箱启用 `--unshare-net` 与独立 `/tmp`，沙箱内无法连到宿主机 `127.0.0.1:27017` 或 `/tmp/mongodb-27017.sock`。请先按上方 [评测机准备单节点 MongoDB](#评测机准备单节点-mongodb) 命令启动带 `--replSet rs0 --unixSocketPrefix "$XDG_DATA_HOME/acde/apps/growi"` 的单节点 MongoDB（若未初始化副本集，可在 GROWI 启动页直接点击 **Initialize single-node replica set**）。
2. 使用赛事重建的 Linux x86_64 安装包。自测时也可使用同一提交的 Actions 构建产物。包内有 `package.json`、`web/` 和 `backend/`。
3. 需要手动放置包时，用文件管理器解压并显示隐藏目录，将包目录命名为 `growi`，放入主目录下的 `.local/share/acde/packages/`。最终路径为 `~/.local/share/acde/packages/growi/package.json`。已由评测环境安装的包可以直接打开。
4. 在 Dopame 的「应用」列表打开 **GROWI**。首次启动会展开内置运行文件并迁移数据库。现场 MongoDB 可用时，空库会进入 **Create an initial account**。在安装页填写用户 ID、名称、邮箱与密码。

## 构建

在 Linux x86_64 上准备 Bun 1.4.5、`acdev 1.2.3`、Git、GNU tar、xz、binutils（`ar`）和 util-linux。构建联网获取并校验固定的 GROWI 应用层及 Debian OpenSSL / `zlib1g` 包。Docker Hub 临时错误会重试，失败后改用 1ms 镜像，两个来源都校验同一个固定 SHA-256。Debian 主源不可用时改用归档。应用层及共享库归入后端包。

~~~sh
git submodule update --init --recursive
bun install --frozen-lockfile
acdev check --platform linux
acdev build
~~~

备用注册表同时最多下载 2 个分片；遇到限流，两路共享等待时间，有限次重试。若构建机网络持续不可用，也可将已下载、未改动的上游应用层文件路径赋给 `GROWI_RELEASE_ARCHIVE` 后运行安装命令。该路径必须是 SHA-256 为 `536b6f2d02ec30dc30ff95369b745a6a957f6d0ba35a287f4a2a97a112f8cbe8` 的单独发行层，不是成品 ZIP；安装脚本会拒绝不匹配的文件。此选项仅给构建机，安装好的应用无需联网下载该层。

构建产物在 `.acde/`。CI 和 GROWI 的本地构建均固定使用 `acdev 1.2.3`。应用清单为 GROWI 的 Bun 后端与页面设置 `heapMb: 1024`，适用官方评测环境的 4 GiB 沙箱上限。

## 与原项目的差异与已知问题

- 本次迁移关闭 Elasticsearch 全文搜索和应用遥测。附件固定存入 MongoDB GridFS。
- Dopame 窗口通过页面树、Wiki 菜单和正文链接导航。多个窗口共享 GROWI 后端、MongoDB 数据和登录会话。
- 首次启动需要解压较大的应用归档，请至少预留约 2 GiB 可用空间，另留出 MongoDB 数据与附件增长空间。关闭所有窗口后，重新打开时会启动后端。关闭当前拥有后端的窗口时，剩余窗口会接管服务，期间可能短暂等待。
- 支持 Linux x86_64 及能运行 Bun 后端的 Dopame OS。acdev 2.0.7 拒绝这一版后端使用的 `node:child_process`。

## 核心功能怎么验

1. **首次设置管理员。** 按上文硬性要求在 GROWI 应用数据目录放置空 MongoDB 副本集 Socket 并打开 GROWI。副本集已初始化时直接进入安装页；若副本集尚未初始化，可在启动页点击 **Initialize single-node replica set** 完成单节点初始化并自动进入安装页。使用其他地址时可从启动页或 **Wiki → Database connection…** 填写 URI。在 GROWI 安装页填写用户 ID、名称、邮箱和密码。创建后进入 Wiki，退出后能用同一凭据登录。
2. **创建父页面与子页面。** 在页面中点 **Create page by path**，也可用原生菜单 **Wiki → Create page by path**，填写 `/acceptance` 并选择 **Create page at this path**。输入正文后选择 **Save wiki page**。重复操作创建 `/acceptance/child`。分别保存有区分度的正文，从页面树展开 `/acceptance`，确认可以打开两页并读回正文。
3. **双窗协同。** 打开 `/acceptance/child`，点击 **Open new window** 或 **Wiki → Open another GROWI window** 打开第二窗。在两个窗口分别点击 **Edit wiki page**，在第一窗输入一段唯一文本。第二窗应在刷新或保存前收到文本。
4. **上传附件并评论。** 在子页编辑器上传 `acceptance.txt` 并保存。下载页面里的附件，比对文件内容。在同一子页发表评论并重新打开，核对附件和评论都可查回。

12 月 5 日公开镜像已实测从应用数据目录的 Unix Socket 自动接入空副本集并创建管理员。使用 `acdev 1.2.3` 构建的安装包已通过两轮父子页、双窗协同、附件、评论和关窗后设置与数据读回。

第一轮末尾从 **Open user menu → Settings → Other Settings** 打开个人设置并切换到 **Dark**。关闭所有 GROWI 窗口并重开，核对深色主题和已保存内容。第二轮使用同一管理员、数据库和父页面。打开首轮子页面读回正文、附件及评论，再在同一父页新建第二子页，双窗同步未保存草稿，保存后重新下载附件并核对新评论。

## 新功能

1. **检查内链。** 在当前页面插入指向已存在页面和不存在页面的两个相对链接。选择 **Wiki → Check internal links**，应看到统计、可打开的链接和缺失路径。使用当前账号的页面可见范围，每次最多检查 30 个不同路径。
2. **检查标题结构。** 在同页写入 `# 标题` 与 `### 跳级标题`，再选择 **Wiki → Check heading structure**。应指出 H3 跳过 H2，并可点击定位。审查也会标记重复标题和多余的 H1，并可复制 Markdown 目录。编辑预览或已保存正文均可检查。
3. **核对附件 SHA-256。** 上传文件到当前页。正文里的附件链接和当前页附件区都可以核对。选择 **Wiki → Verify attachment checksum**，在列表选中文件并计算。显示文件字节数及散列值，可用 `sha256sum acceptance.txt` 对比。校验使用当前账号读取原附件，单文件上限 50 MiB。
4. **查看页面待办。** 在同一页写入 `- [ ] 发布手册`、`- [x] 审阅手册`、`- [ ] 检查链接` 并保存。选择 **Wiki → Review page tasks** 应显示 2 项待办、1 项完成。可以切换查看全部或仅未完成的任务，也可复制待办 Markdown。点击对应任务，会关闭报告并将焦点移到其正文位置。报告只读取当前页或编辑预览。
5. **从本地 Markdown 文件导入建页。** 创建一个 UTF-8 的 `handbook.md`，写入 `# 随手手册` 和一行样例正文。选择 **Wiki → Import Markdown as a page**，选中文件并填入未占用的路径 `/markdown-acceptance`。打开新页，核对标题和正文。选择 **Wiki → Export page as Markdown**，将已保存的正文导出到另一处，打开文件并与原文件比对。支持 `.md` 和 `.markdown`，导入上限为 1 MiB。同名页面保留原有内容。上游已有 Markdown 导出，导出用于交叉验证导入结果。

## 总管能操作

按核心功能清单在语义树中识别 **User ID**、**Name**、**Email**、**Password** 和 **Create**。点击页面中的 **Create page by path** 打开路径表单，再用 **Create page at this path** 建父子页面，在 **Markdown editor** 中输入并点击 **Save wiki page**。通过 **Open new window** 打开第二窗，在两窗都选择 **Edit wiki page**，比较保存前草稿，再用 **Attachment options → Files**、**Add a comment** 和 **Post comment** 完成附件评论任务。使用验收方提供的文本文件。在 **Attachment options** 内也可点 **Import from Downloads**，然后点 **Select acceptance.txt**。应用列出 Downloads 顶层中不超过 32 MiB 的常见文档与图片。系统文件选择框仍可用于其他目录、文件类型或尺寸。

## 总管能调用

总管可直接调用清单中声明的应用动作。表格中的删改标记描述数据影响，确认框由系统策略和授权状态决定。动作使用当前 GROWI 会话及其页面权限。首次安装时请在 GROWI 安装页创建管理员并登录，密码在安装页输入。

### 动作与验收数据

按表中顺序验证。先打开 GROWI 并登录，使用未占用的路径 `/action-acceptance`。开发机在项目根目录使用 `acdev 1.2.3` 启动 `acdev dev` 后，另开终端执行以下命令。

| 动作 | 会覆盖已有修订 | 对应核心任务 | 测试数据与预期结果 |
| --- | --- | --- | --- |
| `create_wiki_page` | 否 | 建父页面和子页面 | 先在 `/action-acceptance` 保存 `# Parent`，再在 `/action-acceptance/child` 保存 `# Child`。每次返回对应 `path` 和 `pageId`，页面树中可分别打开两页。 |
| `open_wiki_page` | 否 | 两个窗口协同编辑同一页面 | 打开 `/action-acceptance/child`，设置 `newWindow: true`、`editMode: true`。第二个 GROWI 窗口打开该子页并进入编辑模式。 |
| `append_to_collaborative_draft` | 否 | 两个窗口协同编辑同一页面 | 两个窗口都打开该子页的编辑器，在动作目标窗口追加 `Draft acceptance proof`。返回 `appendedCharacters: 22`，另一窗口在刷新或保存前收到相同文字。 |
| `save_wiki_page` | 是（覆盖页面修订） | 保存协同编辑结果 | 在当前编辑同一子页的窗口保存草稿。返回 `path` 和新修订的 `revisionId`，窗口回到浏览模式。 |
| `attach_text_file_and_comment` | 否 | 上传附件并评论 | 在该子页上传 `acceptance.txt`，内容为 `Attachment acceptance proof`，评论为 `Comment acceptance proof`。返回附件 ID 和 `commentPosted: true`。下载文件应读到相同内容，页面显示该评论。 |
| `read_wiki_page` | 否 | 建父子页面、保存协同修改、上传附件并评论 | 保存协同修改后读取 `/action-acceptance/child`。返回 Markdown、附件列表及评论，应包含样例正文、草稿标记、`acceptance.txt` 和评论。 |

~~~sh
acdev action growi create_wiki_page '{"path":"/action-acceptance","markdown":"# Parent"}'
acdev action growi create_wiki_page '{"path":"/action-acceptance/child","markdown":"# Child"}'
acdev action growi open_wiki_page '{"path":"/action-acceptance/child","editMode":true}'
~~~

双窗验收在 Dopame OS 桌面进行。先用 `open_wiki_page` 在当前窗口打开子页并进入编辑器，再调用同一动作并设置 `newWindow: true` 和 `editMode: true`。确认两窗都在编辑同一子页后，调用下一条动作。单应用开发会话可以自测追加内容，第二窗的同步由桌面验证。

~~~sh
acdev action growi append_to_collaborative_draft '{"path":"/action-acceptance/child","markdown":"Draft acceptance proof"}'
~~~

同步后调用 `save_wiki_page`。若总管弹出写入授权，允许后等待动作返回新修订 ID。然后上传附件、评论并读取子页。

~~~sh
acdev action growi save_wiki_page '{"path":"/action-acceptance/child"}'
acdev action growi attach_text_file_and_comment '{"path":"/action-acceptance/child","filename":"acceptance.txt","text":"Attachment acceptance proof","comment":"Comment acceptance proof"}'
acdev action growi read_wiki_page '{"path":"/action-acceptance/child"}'
~~~

`acdev action` 用于开发自测。在 12 月 5 日公开镜像接入 DeepSeek 后，已实测真实总管读取、一次性允许保存、拒绝后读回原文。正式评测镜像待复验。

## AI 工具

使用 OpenAI Codex 编写迁移适配、执行验收和整理说明。
