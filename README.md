# Design-Go

在 **DeepSeek Harness** 的模型选择器里直接使用 **OpenDesign Router**。用现有的 OpenDesign API Key 即可，无需启动 OpenDesign 桌面端、登录 Vela 或另开本地代理。

[安装包](https://github.com/myhoti/Design-Go/releases/latest) · [申请或管理 API Key](https://open-design.ai/cloud/api-keys) · [接口说明](https://router.open-design.ai/docs/text-models/) · [更新记录](CHANGELOG.md) · [反馈问题](https://github.com/myhoti/Design-Go/issues)

## 安装和第一次对话

适用于带原生 pi-ai 提供方条目的 DeepSeek Harness 0.4 系列。已在 Windows 版 **0.4.0-rc.1** 验证。插件包名为 `dsh-design-go`，提供方 ID 为 `design-go`。

1. 在桌面版打开 **插件 → 添加插件**。粘贴下面这一行并安装。也可以下载 Release 中的 `.tgz`，粘贴文件的完整本地路径。若应用要求重启，先保存进行中的工作。
2. 打开 **设置 → 模型 → Design-Go**。如果还没有保存凭据，填入 OpenDesign API Key 并保存，仅填密钥本身。已有同名凭据时先直接使用。
3. 新建会话，在模型选择器中选 **Design-Go → Kimi K3.2 Flash** 或套餐支持的其他模型。发送一句简单的测试消息，例如“只回复 OK”。正常对话会使用 OpenDesign 额度。
4. 输入 `/design-go` 查看用量。要固定新会话使用的模型，在 Harness 内将它设为默认。

```text
github:myhoti/Design-Go#v0.1.0
```

Web 版可用 CLI 安装，桌面版请使用应用内插件管理器。

```sh
dsh plugin --profile web add github:myhoti/Design-Go#v0.1.0
dsh --profile web
```

**从其他插件迁移**　Design-Go 不依赖旧插件，不读取旧插件的日志、登录会话或账号池。若新会话仍指向已删除的提供方，需要重新选择 Design-Go 下的模型并设为默认。旧会话可单独切换。安装包自身不会改写默认模型或其他提供方列表。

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
| 看不到 Design-Go | 核对宿主版本、插件启用状态及凭据，按应用提示重启。未配置密钥时模型选择器可能为空 |
| 401 / 403 | 检查 OpenDesign 密钥是否有效、工作区是否正确、模型权限是否开通 |
| 402 / 429 | 检查套餐额度、重置时间和并发限制。避免反复试发 |
| 能查目录但对话失败 | 检查协议和模型权限。先用纯文本新会话，按需运行流式诊断 |
| 旧会话仍报找不到提供方 | 在该会话重新选择 Design-Go 模型。默认模型仅影响新会话 |
| 调用工具后参数错误 | 记录宿主版本、模型 ID 和脱敏后的错误类型。可参考[并行工具索引兼容性讨论](https://github.com/deepseek-ai/deepseek-harness/discussions/13983) |

卸载前先将默认模型切换到其他可用提供方。桌面版在插件管理中卸载 Design-Go。Web 版运行 `dsh plugin --profile web remove dsh-design-go`。本插件不会主动删除共享凭据。

## 开发和维护

- `npm test` 运行内置测试，覆盖清单、凭据隔离、错误分类、流解析、命令计数和取消。无需安装依赖。
- `npm run smoke` 需要 `dsh` 命令，可通过 `DSH_BIN` 指定 CLI 绝对路径。使用独立临时目录和回环 HTTP 服务，验证安装、模拟流式工具调用、文件读取、结果回传和卸载。不会访问真实模型。
- `npm pack` 生成安装包。发布时更新版本、安装示例和更新记录，运行测试，核对 `npm pack --dry-run`，再用对应的版本标签创建 Release。
- 模型预设位于 [cordis.patch.yml](cordis.patch.yml)，诊断与统计分别位于 [doctor.js](doctor.js) 和 [usage.js](usage.js)。修改预设后请同步文档与测试。
- 反馈时只需提供版本、模型 ID、错误码和最短复现步骤。请勿附上密钥、完整请求、原始会话或个人配置。

本项目独立维护。参考 [DeepSeek Harness 插件打包规范](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/user/develop/basic/publish.zh.md) 和 [OpenDesign Router 文档](https://router.open-design.ai/docs/quickstart/)。
