# GROWI for Dopame OS

GROWI 是支持多人协同编辑的 Markdown 团队维基。此仓库将 GROWI 迁移到 Dopame OS Linux x86_64。

## 原项目

- [GROWI v8.0.13](https://github.com/growilabs/growi/releases/tag/v8.0.13)，固定提交 `ec9958498ff4c6b41fbe6d11ea265923a4b67243`。
- [MIT 许可证](LICENSE)。原作者与第三方依赖的署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 改了什么

- [应用配置](acde.config.jsonc)声明多窗口。[窗口适配层](src/window.js)增加 Wiki 菜单和页面里的 **Create page by path**、**Open new window** 按钮，从当前页面打开一个新的 Dopame 窗口。
- [后端适配层](src/server.js)在应用数据目录里启动共享的上游 Express、Next.js 和 Yjs，并由随包目录提供 OpenSSL 3.5.9 与 `libz.so.1`（供 Prisma 引擎使用，不依赖宿主机额外库路径）。Dopame 的同源 HTTP 和 WebSocket 走各自的私有套接字，协同会话共用 GROWI 服务。
- [Linux 监听适配](src/unix-listen.cjs)让 Bun 中的 GROWI 在 Unix 套接字上监听。后端适配层也处理运行时的垃圾回收和页面启动兼容性。
- 启动时显示进度，启动随包 MongoDB，等待副本集成为可写主节点，再运行上游数据库迁移。连接失败时，启动页会显示原因，并提供连接设置。页面、评论和 GridFS 附件保存在 MongoDB。

应用构建使用上游预编译发布层，Dopame 改动集中在上述适配文件及构建脚本，仓库因此没有应用级 `patches/` 目录。

## 服务

- **随包携带** GROWI v8.0.13 及其 Linux x86_64 应用依赖。随包附带固定 SHA-256 的 Debian OpenSSL 3.5.9 与 `zlib1g`（`libz.so.1`）共享库，供 Prisma 使用。[构建脚本](scripts/stage-release.mjs)从公开的 GROWI 容器注册表下载固定应用层并校验 SHA-256。安装和启动无需 Docker。
- **随包携带 MongoDB Community 8.0.16**（Linux x86_64）。构建时从 [MongoDB 官方归档](https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-ubuntu2404-8.0.16.tgz) 下载并校验固定 SHA-256，只将 `mongod` 和许可证/署名复制进包。评测机无需安装 MongoDB、Docker、mongosh 或用户级 systemd 服务；安装后也不联网下载数据库。
- **通信和持久化**：GROWI 后端作为普通应用进程启动私有单节点副本集，首次自动初始化，只有成为可写主节点后才执行迁移。MongoDB 的 TCP 端口只绑定应用沙箱的 loopback，GROWI 通过应用数据目录 `bundled-mongodb/mongodb-27018.sock` 的私有 Unix Socket 连接数据库。数据库存放在同目录的 `db/`，不属于安装包和临时目录。Dopame 窗口通过私有 `3000.sock` 和共享 GROWI 后端通信，不要求 Elasticsearch。
- **已有外部数据库（可选）**：用 **Wiki → Database connection…** 显式设置旧库可达的副本集 URI；保存后关掉所有 GROWI 窗口再重开。换到内置库不会自动复制旧库数据，也不会删除旧库。启动失败时可检查应用日志和应用数据目录下的 `bundled-mongodb/mongod.log`，不要删除 `db/`。

### 本轮模拟验收：公开镜像 20261209-1

从源码 `46f2153` 用 `acdev 1.2.3-ces.11` 重建并在新客机安装。两轮四项核心、彻底关机后重新启动、真实 Dopa 走界面、六项 Actions、四项新增功能及普通成员搜索隔离均已实测。此为参赛方模拟，不是官方授分。实测步骤、对照结果和限制见[复核记录](docs/judge-ces11-1209.md)。旧镜像上未配置可用模型的失败记录保留供对照。该历史记录使用现场 MongoDB，不是随包版的复测记录。

## 安装与首次使用

1. 使用赛事重建的 Linux x86_64 安装包。自测时也可使用同一提交的 Actions 构建产物。包内有 `package.json`、`web/` 和 `backend/`。
2. 需要手动放置包时，用文件管理器解压并显示隐藏目录，将包目录命名为 `growi`，放入主目录下的 `.local/share/acde/packages/`。最终路径为 `~/.local/share/acde/packages/growi/package.json`。已由评测环境安装的包可以直接打开。
3. 在 Dopame 的「应用」列表打开 **GROWI**。首次启动会展开内置运行文件并迁移数据库。内置 MongoDB 就绪后，空库进入 **Create an initial account**。在安装页填写用户 ID、名称、邮箱与密码。

## 构建

在 Linux x86_64 上准备 Bun 1.4.5、`acdev 1.2.3-ces.11`、Git、GNU tar、xz、binutils（`ar`）和 util-linux。`acdev build` 会调用项目构建脚本，联网获取并校验固定的 GROWI 应用层、MongoDB 发行包及 Debian OpenSSL / `zlib1g` 包。构建机需要访问这些下载源；评测机只安装成品包，不需要访问它们。Docker Hub 临时错误会重试，失败后改用 1ms 镜像，两个来源都校验同一个固定 SHA-256。Debian 主源不可用时改用归档。应用层及共享库归入后端包。

~~~sh
acdev build
acdev check --platform linux
~~~

备用注册表同时最多下载 2 个分片；遇到限流，两路共享等待时间，有限次重试。若构建机网络持续不可用，也可将已下载、未改动的上游应用层文件路径赋给 `GROWI_RELEASE_ARCHIVE` 后运行构建命令。该路径必须是 SHA-256 为 `536b6f2d02ec30dc30ff95369b745a6a957f6d0ba35a287f4a2a97a112f8cbe8` 的单独发行层，不是成品 ZIP；安装脚本会拒绝不匹配的文件。此选项仅给构建机，安装好的应用无需联网下载该层。

构建产物在 `.acde/`。CI 和 GROWI 的本地构建均固定使用 `acdev 1.2.3-ces.11`。应用清单为 GROWI 的 Bun 后端与页面设置 `heapMb: 1024`，适用官方评测环境的 4 GiB 沙箱上限。

## 与原项目的差异与已知问题

- 默认不部署 Elasticsearch 索引服务，关闭应用遥测。附件固定存入 MongoDB GridFS。
- Dopame 窗口通过页面树、Wiki 菜单和正文链接导航。多个窗口共享 GROWI 后端、MongoDB 数据和登录会话。
- 首次启动需要解压较大的应用归档，请至少预留约 2 GiB 可用空间，另留出 MongoDB 数据与附件增长空间。关闭所有窗口后，重新打开时会启动后端。关闭当前拥有后端的窗口时，剩余窗口会接管服务，期间可能短暂等待。
- 支持 Linux x86_64 及能运行 Bun 后端的 Dopame OS。acdev 2.0.7 拒绝这一版后端使用的 `node:child_process`。

## 核心功能怎么验

1. **首次设置管理员。** 在没有 MongoDB 的干净 Dopame OS 上只安装本应用并打开。不提前安装依赖、不填数据库 URI、不手动初始化副本集。等待出现 **Create an initial account**，在 GROWI 安装页填写用户 ID、名称、邮箱和密码。创建后进入 Wiki，退出后能用同一凭据登录。关窗和整机重启后应保留此前的数据，并且不会再次要求创建管理员。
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

这一项走**真实窗口的语义树**，与下节直接调用 Actions 的 +15 分开。请在有可用总管服务的验收账号里要求总管只用页面控件完成下表；不要输入真实密码到总管聊天。新装时可由评测人员在安装页安全填入一次性密码，若采用人工交接应单独标明。

| 核心任务 | 具名控件复验步骤与验收点 |
| --- | --- |
| 创建首位管理员 | 在首次安装页填写 **User ID / Name / Email / Password**，点击 **Create**；等待 Wiki 出现 **Open user menu**，能看到测试账号显示名。已有账号不能代替首次安装录证。 |
| 创建父、子页 | **Create page by path → New page path → Create page at this path**，在 **Markdown editor** 输入正文，用 **Save wiki page** 保存。分别使用未占用的父、子路径（例如 `/UiJudge` 与 `/UiJudge/Child`）；在各页核对标题、正文和层级。 |
| 双窗实时协作 | 在子页点 **Open new window**。对两个窗口分别找到 **Edit wiki page**（按钮被覆盖时按焦点 Enter 也可激活）。在 A 的 **Markdown editor** 末尾输入唯一标记 A，不保存，在 B 读到；再从 B 输入不同标记 B，不保存，在 A 读到。最后才点 **Save wiki page**，重新打开核对。仅打开两个窗口或只核对已发布内容均不算实时。 |
| 附件和评论 | 把测试文本文件 `acceptance.txt` 放入现场用户的 Downloads。在编辑页选 **Attachment options → Import from Downloads → Select acceptance.txt**，保存后确认出现该文件链接与 **Download attachment**；点 **Add a comment**，在 **Comment text** 输入独立标记，再点 **Post comment**。重开后核对文件与已发布评论。系统文件选择框仍可用于其他目录或文件类型。 |

**历史对照（旧公开镜像 20261208-2，非下列最新结果）**：以上四项均由官方 `acdev inspect` 读取真实窗口、`acdev act` 按控件名操作通过，没有走应用 Actions、页面脚本或后台接口。公开客体内直接向 **Dopa 总管** 发出具名操作请求时，总管返回「没能完成这次请求：总管这一轮出错了，请再试一次。」不调用任何工具、仅请它回复测试短语，也返回同一错误。这能证明应用控件链路，不等于总管模型独立完成四项，**不能据此认定 +10 已获得**。下节及历史记录中的应用 Actions 自测不是这一项的替代证据。详见[本轮公开镜像实测](docs/judge-ui-20261209.md)。

### 搜索页面（无 Elasticsearch 的评测环境）

1. 在 Wiki 工具栏**直接点击**具名按钮 **search**，在原生弹窗 **Search...** 输入 `Welcome` 并按 Enter。评测镜像的默认资料有首页 `/` 和 `/Sandbox` 两个正文命中，点 `/Sandbox` 应打开真正的 Wiki 页面。搜索没有的长随机串应显示 **No matching pages.**，而不是“未配置搜索服务”。
2. 未配置 Elasticsearch 时，同一 GROWI `/_search?q=…` 结果页按当前账号对路径、Markdown 正文做**不区分大小写的字面子串**匹配。支持短语和 `prefix:/父路径 关键词`。候选来自上游的可见页面列表；每一项还要通过当前会话的单页读取接口核对后，才显示路径或摘要。无全局账号、MongoDB 直读、外发查询或共用索引。只要上游已配置搜索服务，就保留其原生结果（包括真实的服务故障提示）。
3. 这是适用于小型 Wiki 的**有界搜索**，不等同 Elasticsearch 的相关性排序、分词、附件检索或高级过滤。每次最多扫描首页及 100 条候选、同时读取 3 页，最多显示 30 项。单响应上限 512 KiB，总读取预算 8 MiB，时限 30 秒；触限会标为部分结果或超时，不会宣称搜遍全站。大库可使用 `prefix:` 缩小范围。
4. **权限复验**：由 A 建一个仅自己可见的页，正文放一个不出现在其他页的标记。A 能搜索到；切换普通成员 B，分别搜索该页的名称和标记，都不应显示路径或正文摘要。B 仍可搜索并打开有权访问的页。详见[公开镜像搜索实测](docs/search-native-20261209.md)。

## 总管能调用

总管可直接调用清单中声明的应用动作。表格中的删改标记描述数据影响，确认框由系统策略和授权状态决定。动作使用当前 GROWI 会话及其页面权限。首次安装时请在 GROWI 安装页创建管理员并登录，密码在安装页输入。

### 动作与验收数据

按表中顺序验证。先打开 GROWI 并登录，使用未占用的路径 `/action-acceptance`。开发机在项目根目录使用 `acdev 1.2.3-ces.11` 启动 `acdev dev` 后，另开终端执行以下命令。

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
