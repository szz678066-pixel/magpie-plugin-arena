# magpie-plugin-arena

[magpie](https://usemagpie.ai) 插件：接入 **Arena**（platform.arena.ai）免费额度，Anthropic 原生协议。

## 功能

- **登录方式**：打开独立的一次性 Chrome 窗口前往 [platform.arena.ai/dashboard/keys](https://platform.arena.ai/dashboard/keys)，注册/登录后复制 API key 粘贴回来即可（$50 注册赠金）。
- **协议**：`@ai-sdk/anthropic`，Base URL `https://api.arena.ai/v1`（请求 `/v1/messages`）。
- **内置模型**：4 个 claude 档位（context 200k / output 64k），登录后自动拉取账户实际可用模型列表。
- **用量窗口**：Arena 无公开用量接口，额度以 keys 页面显示为准。

## 安装

```bash
# 方式一：magpie 内 插件 → 发现 → 非官方插件 · GitHub 搜索安装
# 方式二：命令行
magpie plugin add github:szz678066-pixel/magpie-plugin-arena
```

## 特性

- 每次登录都会打开**全新的临时 profile 独立 Chrome 窗口**（不影响日常浏览器，用完自动清理）。
- Cloudflare 挑战页（403 HTML）不会误判为 key 无效。
- 仅在本地存储 key，无任何遥测。

## License

MIT
