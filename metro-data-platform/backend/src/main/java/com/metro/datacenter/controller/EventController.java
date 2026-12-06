package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 历史事件流接口(agent_memory_event 历史事件统一出口)。
 */
@RestController
@RequestMapping("/api/v1/events")
public class EventController {

    /**
     * 分页查询历史事件,支持按类型、来源与时间区间过滤。
     *
     * TODO 真实实现:查询 agent_memory_event 表,type/source 精确过滤、
     * start/end 限定事件时间,按时间倒序返回 PageData&lt;AgentMemoryEventVO&gt;。
     */
    @GetMapping
    public Result<PageData<Object>> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) String source,
            @RequestParam(required = false) String start,
            @RequestParam(required = false) String end) {
        return Result.ok(PageData.empty());
    }

    /**
     * 事件类型枚举。
     */
    @GetMapping("/types")
    public Result<List<String>> types() {
        return Result.ok(List.of("telemetry", "media", "defect", "agent", "task"));
    }
}
