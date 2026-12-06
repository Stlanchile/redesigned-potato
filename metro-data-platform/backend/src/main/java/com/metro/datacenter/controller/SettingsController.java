package com.metro.datacenter.controller;

import com.metro.datacenter.common.Result;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 系统设置接口(外部依赖连接参数)。
 */
@RestController
@RequestMapping("/api/v1/settings")
public class SettingsController {

    /**
     * 读取系统设置。
     *
     * TODO 真实实现:从系统配置表读取 PostgreSQL / TDengine / MinIO /
     * Milvus / MQTT 连接参数(敏感字段脱敏),返回完整配置对象。
     */
    @GetMapping
    public Result<Map<String, Map<String, Object>>> getSettings() {
        Map<String, Map<String, Object>> data = new LinkedHashMap<>();
        data.put("postgres", new LinkedHashMap<>());
        data.put("tdengine", new LinkedHashMap<>());
        data.put("minio", new LinkedHashMap<>());
        data.put("milvus", new LinkedHashMap<>());
        data.put("mqtt", new LinkedHashMap<>());
        return Result.ok(data);
    }

    /**
     * 更新系统设置。
     *
     * TODO 真实实现:校验各连接参数合法性后持久化,并对受影响的连接
     * (如 MQTT / 数据库)执行重连或热更新,写审计日志。
     */
    @PutMapping
    public Result<Void> updateSettings(@Valid @RequestBody SettingsRequest request) {
        return Result.ok(null);
    }

    /** 系统设置请求体,五个分组的连接参数均为可选。 */
    public record SettingsRequest(
            Map<String, Object> postgres,
            Map<String, Object> tdengine,
            Map<String, Object> minio,
            Map<String, Object> milvus,
            Map<String, Object> mqtt) {
    }
}
