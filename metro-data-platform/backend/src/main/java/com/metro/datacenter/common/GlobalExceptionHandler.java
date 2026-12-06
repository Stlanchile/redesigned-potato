package com.metro.datacenter.common;

import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * 全局异常处理器,将异常统一转换为 {@link Result} 结构。
 *
 * <p>错误码约定:100400 参数错误,100404 资源不存在,100500 服务器内部错误。</p>
 */
@RestControllerAdvice
public class GlobalExceptionHandler {

    /** 请求体字段校验失败(@Valid 触发)。 */
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public Result<Void> handleValidation(MethodArgumentNotValidException ex) {
        String message = ex.getBindingResult().getFieldErrors().stream()
                .findFirst()
                .map(fe -> fe.getField() + ": " + fe.getDefaultMessage())
                .orElse("参数校验失败");
        return Result.error(100400, message);
    }

    /** 请求体 JSON 无法解析。 */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    public Result<Void> handleUnreadable(HttpMessageNotReadableException ex) {
        return Result.error(100400, "请求体格式错误: " + ex.getMessage());
    }

    /** 路径/查询参数类型不匹配(如 id 传了非数字)。 */
    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public Result<Void> handleTypeMismatch(MethodArgumentTypeMismatchException ex) {
        return Result.error(100400, "参数类型错误: " + ex.getName());
    }

    /** 访问不存在的静态资源或路由。 */
    @ExceptionHandler(NoResourceFoundException.class)
    public Result<Void> handleNotFound(NoResourceFoundException ex) {
        return Result.error(100404, "资源不存在: " + ex.getResourcePath());
    }

    /** 兜底:未预期的服务器内部错误。 */
    @ExceptionHandler(Exception.class)
    public Result<Void> handleUnexpected(Exception ex) {
        return Result.error(100500, "服务器内部错误: " + ex.getMessage());
    }
}
