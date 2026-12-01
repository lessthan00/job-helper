# Round 15 · 省份条件登录探测修复

日期：2026-12-01
版本：0.5.5

## 背景

上一实例退出原因是 `all-windows-closed`（两个窗口都被关闭），不是崩溃。但退出前日志暴露了一个真问题：

```
列表接口体检失败 state=city_invalid code=CITY_NOT_FOUND
message=未找到城市“四川省”的 BOSS 城市码
```

## 原因

监控条件是 `scope=province, city=四川省`。`AutoPilot._maybeProbe()` 在 37 后探测登录态时，直接拿 `query.city` 去查城市码；省名不是城市，`resolveCity` 失败，探测永远失败，自动采集永远无法恢复。

## 修复

`_maybeProbe()` 改为：

- 省份条件 → 取 `citiesOfProvince(province)[0]`（如成都）；
- 城市条件 → 用城市名；
- 都没有 → 北京兜底。

## 验证

- 新增测试：省份条件探测时 `session.check` 收到“成都”而不是“四川省”，探测成功后 attention 清除；
- 全量测试通过；
- 版本 0.5.5：安装包 16,984,891 bytes，SHA256 `6f4306d0fd971ffb33d43abae34fb60a883511913e48185918bf806527df4cd4`。

## 备注

- 若所有窗口都关闭，应用会正常退出（`all-windows-closed`）；想常驻就不要关控制台窗口。
