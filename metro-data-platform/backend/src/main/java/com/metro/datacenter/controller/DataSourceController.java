package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;

/**
 * 数据源管理接口(外部系统接入:MQTT / GB28181 / 机器人 / 文件)。
 */
@RestController
@RequestMapping("/api/v1/data-sources")
public class DataSourceController {

    /**
     * 分页查询数据源列表,支持按类型与关键字过滤。
     *
     * TODO 真实实现:查询 data_source 表,按 type 过滤、keyword 模糊匹配
     * name/endpoint,返回 PageData&lt;DataSourceVO&gt;。
     */
    @GetMapping
    public Result<PageData<Object>> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) String keyword) {
        return Result.ok(PageData.empty());
    }

    /**
     * 新增数据源。
     *
     * TODO 真实实现:校验 name 唯一性与 type 合法性,保存到 data_source 表,
     * 并将 config(JSON)原样持久化,返回新数据源 ID。
     */
    @PostMapping
    public Result<Void> create(@Valid @RequestBody CreateRequest request) {
        return Result.ok(null);
    }

    /**
     * 更新数据源。
     *
     * TODO 真实实现:按 id 更新 data_source 表的 name/type/endpoint/config,
     * 若数据源处于启用状态需重新加载其连接。
     */
    @PutMapping("/{id}")
    public Result<Void> update(@PathVariable Long id, @Valid @RequestBody CreateRequest request) {
        return Result.ok(null);
    }

    /**
     * 删除数据源。
     *
     * TODO 真实实现:删除 data_source 记录,并断开其连接;有在途任务时拒绝删除。
     */
    @DeleteMapping("/{id}")
    public Result<Void> delete(@PathVariable Long id) {
        return Result.ok(null);
    }

    /**
     * 启用/停用数据源。
     *
     * TODO 真实实现:更新 enabled 字段;启用时建立连接(MQTT 订阅、
     * GB28181 注册),停用时断开并标记离线。
     */
    @PostMapping("/{id}/toggle")
    public Result<Void> toggle(@PathVariable Long id, @Valid @RequestBody ToggleRequest request) {
        return Result.ok(null);
    }

    /**
     * 数据源类型枚举。
     */
    @GetMapping("/types")
    public Result<List<String>> types() {
        return Result.ok(List.of("mqtt", "gb28181", "robot", "file"));
    }

    /** 新增/更新数据源请求体。 */
    public record CreateRequest(
            @NotBlank String name,
            @NotBlank String type,
            String endpoint,
            Map<String, Object> config) {
    }

    /** 启用/停用请求体。 */
    public record ToggleRequest(@NotNull Boolean enabled) {
    }
}
