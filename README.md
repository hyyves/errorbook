# 三科错题本 · 全栈后端（Node 零依赖）

前端：`public/index.html`；数据库：SQLite（内置种子 382 题 + 55 卡，空库自动导入）。
零外部依赖：只用 Node 内置 `http` + `node:sqlite`，无需 `npm install`。

## 本地运行

```bash
cd errorbook_server
cp .env.example .env      # 填入 AI_BASE_URL / AI_API_KEY / AI_MODEL
PORT=8099 node server.js  # 默认 8080；被占用时用 8099
```

浏览器打开 `http://localhost:8099`。

## 环境变量（.env 或云平台后台填写）

| 变量 | 说明 |
|---|---|
| `AI_BASE_URL` | OpenAI 兼容接口地址，如 `https://open.bigmodel.cn/api/paas/v4` |
| `AI_API_KEY` | AI 密钥，只在服务端，不下发浏览器 |
| `AI_MODEL` | 模型名，如 `glm-4-flash` |
| `ACCESS_TOKEN` | 访问口令。公网部署务必设置，未输入口令进不去 |
| `PORT` | 端口，云平台自动注入，无需手填 |
| `DB_PATH` | 数据库文件路径；持久卷用 `/data/errorbook.db` |

## AI 变式（服务端代理）

- 密钥只从环境变量读取，不下发浏览器。
- 接口：`POST /api/ai/variants`，入参 `{question:{...}}`，返回 `{ok,variants:[...]}`。
- 服务端对 429/500/502/503/504 与网络错误自动指数退避重试，90s 超时。
- 前端：后端可用优先走服务端；后端失败且本机填了 Key 时回退浏览器直连。
- AI 生成内容标注“仅供参考”，入题库前人工核对。

## 云端同步

- `GET  /api/sync/pull?uid=local` 全量拉取题与卡。
- `POST /api/sync/push` 批量 upsert（按 id，前端合并去重）。

## 访问口令

设置 `ACCESS_TOKEN` 后：
- `/api/health` 免登录（平台探活用）；其余 API 与页面都要口令。
- 未登录访问页面会自动跳到 `/login`，输入口令后存入浏览器本地，后续请求自动带 `Authorization: Bearer <口令>`。

## 免费云平台部署（Gitee 公开仓库 + Render）

> 代码与题库不含密钥、手机号、邮箱等隐私；AI 密钥只填在 Render 后台，不进仓库。

### A. 上传到 Gitee（国内访问快）

1. 注册 gitee.com，新建**公开**仓库 `errorbook`；不要勾选初始化 README/.gitignore（避免冲突）。
2. 解压部署包，进入 `errorbook_server/`，把里面全部文件和文件夹（`server.js`、`public/`、`seed/`、`.node-version`、`.nvmrc` 等）拖到 Gitee「上传文件」区，提交。
3. 复制仓库克隆地址，形如 `https://gitee.com/你的用户名/errorbook.git`。

### B. Render 用公开 Git 地址部署

1. render.com → `New +` → `Web Service` → 选 **Public Git repository**，粘贴上面的 Gitee 地址。
2. 配置：Runtime = Node；Build Command 留空（或填 `echo "no build"`）；Start Command = `node server.js`；Plan = Free。
3. 在 Environment Variables 手动添加：
   - `NODE_VERSION` = `22`
   - `AI_BASE_URL` = `https://open.bigmodel.cn/api/paas/v4`
   - `AI_API_KEY` = 你的智谱密钥
   - `AI_MODEL` = `glm-4-flash`
   - `ACCESS_TOKEN` = 自设的访问口令
   - `DB_PATH` = `data/errorbook.db`（免费档无持久盘，用运行时本地路径）
4. 点 Create，等日志出现 `listening`，打开网址并输入口令。首次空库自动导入 382 题 + 55 卡。

### 免费档注意

- 闲置约 15 分钟会休眠，首次打开需冷启动 10～30 秒，属正常。
- **免费实例没有持久磁盘**：重新部署或实例被回收后，服务端数据库会重置为初始 382 题；但你在手机浏览器里新增/修改的题保存在本机 localStorage，不会丢。服务端重置后，在「云端同步」里点「⬆ 把本机推到云端」即可恢复；建议定期推送备份。
- 若升级到付费实例（Starter 及以上），可启用 `render.yaml` 中的 disk 段并把 `DB_PATH` 改为 `/data/errorbook.db`，实现服务端持久化。

### 备选：GitHub 一键部署

若 GitHub 网络顺畅，可把代码推到 GitHub 私有仓库，Render 直接连接，`render.yaml` 会自动读取（免费档同样无持久盘，需手动确认环境变量）。

## 数据导入（仅本机首次，云平台自动种子导入）

```bash
node import_data.js
```

## 安全提醒

- `.env` 含真实密钥，权限 600，切勿发给他人、截图外传或提交公开仓库。
- 公网一定要设 `ACCESS_TOKEN`，否则任何人拿到网址都能调用你的 AI 额度、读写错题。
