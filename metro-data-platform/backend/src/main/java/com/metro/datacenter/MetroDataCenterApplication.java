package com.metro.datacenter;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;

/**
 * 地铁隧道无人机器人智能巡检平台 - 数据中台后端入口。
 *
 * <p>当前为纯骨架工程:所有业务接口留空(返回空数据),不依赖任何外部服务
 * (数据库 / Redis / 消息队列均未接入),仅提供框架与接口契约。</p>
 */
@SpringBootApplication
public class MetroDataCenterApplication {

    public static void main(String[] args) {
        SpringApplication.run(MetroDataCenterApplication.class, args);
    }
}
