package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

/**
 * 缺陷库接口(AI 识别结果:类型 / 严重度 / 置信度 / 模型版本 / 状态 / GIS 几何)。
 */
@RestController
@RequestMapping("/api/v1/defects")
public class DefectController {

    /**
     * 分页查询缺陷,支持按类型、状态、最低置信度与任务过滤。
     *
     * TODO 真实实现:查询 defect 表,type/status 精确过滤、taskId 关联过滤、
     * confidenceMin 限定 confidence 下限,返回 PageData&lt;DefectVO&gt;
     * (含 gis_geom / model_version 等字段)。
     */
    @GetMapping
    public Result<PageData<Object>> list(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String type,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) Double confidenceMin,
            @RequestParam(required = false) Long taskId) {
        return Result.ok(PageData.empty());
    }

    /**
     * 查询单个缺陷详情。
     *
     * TODO 真实实现:按 id 查 defect 表并返回完整字段
     * (type/severity/confidence/model_version/status/gis_geom 等);不存在时返回 100404。
     */
    @GetMapping("/{id}")
    public Result<Object> detail(@PathVariable Long id) {
        return Result.ok(null);
    }

    /**
     * 人工复核缺陷:确认或标记误报。
     *
     * TODO 真实实现:校验 verdict ∈ {confirmed, false_positive},
     * 更新 defect.status 并写入 approval_record(操作人 / 时间 / remark),
     * 复核结果回写为模型再训练样本。
     */
    @PatchMapping("/{id}/review")
    public Result<Void> review(@PathVariable Long id, @Valid @RequestBody ReviewRequest request) {
        return Result.ok(null);
    }

    /**
     * 缺陷类型枚举。
     */
    @GetMapping("/types")
    public Result<List<String>> types() {
        return Result.ok(List.of("crack", "leak", "foreign", "bolt"));
    }

    /**
     * 缺陷状态枚举。
     */
    @GetMapping("/statuses")
    public Result<List<String>> statuses() {
        return Result.ok(List.of("pending", "confirmed", "false_positive"));
    }

    /** 缺陷复核请求体。 */
    public record ReviewRequest(
            @NotBlank @Pattern(regexp = "confirmed|false_positive",
                    message = "verdict 只能为 confirmed 或 false_positive") String verdict,
            String remark) {
    }
}
