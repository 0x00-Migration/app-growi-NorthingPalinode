# 原生搜索复验｜2026-12-09

环境：官方 Dopame OS `20261208-2`、现场 MongoDB 8.0.16、不装 Elasticsearch。构建工具 Bun 1.4.5、稳定 acdev 1.2.3（check 与 build 均通过）；客机窗口控制使用配套 1.2.3-ces.10。应用原生搜索测试使用 `inspect` / `act`；没有使用应用 Actions 或模型 API。为核对权限边界，隔离客户机中另行通过 GROWI 的公开、会话鉴权应用接口建立模拟测试数据和成员；未用 SQL/MongoDB 直写、访问控制绕过或真实用户凭据。

| 用例 | 实际观察 |
| --- | --- |
| 旧版本指针点击原按钮 | `covered by another element: <div> (392)`；命中点是一个无子节点的固定装饰层。仅让这层空背景不拦截指针，不改交互菜单。 |
| 新版本直接点击 **search**，在原生 **Search...** 输入 `Welcome`、回车 | 保留上游搜索弹窗与结果 URL；原生结果树有 2 项，`/` 摘要含 `Welcome to GROWI`，`/Sandbox` 摘要含 `Welcome to the GROWI Sandbox!`。点后者打开标题为 **Sandbox - GROWI** 的真实页面。 |
| 在结果页改搜 `NoHitNorthing3c91764`，点击 **Search pages** | 显示 **No matching pages.**，不是未配置、网络失败或旧查询结果。 |
| 所有者 A 的私有页面 | 现场用普通应用 API 建模拟页，返回 201、grant=4（仅所有者）。按其独有正文搜索，A 的原生界面返回 1 项，路径与摘要正确。 |
| 普通成员 B，看 A 同一页 | B 登录成功；应用的公共首页读取返回 200、私有单页读取返回 403，不含该标记。实际使用 B 的页面搜索私有正文、私有页名，均为 0 项、无私有链接/摘要；随后 B 搜 `Welcome` 仍能打开公共 Sandbox 页面。 |

查询按当前会话逐条鉴权；不缓存正文或查询结果。默认不部署 Elasticsearch，以上不证明配置了 Elasticsearch 后的索引性能，也不等于总管 AI 已自行执行本轮任务或获得比赛加分。
