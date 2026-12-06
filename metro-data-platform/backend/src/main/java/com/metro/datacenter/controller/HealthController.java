package com.metro.datacenter.controller;

import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 健康检查接口(骨架阶段真实实现)。
 */
@RestController
@RequestMapping("/api/v1")
public class HealthController {

    @GetMapping("/health")
    public Result<Map<String, String>> health() {
        Map<String, String> data = new LinkedHashMap<>();
        data.put("status", "up");
        data.put("version", "0.1.0-skeleton");
        return Result.ok(data);
    }
}
