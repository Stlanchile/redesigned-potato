package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 知识库 RAG 接口(文档 / 切片 / 向量检索)。
 */
@RestController
@RequestMapping("/api/v1/knowledge")
public class KnowledgeController {

    /**
     * 分页查询知识库文档,支持关键字过滤。
     *
     * TODO 真实实现:查询 knowledge_document 表,keyword 模糊匹配 name,
     * 返回 PageData&lt;KnowledgeDocVO&gt;。
     */
    @GetMapping("/documents")
    public Result<PageData<Object>> documents(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String keyword) {
        return Result.ok(PageData.empty());
    }

    /**
     * 新增知识库文档。
     *
     * TODO 真实实现:保存文档元数据,异步执行解析 → 切片 → 向量化
     * (chunk 与向量写入 Milvus),返回文档 ID。
     */
    @PostMapping("/documents")
    public Result<Void> createDocument(@Valid @RequestBody DocumentCreateRequest request) {
        return Result.ok(null);
    }

    /**
     * 删除知识库文档。
     *
     * TODO 真实实现:删除文档及其全部切片与向量(PostgreSQL + Milvus 联动删除)。
     */
    @DeleteMapping("/documents/{id}")
    public Result<Void> deleteDocument(@PathVariable Long id) {
        return Result.ok(null);
    }

    /**
     * 知识库统计。
     *
     * TODO 真实实现:统计 knowledge_document 数、chunk 数与 Milvus 向量数。
     */
    @GetMapping("/stats")
    public Result<Map<String, Long>> stats() {
        Map<String, Long> data = new LinkedHashMap<>();
        data.put("docCount", 0L);
        data.put("chunkCount", 0L);
        data.put("vectorCount", 0L);
        return Result.ok(data);
    }

    /**
     * 知识库语义检索(骨架阶段返回空结果)。
     *
     * TODO 真实实现:将 query 向量化后在 Milvus 中按 topK 检索,
     * 返回 data:{results:[{chunkId, text, score, docName}]}。
     */
    @PostMapping("/search")
    public Result<Map<String, Object>> search(@Valid @RequestBody SearchRequest request) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("results", List.of());
        return Result.ok(data);
    }

    /** 新增知识文档请求体。 */
    public record DocumentCreateRequest(@NotBlank String name, String source) {
    }

    /** 知识检索请求体。 */
    public record SearchRequest(@NotBlank String query, Integer topK) {
    }
}
