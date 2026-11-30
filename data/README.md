# 城市码表

`city_codes.json` 是“中文城市名 → BOSS 直聘 9 位城市码”的映射，共 374 个城市。

来源：`eatmoreduck/boss-zhipin-scraper` 的公开城市码表（MIT License），仅用于本地城市解析。

使用方式：

- 用户输入中文城市名，`src/boss_api.js` 查表得到城市码；
- 也接受用户直接输入 9 位城市码；
- 查不到时明确报错，不静默返回 0 条结果。

如果 BOSS 调整城市码，Round 2 会增加“从页面接口刷新城市码”的可选能力；当前版本保持离线可用。
