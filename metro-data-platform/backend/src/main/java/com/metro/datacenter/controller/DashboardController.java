package com.metro.datacenter.controller;

import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 数据中台总览面板接口。
 */
@RestController
@RequestMapping("/api/v1/dashboard")
public class DashboardController {

    /**
     * 总览统计。
     *
     * TODO 真实实现:统计数据源数量、今日事件数、媒体证据数、缺陷数与设备档案数,
     * 数据来源为 PostgreSQL 业务表(device / media_asset / defect 等)。
     */
    @GetMapping("/summary")
    public Result<Map<String, Long>> summary() {
        Map<String, Long> data = new LinkedHashMap<>();
        data.put("sourceCount", 0L);
        data.put("todayEvents", 0L);
        data.put("mediaCount", 0L);
        data.put("defectCount", 0L);
        data.put("deviceCount", 0L);
        return Result.ok(data);
    }
}
