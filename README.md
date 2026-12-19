<div align="center">

# FirstMap

**币安 U 本位永续合约 K 线与成交量热力图分析平台**

`Python 3.10+` · `Binance USDⓈ-M Futures` · `SQLite3` · `Stripe Billing` · `中文 / English`

[核心功能](#核心功能) · [界面预览](#界面预览) · [项目结构](#项目结构) · [快速开始](#快速开始) · [环境变量](#环境变量配置) · [生产部署](#生产环境部署)

</div>

---

## 项目简介

**FirstMap** 是一款面向加密货币合约交易者与行情分析场景的轻量级可视化平台，专注于展示 **币安（Binance）U 本位 USDT 永续合约** 的实时 K 线、成交量与估算成交量分布热力图。

系统采用低依赖 Python 后端 + 原生 Web 前端架构，同时支持 **Linux 服务器多用户部署**（内置账号体系、管理员后台与 Stripe 订阅计费）以及 **Windows 独立桌面端运行**（基于 `pywebview`）。

---

## 界面预览

> 将主图热力图截图（如 `dashboard.png`）放入 `docs/screenshots/` 目录后，取消下方注释即可在 GitHub 主页展示：

<!--
![FirstMap 主图与成交量热力图](docs/screenshots/dashboard.png)
-->

| 主图 K 线与成交量热力图 | 多指标与自定义布局 |
| :---: | :---: |
| *（待补充截图：`docs/screenshots/dashboard.png`）* | *（待补充截图：`docs/screenshots/layout.png`）* |

---

## 核心功能

### 1. 实时行情与本地缓存引擎
- **双通道数据接入**：实时行情通过币安 WebSocket（`fstream.binance.com`）推送，历史 K 线与断线补数通过币安 REST API（`fapi.binance.com`）自动拉取。
- **SQLite 行情缓存**：本地持久化缓存行情数据（`market.sqlite3`），降低重复请求开销并提升加载速度。

### 2. 专业图表与成交量热力分析
- **热力与异常识别**：支持成交量热力图、主图分化热力、异常成交检测。
- **技术指标与工具**：内置均线（MA）、自定义 DIY / VWAP 指标、画线工具、多视图布局切换、自选合约（Watchlist）、一键截图与快捷键操作。
- **中英双语界面**：前端内置简体中文与英文实时切换。

### 3. 账号体系、后台管理与订阅计费
- **多种认证方式**：支持邮箱验证码注册、密码登录、找回/重置密码、多端会话管理，以及可选的 Google OAuth 登录。
- **管理员后台**：新数据库首个注册成功的账号自动成为管理员，支持用户管理、会员状态调整、密码重置等后台操作。
- **Stripe 订阅集成**：支持月付 / 年付订阅计划、Stripe Checkout 结账页、Customer Portal 客户自助门户及 Webhook 状态同步（`/api/stripe/webhook`）。

### 4. 双模式运行
- **服务器模式（Linux / 云主机）**：前台运行 HTTP 服务，提供 `/healthz` 健康检查，适配 Nginx 反向代理与 `systemd` 守护进程。
- **桌面端模式（Windows）**：通过 `pywebview` 在独立桌面窗口或系统浏览器中一键启动。

---

## 项目结构

```text
firstmap-server/
├── deploy/                    # 生产环境部署配置模板（Nginx、systemd、环境变量示例）
│   ├── firstmap.service
│   ├── firstmap-env.sample
│   └── nginx-firstmap.conf
├── docs/                      # 项目文档与界面截图目录
│   └── screenshots/
├── kline_web/                 # Web 前端静态资源（首页、图表、登录、账号、管理后台）
├── main.py                    # 程序入口（支持桌面模式与 --server 服务器模式）
├── kline_app.py               # HTTP 服务、API 路由与桌面端启动逻辑
├── binance_ws.py              # 币安 WebSocket 实时行情订阅客户端
├── futures_klines.py          # 币安 U 本位合约 REST 历史与补数抓取
├── kline_data.py              # K 线数据结构与处理逻辑
├── chart_payload.py           # 图表与热力图前端渲染数据组装
├── market_store.py            # 行情 SQLite 本地缓存层（market.sqlite3）
├── accounts.py                # 用户认证、会话、SMTP、Google 登录与权限（accounts.sqlite3）
├── account_display.py         # 账号展示与状态格式化辅助模块
├── stripe_billing.py          # Stripe 订阅、结账与 Webhook 处理
├── .gitignore                 # Git 忽略规则（自动排除数据库、密钥与虚拟环境）
├── README.md                  # 项目说明文档
├── requirements.txt           # Python 依赖清单
└── run.bat                    # Windows 桌面端一键启动脚本
```

---

## 快速开始

### 前置要求
- **Python 3.10** 或更高版本
- 运行环境需能正常访问 `fapi.binance.com` 与 `fstream.binance.com` 的 HTTPS 及 WebSocket 服务（云服务器请避开受限地区 IP）

### 方式一：Linux 服务器启动

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
mkdir -p "$HOME/firstmap-data"
FIRSTMAP_DATA="$HOME/firstmap-data" .venv/bin/python main.py --server --host 127.0.0.1 --port 8788
```

服务器模式默认监听 `127.0.0.1:8788`（命令行参数 `--host` / `--port` 优先于环境变量）。可在另一终端验证服务状态：

```bash
curl -fsS http://127.0.0.1:8788/healthz
```

> `/healthz` 仅检测 HTTP 服务存活状态；上线前建议登录后打开 `BTCUSDT` 1 分钟主图，确认实时行情时间戳持续更新。

### 方式二：Windows 桌面启动

在项目根目录创建虚拟环境并安装依赖，之后双击 `run.bat` 或执行最后一行命令：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe main.py
```

---

## 环境变量配置

完整模板见 [`deploy/firstmap-env.sample`](deploy/firstmap-env.sample)。生产环境请将其复制到代码目录外的独立文件中（如 `/etc/firstmap/firstmap.env`）再填写实际值，切勿将真实密钥提交到仓库。

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `FIRSTMAP_HOST` | `127.0.0.1` | 服务器模式监听地址 |
| `FIRSTMAP_PORT` | `8788` | 服务器模式监听端口 |
| `FIRSTMAP_DATA` | 当前目录 | 持久化数据目录，存放 `accounts.sqlite3` 与 `market.sqlite3` |
| `FIRSTMAP_PUBLIC_BASE` | — | 对外访问的完整 HTTPS 域名（如 `https://firstmap.example.com`） |
| `FIRSTMAP_SMTP_HOST` | — | 邮件服务器地址（邮箱注册与找回密码必需） |
| `FIRSTMAP_SMTP_PORT` | `587` | SMTP 端口 |
| `FIRSTMAP_SMTP_FROM` | — | 发件人邮箱地址（与 `FIRSTMAP_SMTP_USER` 至少配置其一） |
| `FIRSTMAP_SMTP_USER` | — | SMTP 登录用户名 |
| `FIRSTMAP_SMTP_PASSWORD` | — | SMTP 登录密码或应用专用密码 |
| `FIRSTMAP_GOOGLE_CLIENT_ID` | — | Google OAuth Client ID（可选） |
| `FIRSTMAP_STRIPE_SECRET_KEY` | — | Stripe API Secret Key（可选） |
| `FIRSTMAP_STRIPE_WEBHOOK_SECRET` | — | Stripe Webhook 签名密钥，回调路径为 `/api/stripe/webhook` |
| `FIRSTMAP_STRIPE_PRICE_MONTH` | — | Stripe 月付订阅 Price ID |
| `FIRSTMAP_STRIPE_PRICE_YEAR` | — | Stripe 年付订阅 Price ID |

---

## 生产环境部署

可直接复用 `deploy/` 目录下的配置模板：

1. **数据持久化与首个管理员账号**：将 `FIRSTMAP_DATA` 指向代码目录以外、服务用户可写的固定路径。新库首个成功注册的账号会自动成为管理员，建议先在受限访问状态下完成首个管理员注册，再对外开放站点。
2. **Nginx 反向代理（HTTPS）**：参考 [`deploy/nginx-firstmap.conf`](deploy/nginx-firstmap.conf)，将配置放入域名对应的 HTTPS `server` 块中。
3. **systemd 后台托管**：按实际路径与域名修改 [`deploy/firstmap.service`](deploy/firstmap.service) 后复制到 `/etc/systemd/system/firstmap.service`，再执行：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now firstmap
sudo journalctl -u firstmap -f
```

---

## 免责声明

本项目仅提供行情可视化与数据分析工具，所展示的成交量热力分布及相关指标均为基于公开行情数据的估算与展示，**不构成任何投资或交易建议**。加密货币合约交易具有高风险，请自行承担相关风险。
