package com.metro.datacenter.common;

import java.util.List;

/**
 * 分页数据结构,统一作为 {@link Result} 的 data 使用。
 *
 * <p>序列化结果:{"list": [...], "total": 0}</p>
 *
 * @param <T> 列表元素类型
 */
public class PageData<T> {

    private List<T> list;
    private long total;

    public PageData() {
    }

    public PageData(List<T> list, long total) {
        this.list = list;
        this.total = total;
    }

    /** 骨架阶段的分页空数据。 */
    public static <T> PageData<T> empty() {
        return new PageData<>(List.of(), 0L);
    }

    public List<T> getList() {
        return list;
    }

    public void setList(List<T> list) {
        this.list = list;
    }

    public long getTotal() {
        return total;
    }

    public void setTotal(long total) {
        this.total = total;
    }
}
