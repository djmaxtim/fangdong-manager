<div align="center">
  <img src="./www/assets/icon-512.png" width="108" height="108" alt="房东管家图标" style="border-radius: 24px;" />
  <h1>房东管家</h1>
  <p>面向单栋楼宇房东的安卓端收租、水电抄表、押金、租客证件留档与退租清算管理工具</p>
</div>

---

## 核心功能

- **单栋楼层房态看板**：支持按楼层一键批量建房（如 2~5 楼每层 4 间），首页按楼层网格展示房号、租客、月租与四色状态标（欠租逾期、即将收租、合同将到期、正常在租、空置），支持房号/姓名/手机号瞬时搜索。
- **租客档案与身份证水印留档**：记录租客姓名、手机号（一键拨号）、18 位身份证号（自动校验位检查 + 一键隐私脱敏）、起租/到期日期、缴费周期、实收押金；支持调用相机/相册保存**身份证正反面照片**，自动压缩并叠加**防盗水印**，使用 IndexedDB 持久化存储。
- **水电批量抄表与自动算费**：支持楼道按楼层连续录入本期水表/电表读数，自动带出上期读数与单价、检测读数倒挂警告，并结合网费/卫生费等固定杂费一键批量生成本月账单。
- **收款核销 & 一键微信催租**：支持全额收款与部分收款（微信/支付宝/银行卡/现金），一键复制排版清晰的**微信催租文字**，或生成 **2x 高清 Canvas 账单长图** 直接原生分享到微信或保存相册。
- **退租押金清算向导**：录入退房期末水电读数、历史未结清欠费与退房验收扣款项，自动核算「应退押金 / 租客需补缴金额」，生成退租结算单长图，确认后房间自动恢复空置、租客档案与流水自动归档至「历史租客」。
- **财务统计与 Excel 导出**：按月/按年统计实收房租、水电、杂费、待收欠款与当前在手押金总额，内置近 6 个月收支柱状图，支持一键导出 UTF-8 BOM CSV（Excel 打开不乱码）及完整 JSON 备份恢复。
- **离线优先 + 家庭多人云同步 + 隐私锁**：支持 6 位共享码多台手机协同收租（记录级 LWW 合并 + 墓碑删除），内置可选 4 位数字 PIN 应用锁。

---

## 获取与打包 Android APK

### 方式一：GitHub Actions 云端自动打包（推荐，免本机配置 JDK/Android SDK）
1. **一次性生成固定签名（推荐，后续永久免卸载覆盖升级）**：
   - 在 GitHub 仓库进入 **Actions → Generate Signing Keystore (仅需运行一次) → Run workflow**；
   - 下载产物 `fangdong-signing-keystore`，将 `keystore-base64.txt` 与密码分别填入仓库 Secrets：
     - `ANDROID_KEYSTORE_BASE64`
     - `ANDROID_KEYSTORE_PASSWORD`
2. **自动打包并发布 Release**：
   - 推送代码到 `main` 分支（或手动触发 **Build Android APK (房东管家)**），自动运行核心单元测试并打包签名 APK 发布到 **Releases** 页面，手机直接下载安装即可。

### 方式二：浏览器快速预览 & 运行单元测试
- 浏览器直接打开 `www/index.html` 即可体验全部界面与离线记录功能。
- 运行核心业务单元测试（需要 Node.js 20+）：
```bash
npm test
```

---

## 国内直连多人实时同步配置（阿里云 / 腾讯云）

### 方案 A：阿里云 ECS / 轻量应用服务器（最简单，零依赖）
1. 将 `aliyun/ecs-server/server.js` 上传到服务器（例如 `/opt/fangdong-sync/`）。
2. 在服务器安全组/防火墙放行端口 `3790`（或通过 Nginx 反向代理到 HTTPS 域名）。
3. 启动服务（建议配合 `pm2` 常驻后台，并设置 `SYNC_TOKEN` 口令）：
   ```bash
   SYNC_TOKEN=你的安全口令 PORT=3790 pm2 start /opt/fangdong-sync/server.js --name fangdong-sync
   ```
4. 打开手机 App → **设置 → 家庭多人实时云同步**：
   - 接口地址填 `http://你的服务器公网IP:3790/fangdongSync`（或你的 HTTPS 域名）；
   - 同步口令填你设置的 `SYNC_TOKEN`；
   - 点击 **随机生成** 6 位共享码 → **测试并开启同步**（另一台手机输入相同地址、口令和 6 位共享码即可实时协同）。

### 方案 B：阿里云函数计算 FC 3.0 + OSS（免买服务器，按量几乎免费）
1. 在阿里云 **OSS** 创建一个私有 Bucket（例如 `fangdong-data`，建议与函数计算同地域）。
2. 在 **函数计算 FC 3.0** 新建 **Web 函数 / 事件函数（Node.js 20）**，上传 `aliyun/fc-oss/`（执行 `npm install` 安装 `ali-oss`），创建 HTTP 触发器（允许匿名访问 + 开启 POST）。
3. 在函数 **环境变量** 中配置：`OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`、`SYNC_TOKEN`。
4. 将 HTTP 触发器生成的公网 URL 填入 App「设置 → 家庭多人实时云同步」即可。

### 方案 C：腾讯云开发 HTTP 云函数
1. 在腾讯云开发控制台 → **文档型数据库** → 新建集合 `fangdong_buildings`。
2. 新建 **HTTP 云函数**（Node.js 20/24，端口 `9000`），上传 `cloudfunctions/fangdongSync-http/` 代码，执行 `npm install` 后部署。
3. 在 **HTTP 网关** 绑定路径 `/fangdongSync` 到该云函数，将生成的 URL 填入 App 即可。
