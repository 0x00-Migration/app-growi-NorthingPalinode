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
- **通信** Dopame 为每个窗口提供私有 `3000.sock`。共享 GROWI 服务使用应用数据目录下的 `.runtime/growi.sock`。本次迁移不要求 Elasticsearch；无外部索引时提供基于当前会话的本地路径与 Markdown 搜索。

#### 首次启动的现场诊断

- 首次打开时，若尚无可达的本地 MongoDB，保持准备页面打开即可。应用会以 2、4、8、15、30、30 秒间隔再次探测；服务晚于应用启动时，不必重设 URI 或关闭窗口。最后一次之后仍可手动点 **Retry startup**。
- 若现场 Socket 已存在但应用用户无权访问，启动页会区分权限问题和服务尚未启动，并显示应用期望的路径。请由现场管理员核对目录和 Socket 权限，应用不会自行改变宿主权限。未启动副本集的 standalone 实例不能支持评论事务，不会被应用自动修改。
- **Initialize single-node replica set** 只处理用户点选的、应用数据目录内未初始化的副本集服务；若另一窗口或管理员已经初始化，则等待可写主节点，不重复发起初始化。
- 在仓库执行 `node --test tests/mongo-site.test.js` 可复测真实本地 Unix Socket 延迟出现、权限诊断、退避时序及初始化保护。此测试不是正式镜像验收；未配好现场服务时不声称可以直接完成安装。

### 历史模拟验收：公开镜像 20261209-1

从源码 `46f2153` 用 `acdev 1.2.3-ces.11` 重建并在新客机安装。两轮四项核心、彻底关机后重新启动、真实 Dopa 走界面、六项 Actions、四项新增功能及普通成员搜索隔离均已实测。此为参赛方模拟，不是官方授分。实测步骤、对照结果和限制见[复核记录](docs/judge-ces11-1209.md)。旧镜像上未配置可用模型的失败记录保留供对照。

### 评测机准备单节点 MongoDB

**先决定是否需要安装。** 项目 SH-036 把 MongoDB 列为现场依赖，GROWI 包不含 `mongod`，也不下载数据库。若现场已有可写副本集，向管理员取得**从应用可达**、授权访问 `growi` 库的 URI，在启动页或 **Wiki → Database connection…** 设置；不要初始化或覆盖已有数据库。只有需要从空的、单用户、隔离评测客机复现时，才执行以下步骤。公开镜像初装没有 MongoDB，单装 GROWI 会显示连接诊断，**不是免前置安装**。

**准备清单**：Linux x86_64；以登录 Dopame 桌面的普通账号运行（公开镜像为 `tester`），不使用 root 启动数据库；同一账号需能写应用数据及数据库目录；默认路径下的 `27017` 与应用内的 MongoDB socket 未被占用。为应用展开及数据库、索引、附件预留至少数 GiB **持久磁盘**，不要放在 `/tmp` 或内存盘。以下示例使用默认 XDG 路径、Bash、systemd 用户服务和实测的 MongoDB Community 8.0.16。默认设置只适用于无其他用户/不可信进程的隔离评测机；**本地其他进程仍可连接 loopback**。共享机器由管理员使用已启用访问控制的现有服务和授权凭据，不照搬此样例，不关闭认证、不对外开放端口，不改 Dopame 沙箱。

1. **取得数据服务，不需要 Docker 或 mongosh。** 在可联网的构建机或评测机取 [MongoDB 官方 Linux x86_64 Ubuntu 24.04 发行包](https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-ubuntu2404-8.0.16.tgz)，与[官方校验值](https://fastdl.mongodb.org/linux/mongodb-linux-x86_64-ubuntu2404-8.0.16.tgz.sha256)比对。在只读/离线评测网络，可以从经校验的包中仅把 `bin/mongod` 交给现场管理员，不把它放进 GROWI 应用包。

   ~~~sh
   archive=mongodb-linux-x86_64-ubuntu2404-8.0.16.tgz
   printf '%s  %s\n' 7d67c164da52d31ec144778b40ec9ab6bdaa0c250be020b44dacdcf91a7de3c0 "$archive" | sha256sum -c -
   # 在新的空目录中执行。这里仅解出服务程序，不改主机库或系统软件包。
   tar xzf "$archive" mongodb-linux-x86_64-ubuntu2404-8.0.16/bin/mongod
   ~~~

2. **现场显式配置一次，之后随桌面账号登录启动。** 把上述程序放为评测账号的 `~/Downloads/mongod-8.0.16`。从该账号的已登录桌面终端，在本仓库根目录运行下列命令。离线时只需把 [准备脚本](scripts/judge-site-mongo.sh) 和 [示例服务文件](scripts/growi-judge-site-mongo.service) 放在同一目录，再执行脚本即可。无需 sudo。脚本会拒绝错误的文件 SHA、已被占用的端口/socket、不相关的既有数据库目录/服务及非默认 XDG 环境，**不会代替系统修改权限、重配现有实例或初始化副本集**。

   ~~~sh
   bash scripts/judge-site-mongo.sh --isolated-guest "$HOME/Downloads/mongod-8.0.16"
   systemctl --user is-enabled growi-judge-site-mongo.service   # enabled
   systemctl --user is-active growi-judge-site-mongo.service    # active
   stat -c '%U %a %F %n' "$HOME/.local/share/acde/apps/growi/mongodb-27017.sock"
   ~~~

   正常结果为桌面账号（如 `tester`）拥有的 **0700 Unix socket**。示例以普通用户前台运行 `mongod`，由用户级 systemd 管理；监听 `127.0.0.1:27017`，参数 `--replSet rs0 --unixSocketPrefix %h/.local/share/acde/apps/growi --filePermissions 0700`；库文件放在 `~/.local/state/growi-judge-mongo/db`。非默认 XDG 路径需由现场管理员同时对齐应用数据目录、服务 socket 前缀和持久数据库目录，不能只改其中之一。

3. **从可连到可写。** 打开 GROWI。若服务晚于应用才启动，等待自动重试或点 **Retry startup**。仅对专用空副本集，点击 **Initialize single-node replica set** 一次。已有可写主节点时不应出现该按钮。等待数据库迁移完成，显示 **Create an initial account**（首次）或已安装的 Wiki。不要把 `active` 或“socket 存在”当成副本集可写。现场若已安装 `mongosh`，单用户隔离示例也可在客机终端只读确认：`mongosh --quiet 'mongodb://127.0.0.1:27017/admin?directConnection=true' --eval 'const h=db.hello(); printjson({set:h.setName,writable:h.isWritablePrimary})'`，预期 `set: "rs0"`、`writable: true`。已有受控实例请使用管理员批准的身份，不要将凭据上传到 README、证据或总管聊天。后端会验证主节点才执行迁移；实际保存并读回页面和评论，是应用侧的检查。

4. **关窗和整机重启。** 不删除或重建 `db`，也不再次运行初始化。重启 VM 并登录**同一**桌面账号，重新做步骤 2 的只读检查，再打开 GROWI。刚登录时 systemd 可能已显示 active，但 socket 仍在创建；请等待 socket 出现及可写 primary 就绪，不要重复初始化。原账号、父子页、主题、附件和评论应仍在。示例服务随该用户会话启动，不承诺登录前已运行。要暂停复验可 `systemctl --user stop growi-judge-site-mongo.service`；若不再希望自动启动，`systemctl --user disable --now growi-judge-site-mongo.service`，均不会删除数据。

| 现象 | 检查与处理 |
| --- | --- |
| 没有本地 MongoDB / access denied | 对照启动页的**完整** socket 路径，检查 `stat`、目录所有者和普通账号。应用网络隔离，宿主 `localhost` 和宿主 `/tmp` 都不是该应用的连接入口。不要 chmod 777 或关闭沙箱。 |
| standalone、无主节点、账号被拒绝 | 确认是副本集且已选出可写 PRIMARY；对已有库核对 URI、TLS、认证库和授权。不要向无关实例发 `rs.initiate()`。 |
| 服务启动失败 / 重启后仍等待 | `systemctl --user status growi-judge-site-mongo.service`、`journalctl --user -u growi-judge-site-mongo.service -b --no-pager -n 40`、`df -h "$HOME"`。先查端口冲突、磁盘空间或二进制/库不匹配；不要删用户原库。 |


## 安装与首次使用

1. **先确认现场数据库。** 按[评测机准备单节点 MongoDB](#评测机准备单节点-mongodb)校验可达 socket 与副本集主节点，或设置管理员提供的合法 URI。
2. 使用赛事重建的 Linux x86_64 安装包。自测时也可使用同一提交的 Actions 构建产物。包内有 `package.json`、`web/` 和 `backend/`。
3. 需要手动放置包时，用文件管理器解压并显示隐藏目录，将包目录命名为 `growi`，放入主目录下的 `.local/share/acde/packages/`。最终路径为 `~/.local/share/acde/packages/growi/package.json`。已由评测环境安装的包可以直接打开。
4. 在 Dopame 的「应用」列表打开 **GROWI**。首次启动会展开内置运行文件并迁移数据库。现场 MongoDB 可用时，空库会进入 **Create an initial account**。在安装页填写用户 ID、名称、邮箱与密码。

**正式评测：** 现场 MongoDB 由评测环境提供。应用不会下载、安装或启动 mongod；仅在自行搭建无数据库的模拟镜像时才使用上述服务准备步骤。已有可写副本集不要重新初始化。

## 构建

在 Linux x86_64 上准备 Bun 1.4.5、`acdev 1.2.3-ces.11`、Git、GNU tar、xz、binutils（`ar`）和 util-linux。构建联网获取并校验固定的 GROWI 应用层及 Debian OpenSSL / `zlib1g` 包。Docker Hub 临时错误会重试，失败后改用 1ms 镜像，两个来源都校验同一个固定 SHA-256。Debian 主源不可用时改用归档。应用层及共享库归入后端包。

~~~sh
acdev build
# 可选：核验本次产物
acdev check .acde
~~~

备用注册表同时最多下载 2 个分片；遇到限流，两路共享等待时间，有限次重试。若构建机网络持续不可用，也可将已下载、未改动的上游应用层文件路径赋给 `GROWI_RELEASE_ARCHIVE` 后运行安装命令。该路径必须是 SHA-256 为 `536b6f2d02ec30dc30ff95369b745a6a957f6d0ba35a287f4a2a97a112f8cbe8` 的单独发行层，不是成品 ZIP；安装脚本会拒绝不匹配的文件。此选项仅给构建机，安装好的应用无需联网下载该层。

构建产物在 `.acde/`。CI 和 GROWI 的本地构建均固定使用 `acdev 1.2.3-ces.11`。应用清单为 GROWI 的 Bun 后端与页面设置 `heapMb: 1024`，适用官方评测环境的 4 GiB 沙箱上限。

## 与原项目的差异与已知问题

- 默认不部署 Elasticsearch 索引服务，关闭应用遥测。附件固定存入 MongoDB GridFS。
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
