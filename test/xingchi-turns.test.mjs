// test/xingchi-turns.test.mjs — 星驰轮数引擎测试。
// 覆盖：到阈值才压 / 保留最近轮次 / 工具调用与结果成对保留 / 卡片保留工具名与失败诊断 /
//       只对星驰渠道生效 / 低于阈值不动 / 畸形输入不抛（fail-open）/ responses 形状。

import { apply, configSchema, id, lossy, defaultOn, stackPriority } from "../engines/xingchi-turns.js"
import { check } from "./helpers.mjs"

export const name = "xingchi-turns"

export async function run() {

  const ctx = (model = "bzd/gpt-6.1-sol") => ({ protocol: "chat", model, state: {}, options: {} })

  function chat(pairs) {
    const messages = [{ role: "system", content: "sys" }]
    for (const [u, a] of pairs) messages.push({ role: "user", content: u }, { role: "assistant", content: a })
    return { model: "bzd/gpt-6.1-sol", messages }
  }

  const noteOf = (body) => body.messages.find((m) => typeof m.content === "string" && m.content.startsWith("【历史已压缩"))

  const baseCfg = { turns: 100, replies: 3, keep: 2, keepReplies: 10, maxItems: 120, digest: 1600, scope: "xingchi" }

  // responses 用例只有 2 次回复，阈值单独给

  // ── 元数据 ──────────────────────────────────────────────────────────────
  check("元数据：id / lossy / 默认关 / 优先级最先", id === "xingchi-turns" && lossy === true && defaultOn === false && stackPriority === 1)
  check("schema：字段都有默认值", configSchema.every((f) => f.defaultValue !== undefined))

  // ── 触发 ────────────────────────────────────────────────────────────────
  {
    const body = chat([["t1", "a1"], ["t2", "a2"], ["t3", "a3"], ["t4", "a4"], ["t5", "a5"]])
    const before = body.messages.length
    const changed = apply(body, ctx(), baseCfg)
    check("到阈值会压缩", changed === true && body.messages.length < before)
    const note = noteOf(body)
    check("卡片写明折叠轮数", /更早的 3 轮/.test(note?.content || ""), note?.content?.slice(0, 40))
    check("最近两轮原文保留", body.messages.some((m) => m.content === "t4") && body.messages.some((m) => m.content === "t5"))
    check("最早的轮次被折叠", !body.messages.some((m) => m.content === "t1"))
  }

  {
    const body = chat([["t1", "a1"], ["t2", "a2"]])
    const snapshot = JSON.stringify(body)
    const changed = apply(body, ctx(), { ...baseCfg, replies: 5, turns: 100 })
    check("低于阈值不动", changed === false && JSON.stringify(body) === snapshot)
  }

  // ── 工具链完整 ──────────────────────────────────────────────────────────
  {
    const body = {
      model: "bzd/gpt-6.1-sol",
      messages: [
        { role: "system", content: "sys" },
        { role: "user", content: "读 a.js" },
        { role: "assistant", tool_calls: [{ id: "c1", type: "function", function: { name: "Read", arguments: '{"path":"src/a.js"}' } }] },
        { role: "tool", tool_call_id: "c1", content: "export const a = 1" },
        { role: "assistant", content: "读到了" },
        { role: "user", content: "跑测试" },
        { role: "assistant", tool_calls: [{ id: "c2", type: "function", function: { name: "Bash", arguments: '{"command":"npm test"}' } }] },
        { role: "tool", tool_call_id: "c2", content: "FAIL\n  Expected: 2\n  Received: 1\n[exit code: 1]" },
        { role: "assistant", content: "挂了" },
        { role: "user", content: "再改改" },
        { role: "assistant", content: "ok" },
      ],
    }
    apply(body, ctx(), { ...baseCfg, replies: 3, keep: 1 })
    const note = noteOf(body)
    check("卡片留下工具名与路径", /工具 Read · src\/a\.js/.test(note?.content || ""))
    check("卡片留下命令", /工具 Bash · npm test/.test(note?.content || ""))
    check("失败结果保留诊断", /Expected: 2/.test(note?.content || "") && /❌ 失败/.test(note?.content || ""))
    check("卡片声明不是新指令", /不是新指令，也不是你的授权/.test(note?.content || ""))

    // 成对性：留下的 tool 消息必须都有对应的 assistant tool_call
    const ids = new Set()
    for (const m of body.messages) {
      if (m.role === "assistant" && Array.isArray(m.tool_calls)) for (const c of m.tool_calls) ids.add(c.id)
    }
    const orphans = body.messages.filter((m) => m.role === "tool" && !ids.has(m.tool_call_id))
    check("没有孤立的工具结果", orphans.length === 0, orphans.map((m) => m.tool_call_id).join(","))
  }

  // ── 渠道范围 ────────────────────────────────────────────────────────────
  {
    const body = chat([["t1", "a1"], ["t2", "a2"], ["t3", "a3"], ["t4", "a4"]])
    const snapshot = JSON.stringify(body)
    const changed = apply(body, ctx("openai/gpt-5"), baseCfg)
    check("非星驰渠道不动", changed === false && JSON.stringify(body) === snapshot)

    const all = chat([["t1", "a1"], ["t2", "a2"], ["t3", "a3"], ["t4", "a4"]])
    const changedAll = apply(all, ctx("openai/gpt-5"), { ...baseCfg, scope: "all" })
    check("scope=all 时其它模型也处理", changedAll === true)
  }

  // ── responses 形状 ──────────────────────────────────────────────────────
  {
    const body = {
      model: "bzd/gpt-6.1-sol",
      input: [
        { role: "user", content: "a" },
        { role: "assistant", content: "b" },
        { role: "user", content: "c" },
        { role: "assistant", content: "d" },
      ],
    }
    const changed = apply(body, { protocol: "responses", model: "bzd/gpt-6.1-sol", state: {} }, { ...baseCfg, replies: 2, keep: 1 })
    const note = body.input.find((it) => Array.isArray(it.content) && it.content.some((c) => typeof c.text === "string" && c.text.startsWith("【历史已压缩")))
    check("responses 形状可压缩", changed === true && !!note)
  }

  // ── fail-open ───────────────────────────────────────────────────────────
  {
    const broken = { model: "bzd/x", messages: [null, 1, "x"] }
    let threw = false
    let changed = null
    try {
      changed = apply(broken, ctx(), baseCfg)
    } catch {
      threw = true
    }
    check("畸形输入不抛异常且不改动", threw === false && changed === false)

    const noBody = apply(null, ctx(), baseCfg)
    check("空 body 直接返回 false", noBody === false)
  }
}
