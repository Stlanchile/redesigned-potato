package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 审计日志接口。
 */
@RestController
@RequestMapping("/api/v1/audit-logs")
public class AuditLogController {

    /**
     * 分页查询审计日志,支持按操作人、动作与时间区间过滤。
     *
     * TODO 真实实现:查询 audit_log 表,operator/action 过滤、
     * start/end 限定操作时间,按时间倒序返回 PageData&lt;AuditLogVO&gt;。
     */
    @GetMapping
    public Result<PageData<Object>> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String operator,
            @RequestParam(required = false) String action,
            @RequestParam(required = false) String start,
            @RequestParam(required = false) String end) {
        return Result.ok(PageData.empty());
    }
}
