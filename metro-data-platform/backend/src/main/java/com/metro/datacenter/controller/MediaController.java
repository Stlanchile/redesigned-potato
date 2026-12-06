package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 媒体证据库接口(巡检图片/视频,含 sha256 与 quality_score)。
 */
@RestController
@RequestMapping("/api/v1/media")
public class MediaController {

    /**
     * 分页查询媒体证据,支持按任务、点位、类型与最低质量分过滤。
     *
     * TODO 真实实现:查询 media_asset 表,按 taskId/waypointId/type 过滤,
     * qualityMin 限定 quality_score 下限;文件本体存 MinIO,列表返回元数据与签名 URL。
     */
    @GetMapping
    public Result<PageData<Object>> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) Long taskId,
            @RequestParam(required = false) Long waypointId,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) Double qualityMin) {
        return Result.ok(PageData.empty());
    }

    /**
     * 查询单个媒体证据详情。
     *
     * TODO 真实实现:按 id 查 media_asset 表并返回元数据
     * (sha256 / quality_score / 存储位置 / 关联任务与点位);不存在时返回 100404。
     */
    @GetMapping("/{id}")
    public Result<Object> detail(@PathVariable Long id) {
        return Result.ok(null);
    }
}
