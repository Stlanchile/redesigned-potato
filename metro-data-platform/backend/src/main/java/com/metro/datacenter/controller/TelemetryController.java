package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 遥测时序数据接口(机器人位姿 / 电池 / 温度 / 信号)。
 */
@RestController
@RequestMapping("/api/v1/telemetry")
public class TelemetryController {

    /**
     * 按设备与指标查询遥测时序,支持时间区间与条数限制。
     *
     * TODO 真实实现:从 TDengine 查询 telemetry 超级表,
     * 按 deviceId/metric 过滤、start/end 限定时间窗,limit 截断,
     * 返回 PageData&lt;TelemetryPointVO&gt;(点位含 ts 与 value)。
     */
    @GetMapping("/query")
    public Result<PageData<Object>> query(
            @RequestParam(required = false) String deviceId,
            @RequestParam(required = false) String metric,
            @RequestParam(required = false) String start,
            @RequestParam(required = false) String end,
            @RequestParam(defaultValue = "100") int limit) {
        return Result.ok(PageData.empty());
    }

    /**
     * 查询指定设备各指标的最新值。
     *
     * TODO 真实实现:对 telemetry 表按 deviceId 分组取各 metric 的
     * last_row,返回 data:{list:[{metric, value, ts}, ...]}。
     */
    @GetMapping("/latest")
    public Result<Map<String, Object>> latest(@RequestParam(required = false) String deviceId) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("list", List.of());
        return Result.ok(data);
    }

    /**
     * 遥测指标枚举。
     */
    @GetMapping("/metrics")
    public Result<List<String>> metrics() {
        return Result.ok(List.of("pose", "battery", "temperature", "signal"));
    }
}
