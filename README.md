# Design-Go

在 **DeepSeek Harness** 里使用 **OpenDesign Router**，在同一面板管理密钥和模型，查看 Go 套餐本期有效时间、5 小时和 7 天额度。对话只需 OpenDesign API Key。读取订阅信息需要 Vela 登录授权。

[安装包](https://github.com/myhoti/Design-Go/releases/latest) · [申请或管理 API Key](https://open-design.ai/cloud/api-keys) · [接口说明](https://router.open-design.ai/docs/text-models/) · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/myhoti/Design-Go/issues)

## 安装和第一次对话

适用于带原生 pi-ai 提供方条目的 DeepSeek Harness 0.4 系列。已在 Windows 版 **0.4.0-rc.1** 验证。插件包名为 `dsh-design-go`，提供方 ID 为 `design-go`。

1. 在桌面版打开 **插件 → 添加插件**。粘贴下面这一行并安装。也可以下载 Release 中的 `.tgz`，粘贴文件的完整本地路径。若应用要求重启，先保存进行中的工作。
2. 点击 **立即启用**。打开 **插件 → Design-Go → 设置** 或 **设置 → Design-Go**。已有密钥可直接使用，否则填入 OpenDesign API Key 后点击 **验证并保存密钥**。只填密钥本身。
3. 新建会话，在模型选择器中选 **Design-Go → Kimi K3.2 Flash** 或套餐支持的其他模型。发送一句简单的测试消息，例如“只回复 OK”。正常对话会使用 OpenDesign 额度。
4. 输入 `/design-go` 查看用量。要固定新会话使用的模型，在 Harness 内将它设为默认。

```text
github:myhoti/Design-Go
```

Web 版可用 CLI 安装，桌面版请使用应用内插件管理器。

```sh
dsh plugin --profile web add github:myhoti/Design-Go
dsh --profile web
```

**从其他插件迁移**　Design-Go 不依赖旧插件，不读取旧插件的日志、登录会话或账号池。若新会话仍指向已删除的提供方，需要重新选择 Design-Go 下的模型并设为默认。旧会话可单独切换。安装包自身不会改写默认模型或其他提供方列表。

## 可选的大请求分流

默认沿用 DSH 的网络设置。如果你已有本机 HTTP CONNECT 代理，可以在桌面配置的 `cordis.patch.yml` 中设置插件条目。已有同名条目时合并字段，保留其他设置。下面用 4 MiB 和本机端口 17897 举例。

```yaml
- id: design-go-usage
  config:
    largeProxyPort: 17897
    largeRequestBytes: 4194304
```

启用后，插件在 DSH 宿主进程中为内置 Undici 的全局请求分发器增加筛选规则。只匹配发往 `https://amr-link.open-design.ai/v1/chat/completions` 的 POST 请求，包含同一宿主进程里其他插件发送到该地址的请求。按 `Content-Length` 计算序列化后的请求体字节数，达到阈值时通过指定的 `127.0.0.1` 端口建立独立 HTTPS 隧道。规则不读取正文或密钥。若未设置端口、宿主不支持分流、长度未知或低于阈值，继续使用宿主的原有网络路径。

让小请求直连、大请求自动选节点时，可以在自己的 Mihomo 配置中按以下示例合并监听入口、策略组和规则。替换示例节点名，将三条规则按顺序放在其他可能匹配该域名的规则之前。启用规则模式并确认端口空闲。安装插件不会自动改动代理配置。

```yaml
listeners:
  - { name: opendesign-large, type: http, listen: 127.0.0.1, port: 17897 }
proxy-groups:
  - name: OpenDesign-Auto
    type: url-test
    proxies: [节点一, 节点二]
    url: https://amr-link.open-design.ai/v1/models
    expected-status: "405"
    interval: 300
    timeout: 8000
    tolerance: 0
    lazy: false
rules:
  - AND,((IN-NAME,opendesign-large),(DOMAIN,amr-link.open-design.ai),(DST-PORT,443)),OpenDesign-Auto
  - IN-NAME,opendesign-large,REJECT
  - DOMAIN,amr-link.open-design.ai,DIRECT
```

上述地址在验证时对无凭据 HEAD 请求返回 405。若接口行为变化，应重新核对预期状态码。定时检测只反映连接延迟，无法保证大文件上传速度。专用入口失效时，达到阈值的请求可能失败。插件不会把同一请求再发一次，DSH 自身的重试设置仍然适用。移除 `largeProxyPort` 并重启 DSH 即可停用分流。

## 使用设置面板

### 查看本期有效时间

在 **设置 → Design-Go → 套餐额度** 查看 Go 或 Go Plus 的计费周期、本期起止时间和倒计时。日期按本机时区显示。若账单明确标记期末取消，面板会提示“本期结束后取消”。将鼠标移到聊天输入区的剩余额度上，也可以查看本期信息。兼容的额度状态栏会在详情中显示本期截止时间。

本期起止时间来自 Vela 登录账号的 `billing summary`，取自 `subscriptionCurrentPeriodStart` 和 `subscriptionCurrentPeriodEnd`。它和工作区的额度窗口分别读取。该接口不接受工作区参数，请确认 Vela 登录账号与模型密钥对应。启用工作区覆盖时，只有 Vela 当前工作区也匹配才展示日期。若版本不支持、套餐不符或日期无效，插件保留可用额度，不用窗口重置时间推算订阅期限。

有效期信息在内存中缓存约 5 分钟。点击“刷新额度”会同时核对订阅信息。期末会重新查询，是否进入下一期以最新账单为准。插件只读取信息，不修改续订设置。

### 一键检测模型

打开 **设置 → Design-Go → 模型检测**。首次使用请先保存 API 密钥。打开面板不会自动发送测试消息。

- **一键检测全部** 合并当前已启用模型和实时模型目录，按 ID 去重。获取目录失败时，面板会明确提示仅检测已启用项。**只测已启用** 可跳过目录查询。未保存的编辑不参与检测。
- **文字回复** 要求模型正常结束并只回复 `PONG`。**工具调用** 要求模型返回一次结构化的 `design_go_ping` 调用，校验名称、调用 ID、JSON 参数及结束信号。只有文字形式的 `[Called tool …]` 会标成“文字模拟”，混有这段文字的真实调用也会提示异常。测试不会执行任何命令，单次通过不能保证多轮对话的稳定性。
- 已启用的模型使用 DSH 原生路由。标有“仅目录”的模型由本机宿主通过相同官方 Chat Completions 接口直接检测，结果仅代表接口表现，未启用对应模型，也不会更改默认值。仅支持其他协议的模型可能显示请求不兼容。
- 每个模型最多发送两条固定的短请求，会消耗额度。每条最多输出 512 token，超时 45 秒，同时最多检测两个模型。文字请求被限流、鉴权失败或服务不可用等情况下跳过工具检测。点击 **停止检测** 或离开面板可取消剩余请求，已发送的请求仍可能计费。
- 可单独 **重测** 或 **重测异常项**。耗时为单项请求的总用时。诊断不发送个人对话、附件或文件，不显示原始模型回复。结果只保留在当前面板。DSH 本机用量只统计通过原生路由的请求，目录直测以服务商账单为准。

### 连接、配置与用量

- **API 连接**　点击“连接并获取模型”只查模型目录，不产生推理请求。勾选兼容的模型，或输入完整 ID 添加。保存密钥前会验证官方地址和目录访问权限，已保存密钥不会回填到输入框。
- **模型与默认值**　选择要编辑的模型，可调整显示名称、上下文、最大输出、图片输入、空闲超时和重试上限。保存后可设为新会话默认模型。带推理选项的模型还可选择默认强度。更换默认后，才能移除原来的默认模型。
- **套餐额度**　分别显示 5 小时和 7 天窗口的剩余比例、已用和上限积分、重置时间。展开“本机用量”可看本机请求数和 token 分类。输入栏只在选用 Design-Go 时显示可用窗口。装有兼容的 dsh-quota-statusbar 时也会向其提供缓存快照。

## 开通额度展示

1. 登录同一 OpenDesign 工作区。已有 OpenDesign 客户端的用户可以直接使用自带的 Vela。Windows x64 用户也可在源码目录运行 `setup-vela.ps1`，它校验并安装官方 CLI 0.1.15 的独立可执行文件，随后调用浏览器登录。脚本不会上传你的 API Key。桌面版以外的独立安装可使用 `DESIGN_GO_VELA_PATH` 指向 Vela 可执行文件的绝对路径。
2. 打开面板，点击“刷新额度”。Vela 使用自己登录的工作区，无法仅凭推理密钥确认账号是否一致。可用工作区 ID 的末四位核对。多工作区环境可在启动 Harness 前设置 `DESIGN_GO_WORKSPACE_ID`。
3. 面板或 Design-Go 会话可见时，插件约每 30 秒读取一次最新额度，在请求结束后和窗口到期时提前刷新。同步采用轮询，网关记账、网络和第三方状态栏缓存可能带来延迟。可手动刷新。认证失败、查询失败或某个窗口未返回时不推算余额。

两个限制独立生效，不可相加。根据 [OpenDesign 订阅说明](https://open-design.ai/help/billing/)，Go 支持双窗口，部分套餐只提供 7 天窗口。[官方客户端账单契约](https://github.com/nexu-io/open-design/blob/main/specs/current/coding-plan-client-billing.md)使用 Vela 账单预检。插件在未指定工作区时通过 Vela 获取当前工作区 ID，只向面板返回其尾号与统计数据，不保存项目清单。查询失败不阻断对话。

## 模型和协议

使用 [Harness 原生提供方条目](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/packages/llm/llm-pi-ai/README.zh.md#add-a-route-from-another-composition-layer)，由宿主处理流式输出、工具调用、图片预处理、取消和凭据。插件走 OpenAI Chat Completions 协议，默认地址为 `https://amr-link.open-design.ai/v1`，无额外运行时依赖。仅接入模型推理，不管理 OpenDesign 本地设计项目，也不包含媒体生成接口。

| 系列 | 预置模型 ID | 支持的输入 |
| --- | --- | --- |
| DeepSeek | `deepseek-v4.1-flash`、`deepseek-v4.1-flash-1214` | 文字、图片 |
| DeepSeek | `deepseek-v4.1-flash-eco` | 文字 |
| Kimi | `kimi-k3.2-flash`、`kimi-k3.2-flash-eco`、`kimi-k2.7-code` | 文字、图片 |
| GLM | `glm-5.4` | 文字 |
| GLM | `glm-5.3-flash` | 文字、图片 |
| MiniMax | `minimax-m4` | 文字 |
| MiMo | `mimo-v2.6-pro` | 文字、图片 |

预置列表根据 2026-12-28 的模型目录整理。套餐、权限、模型和上下文限制可能变化。可在提供方卡片中获取可用模型或手动添加兼容的模型 ID。目录可见仅表示接口返回了这个名称，实际调用仍可能受限。不要把只支持 Anthropic Messages、Responses 或媒体协议的模型加入这条 Chat 路由。

三个 DeepSeek 预设提供 low、high、max 推理强度选项，实际可选能力以网关为准。串流连续 120 秒无数据时触发超时。限流、服务端错误、网络中断及超时由宿主重试插件处理，最多额外尝试两次。重试可能产生额外用量。

## 用量和隐私

| 命令 | 作用 |
| --- | --- |
| `/design-go` | 按模型查看调用结果、输入及缓存、输出 token 和平均耗时 |
| `/design-go reset` 或 `/design-go 清空` | 清空这次运行的全部 Design-Go 计数 |

计数在提供命令服务的宿主进程中按提供方汇总，覆盖该进程的全部会话，包括重试与辅助模型请求。一次对话可能产生多次请求。缓存已计入输入，推理 token 已计入输出。重启或卸载会清零。计数器只保留内存聚合值，不另存消息或密钥。主动查询产生的摘要会进入 Harness 的会话历史。共享宿主上的其他命令用户也可查看或清空汇总。

**这是本机统计，准确费用和剩余额度请看 OpenDesign 控制台。** 选用云模型时，Harness 会将推理所需的提示词、附件和工具结果等发往服务商。使用前请确认资料可外发。密钥由 Harness 的 `OPENDESIGN_API_KEY` 凭据引用解析。沿用同一引用的其他配置会共享这把密钥。仅在可信的官方地址使用它，切勿把密钥放进聊天、工单或代码。

## 可选的命令行诊断

在源码目录使用 Node.js 22 或 24。诊断脚本仅从进程环境读取 `DESIGN_GO_API_KEY` 或 `OPENDESIGN_API_KEY`，前者优先。它不会去读桌面版的凭据文件。若已在 Harness 内配置成功，可以跳过这一步。

```sh
node doctor.js --help
node doctor.js --model kimi-k3.2-flash
node doctor.js --json
```

上述查询只读取模型目录。只有显式加上 `--probe` 和 `--model` 才会试发一句固定的英文短消息，**可能消耗额度**。它检查是否收到正文和结束信号，不回显回答或原始错误。退出码 0 表示成功，1 表示检测失败，2 表示参数或密钥缺失。

```sh
node doctor.js --model kimi-k3.2-flash --probe
```

## 排查与卸载

| 现象 | 建议 |
| --- | --- |
| 看不到 Design-Go 或出现 locale/package.json 错误 | 核对宿主版本、插件启用状态及凭据。升级旧预览版后完整退出并重启桌面应用。未配置密钥时模型选择器可能为空 |
| 401 / 403 | 检查 OpenDesign 密钥是否有效、工作区是否正确、模型权限是否开通 |
| 402 / 429 | 检查套餐额度、重置时间和并发限制。避免反复试发 |
| 能查目录但对话失败 | 检查协议和模型权限。先用纯文本新会话，按需运行流式诊断 |
| 旧会话仍报找不到提供方 | 在该会话重新选择 Design-Go 模型。默认模型仅影响新会话 |
| 额度为空 | 检查 Vela 是否已登录、工作区与订阅是否匹配。用量数据由已认证的本机宿主提供，非所有者连接不能读取此面板接口 |
| 调用工具后参数错误 | 记录宿主版本、模型 ID 和脱敏后的错误类型。可参考[并行工具索引兼容性讨论](https://github.com/deepseek-ai/deepseek-harness/discussions/13983) |

卸载前先将默认模型切换到其他可用提供方。桌面版在插件管理中卸载 Design-Go。Web 版运行 `dsh plugin --profile web remove dsh-design-go`。本插件不会主动删除共享凭据。独立安装的 Vela 保留在用户本地应用目录下的 `Design-Go/bin`，如不再使用，可先运行该工具的 `logout` 再移除可执行文件。

## 开发和维护

- `npm test` 运行内置测试，覆盖清单、凭据隔离、错误分类、流解析、命令计数和取消。无需安装依赖。
- `npm run smoke` 需要 `dsh` 命令，可通过 `DSH_BIN` 指定 CLI 绝对路径。使用独立临时目录和回环 HTTP 服务，验证安装、模拟流式工具调用、文件读取、结果回传和卸载。不会访问真实模型。
- `npm pack` 生成安装包。发布时更新版本、安装示例和更新记录，运行测试，核对 `npm pack --dry-run`，再用对应的版本标签创建 Release。
- 模型预设位于 [cordis.patch.yml](cordis.patch.yml)，诊断与统计分别位于 [doctor.js](doctor.js) 和 [usage.js](usage.js)。修改预设后请同步文档与测试。
- 反馈时只需提供版本、模型 ID、错误码和最短复现步骤。请勿附上密钥、完整请求、原始会话或个人配置。

本项目独立维护。参考 [DeepSeek Harness 插件打包规范](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/user/develop/basic/publish.zh.md) 和 [OpenDesign Router 文档](https://router.open-design.ai/docs/quickstart/)。
