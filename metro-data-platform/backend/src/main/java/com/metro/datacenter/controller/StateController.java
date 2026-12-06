package com.metro.datacenter.controller;

import com.metro.datacenter.common.PageData;
import com.metro.datacenter.common.Result;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 智能体状态存储接口(会话 / 检查点)。
 */
@RestController
@RequestMapping("/api/v1/state")
public class StateController {

    /**
     * 分页查询智能体会话,支持按智能体类型与状态过滤。
     *
     * TODO 真实实现:查询 agent_session 表,agentType/status 精确过滤,
     * 返回 PageData&lt;AgentSessionVO&gt;。
     */
    @GetMapping("/sessions")
    public Result<PageData<Object>> sessions(
            @RequestParam(defaultValue = "1") int page,
            @RequestParam(defaultValue = "10") int pageSize,
            @RequestParam(required = false) String agentType,
            @RequestParam(required = false) String status) {
        return Result.ok(PageData.empty());
    }

    /**
     * 查询单个会话详情(含当前状态)。
     *
     * TODO 真实实现:按 id 查 agent_session 表并返回完整状态快照;
     * 不存在时返回 100404。
     */
    @GetMapping("/sessions/{id}")
    public Result<Object> sessionDetail(@PathVariable Long id) {
        return Result.ok(null);
    }

    /**
     * 查询指定任务的全部检查点。
     *
     * TODO 真实实现:查询 agent_checkpoint 表,按 taskId 过滤并按序号排序,
     * 返回 data:{list:[{seq, state, createdAt}]}。
     */
    @GetMapping("/checkpoints")
    public Result<Map<String, Object>> checkpoints(@RequestParam(required = false) Long taskId) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("list", List.of());
        return Result.ok(data);
    }
}
