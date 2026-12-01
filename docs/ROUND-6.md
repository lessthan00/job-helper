# Round 6 · 详情续跑（跳过已补全）

日期：2026-12-01

## 问题

Round 3 的真实联调里，详情第 1 条成功、第 2 条返回 `code=37` 后按规则停止。用户重新登录再点“补全选中详情”时，原来的实现会把第 1 条已经成功的职位再请求一遍：既浪费 500 次额度，也增加再次触发风控的概率。

## 改动

| 位置 | 改动 |
|---|---|
| `src/collector_detail.js` | `run({ jobIds, force })`；默认过滤 `detail_fetched=1` 或 `unavailable=1`，`force=true` 才重抓；新增 `run.skipped` |
| `src/app.js` | `/api/detail/start` 透传 `body.force` |
| `ui/` | 按钮改为“补全未完成详情”；副标题显示“已跳过 N 条已有详情” |
| `test/collector_detail.test.js` | 覆盖默认跳过（0 次请求）与 `force=true` 重抓（1 次请求） |

## 行为

1. 勾选 10 条，其中 3 条已有详情 → 只请求 7 条，`skipped=3`；
2. 全部已补全时直接 `completed`，不发请求，提示“选中的 N 条都已有详情，已跳过”；
3. `code=37` 停止后，重新登录再次触发，只会继续剩余未完成项；
4. 需要刷新某条 JD 时传 `force: true`（后续可在 UI 加“强制重抓”开关）。

## 验证

```text
npm test
tests 31 / pass 30 / fail 0 / skipped 1
```

新增用例：
- 默认跳过：`state=completed`、`total=0`、`skipped=1`、请求 0 次；
- `force=true`：`succeeded=1`、请求 1 次。

## 遗留

- UI 暂未提供“强制重抓”入口；需要时用 API `POST /api/detail/start { jobIds, force: true }`。
- 真实登录下“37 停止 → 重登 → 续跑”的完整链路仍需用户在真实会话中复验。
