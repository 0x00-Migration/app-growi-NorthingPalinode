# GROWI for Dopame OS

GROWI 是支持多人协同编辑的 Markdown 团队维基。此仓库将 GROWI 迁移到 Dopame OS Linux x86_64。

## 原项目

- [GROWI v8.0.13](https://github.com/growilabs/growi/releases/tag/v8.0.13)，固定提交 `ec9958498ff4c6b41fbe6d11ea265923a4b67243`。
- [MIT 许可证](LICENSE)。原作者与第三方依赖的署名见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 改了什么

- [应用配置](acde.config.jsonc)声明多窗口。[窗口适配层](src/window.js)增加 Wiki 菜单和页面里的 **Open new window** 按钮，从当前页面打开一个新的 Dopame 窗口。
- [后端适配层](src/server.js)在应用数据目录里启动共享的上游 Express、Next.js 和 Yjs。Dopame 的同源 HTTP 和 WebSocket 走各自的私有套接字，协同会话共用 GROWI 服务。
- [Linux 监听适配](src/unix-listen.cjs)让 Bun 中的 GROWI 在 Unix 套接字上监听。后端适配层也处理运行时的垃圾回收和页面启动兼容性。
- 启动时显示进度，探测现场 MongoDB 并运行上游数据库迁移。连接失败时，启动页会显示原因，并提供连接设置。页面、评论和 GridFS 附件保存在 MongoDB。

## 服务

- **随包携带** GROWI v8.0.13 及其 Linux x86_64 应用依赖。随包附带 OpenSSL 3.5.9 共享库，供 Prisma 使用。[构建脚本](scripts/stage-release.mjs)从公开的 GROWI 容器注册表下载固定应用层并校验 SHA-256。安装和启动无需 Docker。
- **现场安装** MongoDB 6.0 或以上并配置副本集，单节点即可。开发验证使用 MongoDB 8.0.16。应用先探测 `/tmp/mongodb-27017.sock`，再探测 `127.0.0.1:27017`，并读取实际的副本集名称。可在启动页或 **Wiki → Database connection…** 填写 MongoDB URI。省略数据库名时使用 `growi`，副本集需有可写主节点。保存新的连接设置后，关闭所有 GROWI 窗口并重新打开以应用。建议用空数据库验证首次设置。
- **通信** Dopame 为每个窗口提供私有 `3000.sock`。共享 GROWI 服务使用应用数据目录下的 `.runtime/growi.sock`。本次迁移关闭全文搜索，现场无需启动 Elasticsearch。

## 构建

在 Linux x86_64 上准备 Bun 1.4.5、acdev 1.2.3、Git、GNU tar、xz、binutils（`ar`）和 util-linux。构建联网获取并校验固定的 GROWI 应用层及 Debian OpenSSL 包。Docker Hub 临时错误会重试，失败后改用 1ms 镜像，两个来源都校验同一个固定 SHA-256。Debian 主源不可用时改用归档。应用层及共享库归入后端包。

~~~sh
git submodule update --init --recursive
bun install --frozen-lockfile
acdev check --platform linux
acdev build
~~~

构建产物在 `.acde/`。CI 和 GROWI 的本地构建固定用上面的 1.2.3。

## 与原项目的差异与已知问题

- 本次迁移关闭 Elasticsearch 全文搜索和应用遥测。附件固定存入 MongoDB GridFS。
- Dopame 窗口通过页面树、Wiki 菜单和正文链接导航。多个窗口共享 GROWI 后端、MongoDB 数据和登录会话。
- 首次启动需要解压较大的应用归档。关闭所有窗口后，重新打开时会启动后端。关闭当前拥有后端的窗口时，剩余窗口会接管服务，期间可能短暂等待。
- 支持 Linux x86_64 及能运行 Bun 后端的 Dopame OS。acdev 2.0.7 拒绝这一版后端使用的 `node:child_process`。

## 核心功能怎么验

1. **首次设置管理员。** 启动空的 MongoDB 副本集并打开 GROWI。标准本机副本集在线时直接进入安装页。使用其他地址时可从启动页或 **Wiki → Database connection…** 填写 URI。在 GROWI 安装页填写用户 ID、名称、邮箱和密码。创建后进入 Wiki，退出后能用同一凭据登录。
2. **创建父页面与子页面。** 在原生菜单打开 **Wiki → Create page by path**，填写 `/acceptance` 并选择 **Create page at this path**。输入正文后选择 **Save wiki page**。重复操作创建 `/acceptance/child`。分别保存有区分度的正文，从页面树展开 `/acceptance`，确认可以打开两页并读回正文。
3. **双窗协同。** 打开 `/acceptance/child`，点击 **Open new window** 或 **Wiki → Open another GROWI window** 打开第二窗。两个窗口都进入编辑模式，在第一窗输入一段唯一文本。第二窗应在刷新或保存前收到文本。
4. **上传附件并评论。** 在子页编辑器上传 `acceptance.txt` 并保存。下载页面里的附件，比对文件内容。在同一子页发表评论并重新打开，核对附件和评论都可查回。

## 新功能

- **检查内链。** 在当前页面插入指向已存在页面和不存在页面的两个相对链接。选择 **Wiki → Check internal links**，应看到统计、可打开的链接和缺失路径。使用当前账号的页面可见范围，每次最多检查 30 个不同路径。
- **检查标题结构。** 在同页写入 `# 标题` 与 `### 跳级标题`，再选择 **Wiki → Check heading structure**。应指出 H3 跳过 H2，并可点击定位。审查也会标记重复标题和多余的 H1，并可复制 Markdown 目录。编辑预览或已保存正文均可检查。
- **核对附件 SHA-256。** 上传文件到当前页。正文里的附件链接和当前页附件区都可以核对。选择 **Wiki → Verify attachment checksum**，在列表选中文件并计算。显示文件字节数及散列值，可用 `sha256sum acceptance.txt` 对比。校验使用当前账号读取原附件，单文件上限 50 MiB。
- **查看页面待办。** 在同一页写入 `- [ ] 发布手册`、`- [x] 审阅手册`、`- [ ] 检查链接` 并保存。选择 **Wiki → Review page tasks** 应显示 2 项待办、1 项完成。可以切换查看全部或仅未完成的任务，也可复制待办 Markdown。点击对应任务，会关闭报告并将焦点移到其正文位置。报告只读取当前页或编辑预览。

## 本地 Markdown 文件

在 **Wiki → Export page as Markdown** 导出当前页已保存的正文。在 **Wiki → Import Markdown as a page** 选择 UTF-8 的 `.md` 或 `.markdown` 文件，填写站内绝对路径后创建新页。导入上限为 1 MiB。同名页面保留原有内容。

## 总管

- **页面语义。** 为安装、登录、指定路径建页、编辑、上传、保存和评论补齐可读名称。数据库连接和检查结果有可读的状态信息。核心流程可按上面步骤复现，总管实跑待验。
- **直接调用。** 包清单声明以下五项操作，通过当前 GROWI 账号执行。
  - `create_wiki_page` 接收绝对页面路径和 Markdown。先调用创建父页，再调用创建子页。
  - `open_wiki_page` 打开已存在的页面，可以选择新窗口和编辑模式。
  - `append_to_collaborative_draft` 在当前目标页追加 Markdown，浏览模式下会先打开编辑器。内容进入实时草稿，用户可以继续编辑或保存。
  - `attach_text_file_and_comment` 接收已有页面路径、文本文件名、文件内容和评论，返回附件 ID 和评论是否成功。文件名支持 `.txt`、`.md`、`.csv`、`.json` 和 `.log`。当前页处于浏览模式时，应用会刷新附件及评论列表。
  - `read_wiki_page` 读取已保存的 Markdown、附件列表和评论。

## AI 工具

使用 OpenAI Codex 编写迁移适配、执行验收和整理说明。
