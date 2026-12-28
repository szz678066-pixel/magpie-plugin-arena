import { openIsolatedWindow } from "./chrome-login.mjs"

const PROVIDER = "arena"
// @ai-sdk/anthropic 会向 `${baseURL}/messages` 发请求，因此这里给 /v1，
// 最终请求 POST https://api.arena.ai/v1/messages（官方 Anthropic 兼容端点）。
const API_BASE = "https://api.arena.ai"
const API_V1 = API_BASE + "/v1"
const KEYS_URL = "https://platform.arena.ai/dashboard/keys"
const CONSOLE_URL = "https://platform.arena.ai/dashboard/keys"

// arena 无固定公开模型清单（workspace 决定），静态表给 4 个常见 Claude 档，登录后 /v1/models 能拉到就覆盖
const DEFAULT_MODELS = {
  "claude-sonnet-4-6": { name: "Claude Sonnet 4.6", context: 200000, output: 64000, tools: true, image: true, reasoning: true },
  "claude-opus-5-5": { name: "Claude Opus 5.5", context: 200000, output: 64000, tools: true, image: true, reasoning: true },
  "claude-haiku-5-5": { name: "Claude Haiku 5.5", context: 200000, output: 64000, tools: true, image: true, reasoning: false },
  "claude-fable-5-2": { name: "Claude Fable 5.2", context: 200000, output: 64000, tools: true, image: true, reasoning: true },
}

async function listModels(key) {
  const res = await fetch(API_V1 + "/models", {
    headers: { "x-api-key": key, Authorization: "Bearer " + key, Accept: "application/json" },
    signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  if (!res?.ok) return null
  const body = await res.json().catch(() => null)
  const ids = (body?.data ?? body?.models ?? []).map((m) => m?.id ?? m?.model).filter(Boolean)
  return ids.length ? ids : null
}

function makeModelEntry(base, id, meta, apiBase) {
  return {
    ...base,
    id,
    name: meta?.name ?? id,
    limit: { context: meta?.context ?? 200000, output: meta?.output ?? 64000 },
    api: { ...(base.api ?? {}), url: apiBase, npm: "@ai-sdk/anthropic", id },
    capabilities: {
      reasoning: meta?.reasoning ?? true,
      toolcall: meta?.tools ?? true,
      attachment: meta?.image ?? true,
      input: meta?.image === false ? { text: true } : { text: true, image: true },
      output: { text: true },
    },
  }
}

// magpie 宿主的 config 归一化（fromModelsDev/info）读取顶层
// reasoning/attachment/tool_call/modalities，不读 capabilities。
function configModels() {
  const out = {}
  for (const [id, m] of Object.entries(DEFAULT_MODELS)) {
    out[id] = {
      name: m.name,
      limit: { context: m.context, output: m.output },
      reasoning: m.reasoning === true,
      attachment: m.image === true,
      tool_call: m.tools !== false,
      modalities: { input: m.image === true ? ["text", "image"] : ["text"], output: ["text"] },
    }
  }
  return out
}

export const ArenaAuthPlugin = async ({ client }) => {
  return {
    config(cfg) {
      cfg.provider ??= {}
      cfg.provider[PROVIDER] ??= {
        name: "Arena.ai",
        npm: "@ai-sdk/anthropic",
        api: API_V1,
        models: configModels(),
      }
    },

    auth: {
      provider: PROVIDER,
      keysUrl: KEYS_URL,
      methods: [
        {
          type: "oauth",
          label: "浏览器登录 Arena.ai（独立 Chrome 窗口，粘贴 API Key）",
          async authorize() {
            // 登录一开始就开独立 Chrome 窗口，用户在里面登录后创建 Key 并粘贴回来
            let opened = false
            let openErr = ""
            try {
              await openIsolatedWindow(CONSOLE_URL, { title: "Arena.ai 登录 — Dashboard → Keys 创建 API Key" })
              opened = true
            } catch (err) {
              openErr = err?.message ?? String(err)
            }
            return {
              url: CONSOLE_URL,
              instructions: opened
                ? "在已打开的独立 Chrome 窗口中登录 Arena，进入 Dashboard → Keys 创建 API Key（只显示一次），把 Key 粘贴到这里"
                : "自动打开浏览器失败（" + openErr + "）。请手动打开 " + CONSOLE_URL + " 登录并创建 API Key，粘贴到这里",
              method: "code",
              opened,
              async callback(code) {
                const key = String(code ?? "").trim()
                if (!key) return { type: "failed", error: "缺少 API Key（在 platform.arena.ai/dashboard/keys 创建，只能复制一次）" }
                // arena /v1/models 可能 404（部分 workspace 不开）；
                // Cloudflare 挑战（text/html 403）不代表 key 无效，不能硬失败
                let res
                try {
                  res = await fetch(API_V1 + "/models", {
                    headers: { "x-api-key": key, Authorization: "Bearer " + key },
                    signal: AbortSignal.timeout(10000),
                  })
                } catch {
                  return { type: "success", key } // 网络不可达时不过度拦截，交给推理期报错
                }
                const ct = res.headers.get("content-type") ?? ""
                const cfChallenge = res.status === 403 && ct.includes("text/html")
                if (!cfChallenge && (res.status === 401 || res.status === 403)) {
                  const bodyText = await res.text().catch(() => "")
                  let reason = ""
                  try { reason = JSON.parse(bodyText)?.error?.message ?? "" } catch {}
                  return { type: "failed", error: "Key 校验失败（HTTP " + res.status + (reason ? "，" + reason : "") + "），请确认 Key 有效且工作区允许访问" }
                }
                return { type: "success", key }
              },
            }
          },
        },
      ],

      async usage(getAuth) {
        try {
          const auth = await getAuth()
          if (!auth?.key) return { windows: [] }
          // arena 无公开用量端点；保底返回空 windows（不伪造数字）
          return { plan: "Arena", windows: [] }
        } catch (err) {
          return { error: "Arena 用量查询失败：" + (err?.message ?? String(err)), windows: [] }
        }
      },

      async loader(getAuth) {
        const auth = await getAuth()
        if (!auth?.key) return undefined
        return {
          baseURL: API_V1,
          async fetch(requestInput, init) {
            // init 没带 headers 时（宿主直接传 Request），要从 Request 里继承，否则只剩鉴权头
            const headers = new Headers(init?.headers ?? (requestInput instanceof Request ? requestInput.headers : undefined))
            // Anthropic 原生：x-api-key 与 Authorization Bearer 等价，双带保底
            if (!headers.has("x-api-key")) headers.set("x-api-key", auth.key)
            if (!headers.has("authorization")) headers.set("authorization", "Bearer " + auth.key)
            return fetch(requestInput, { ...init, headers })
          },
        }
      },
    },

    provider: {
      id: PROVIDER,
      async models(provider, { auth } = {}) {
        const base = Object.values(provider?.models ?? {})[0] ?? {}
        const fallback = () => {
          const out = {}
          for (const [id, m] of Object.entries(DEFAULT_MODELS)) out[id] = makeModelEntry(base, id, m, API_V1)
          return out
        }
        if (!auth?.key) return fallback()
        const ids = await listModels(auth.key)
        if (!ids) return fallback()
        const out = {}
        for (const id of ids) {
          out[id] = makeModelEntry(base, id, DEFAULT_MODELS[id], API_V1)
        }
        return out
      },
    },
  }
}

export const _internal = { listModels, DEFAULT_MODELS, makeModelEntry }
