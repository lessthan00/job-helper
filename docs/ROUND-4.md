# Round 4 验收记录

日期：2026-12-01
环境：Windows 11 x64，Node v24.16.0

## 目标

- 按城市导出完整 JSON；
- 单文件软上限 80MB、硬上限 100MB；
- 超过软上限拆分为 `城市_001.json`、`城市_002.json`；
- 每个拆分文件独立含 `export_meta`；
- 增量模式只导出上次导出之后新出现的职位。

## 实现

| 文件 | 作用 |
|---|---|
| `src/export.js` | 查询、组装、分块、写文件、更新 `last_export_at` |
| `src/app.js` | `/api/export`、选择目录、打开目录 |
| `src/ui_server.js` | 导出路由 |
| `ui/` | 阶段三导出卡、文件列表 |

## JSON 结构

```json
{
  "export_meta": {
    "city": "上海",
    "exported_at": "2026-12-01T10:58:57+08:00",
    "query_condition": {
      "city": "上海",
      "keyword": "",
      "company": "",
      "salary": "",
      "experience": "",
      "degree": ""
    },
    "mode": "all",
    "last_export_at_before": null,
    "total_count": 3,
    "part": 1,
    "parts": 1,
    "filtered_total": 3
  },
  "jobs": [
    {
      "job_id": "sample-1",
      "job_name": "Python 后端开发工程师",
      "company_name": "示例科技有限公司",
      "salary": "25-40K·14薪",
      "city": "上海",
      "experience_required": "3-5年",
      "degree_required": "本科",
      "description": "岗位职责：...",
      "welfare": ["五险一金", "年终奖"],
      "company_size": "100-499人",
      "boss_active_status": "今日活跃",
      "boss_name": "王女士",
      "boss_title": "HRBP",
      "source_url": "https://www.zhipin.com/job_detail/sample-1.html",
      "first_seen_at": "2026-12-01T00:24:59+08:00",
      "detail_fetched": true,
      "detail_fetched_at": "2026-12-01T10:56:36+08:00",
      "unavailable": false
    }
  ]
}
```

## 拆分算法

- 以紧凑 JSON 字节数估算；
- 每个分块预留 `export_meta` 头；
- 当前块加入下一条会超过 `splitAtBytes`（默认 80MB）时，先写当前块；
- 单条职位本身超过 `hardLimitBytes`（默认 100MB）时抛 `EXPORT_JOB_TOO_LARGE`；
- 文件名 `城市_001.json`，每个文件有 `part/parts/total_count`。

## 增量

`app_meta.last_export_at` 在成功导出后写入。`mode=incremental` 时查询：

```sql
first_seen_at > last_export_at
```

没有上次导出记录时等同于全量。

## 测试

```text
npm test
tests 30 / pass 29 / fail 0 / skipped 1
```

新增：

- 按城市导出 + 小阈值拆分 + meta 校验；
- 增量导出：第一次 2 条，第二次 0 条，新增 1 条后第三次 1 条；
- 每个文件 `total_count = jobs.length`，`parts` 一致。

## 实测

UI 导出上海 3 条演示数据：

```text
上海 · 全部 · 3 条 · 1 个文件
...\exports\20261201-025857\上海_001.json
```

文件内容已人工检查：JD、福利、公司规模、招聘者昵称/头衔、来源 URL 均存在。

![按城市导出](assets/round4-export.png)
