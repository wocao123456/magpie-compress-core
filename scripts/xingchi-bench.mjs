// 星驰轮数策略的实测脚本：压缩后到底丢了多少上下文、前缀缓存断在哪。
//
// 用法：node scripts/xingchi-bench.mjs [轮数]
// 输出：规模、压缩前后条目/字节、卡片样例、保留轮次逐字节校验、前缀缓存断裂点。

import { apply } from "../engines/xingchi-turns.js"

const TURNS = Number(process.argv[2] || 120)

function toolCall(id, name, args) {
  return { role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] }
}
function toolResult(id, text) {
  return { role: "tool", tool_call_id: id, content: text }
}

// 造一段有工具往返的对话：每轮 1 个用户 + 1 次读取 + 1 次命令 + 1 句总结
const messages = [{ role: "system", content: "你是助手，回答要简短。" }]
for (let i = 1; i <= TURNS; i++) {
  messages.push({ role: "user", content: `第 ${i} 轮：看一下 src/mod${i}.js 然后跑测试` })
  messages.push(toolCall(`r${i}`, "Read", { path: `src/mod${i}.js` }))
  messages.push(toolResult(`r${i}`, `export function mod${i}() {\n  return ${i}\n}\n` + "// 填充".repeat(30)))
  messages.push(toolCall(`b${i}`, "Bash", { command: `npm test -- mod${i}` }))
  messages.push(toolResult(`b${i}`, i % 7 === 0
    ? `FAIL src/mod${i}.test.js\n  Expected: ${i}\n  Received: 0\nTests: 1 failed\n[exit code: 1]`
    : `PASS src/mod${i}.test.js\nTests: 1 passed\n[exit code: 0]`))
  messages.push({ role: "assistant", content: `第 ${i} 轮完成` })
}

const body = { model: "bzd/gpt-6.1-sol", messages }
const ctx = { protocol: "chat", model: "bzd/gpt-6.1-sol", state: {}, options: {} }
const cfg = { turns: 100, replies: 100, keep: 12, keepReplies: 35, maxItems: 120, digest: 1600, scope: "xingchi" }

const before = JSON.parse(JSON.stringify(body))
const beforeJson = JSON.stringify(before)
const beforeCount = messages.length
const changed = apply(body, ctx, cfg)
const afterJson = JSON.stringify(body)
const afterCount = body.messages.length

const card = body.messages.find((m) => typeof m.content === "string" && m.content.startsWith("【历史已压缩"))
const kept = body.messages.slice(body.messages.indexOf(card) + 1)

// 保留的尾部必须与压缩前逐字节一致
const tailBefore = before.messages.slice(before.messages.length - kept.length)
const tailIdentical = JSON.stringify(tailBefore) === JSON.stringify(kept)

// 前缀缓存：找第一处不同
let firstDiff = -1
const a = before.messages, b = body.messages
for (let i = 0; i < Math.max(a.length, b.length); i++) {
  if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) { firstDiff = i; break }
}

const bytes = (s) => Buffer.byteLength(s, "utf8")
const pct = (x, y) => ((1 - y / x) * 100).toFixed(1)

console.log("=== 规模 ===")
console.log(`输入：${TURNS} 轮 / ${beforeCount} 条消息 / ${bytes(beforeJson)} 字节`)
console.log(`输出：${afterCount} 条消息 / ${bytes(afterJson)} 字节`)
console.log(`是否触发：${changed}`)
console.log(`体积变化：-${pct(bytes(beforeJson), bytes(afterJson))}%`)

console.log("\n=== 上下文 ===")
console.log(`保留最近 ${kept.length} 条消息，与原文逐字节一致：${tailIdentical}`)
console.log(`被折叠：${beforeCount - afterCount - 1} 条消息（含工具调用与结果）`)
const foldedCalls = before.messages.filter((m) => Array.isArray(m.tool_calls)).length -
  body.messages.filter((m) => Array.isArray(m.tool_calls)).length
console.log(`被折叠的工具调用：${foldedCalls} 次`)

console.log("\n=== 卡片（模型实际读到的）===")
const text = card?.content || ""
console.log(text.slice(0, 1200))
console.log(`\n卡片长度：${text.length} 字`)

console.log("\n=== 前缀缓存 ===")
console.log(`第一条不同的消息位置：第 ${firstDiff} 条（0 基）`)
console.log(`断点前可复用前缀：${firstDiff} 条 / ${bytes(JSON.stringify(a.slice(0, firstDiff)))} 字节`)
console.log(`压缩后整包：${bytes(afterJson)} 字节 —— 这一次请求要按未命中重新计费`)
console.log("之后每次请求都是纯追加，前缀可以继续命中，直到下一次压缩。")

const gap = cfg.replies - cfg.keepReplies
console.log(`\n下次触发：约再涨 ${gap} 次模型回复`)
