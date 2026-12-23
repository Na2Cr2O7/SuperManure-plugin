# 阶段 2 接口定义：EngineHost（QuickJS JNI）↔ JS 引擎 ↔ WebView Bridge

配套主方案：[android-webview-port.md](./android-webview-port.md)。本文只定义边界契约（签名、信封、线程、错误），不含实现。契约版本 `contractVersion = 1`。

## 1. 边界总览

```
WebView JS (ui/ + web.js)
   │ window.fetch 被 shim 接管，调用 window.SuperManureBridge.api(method, pathAndQuery, bodyText)
   ▼
ApiBridge (@JavascriptInterface)           ← JavaBridge 线程
   │ EngineHost.runOnEngine { nativeCall("handleApi", [...]) }
   ▼
EngineHost (Kotlin) + quickjs_jni.c        ← 专用 HandlerThread "supermanure-engine"
   │ 引擎 bundle 内：__supermanure.handleApi(method, pathAndQuery, bodyText): string
   │ 引擎需要宿主时同步回调：__host.<fn>(argsJson) → C → EngineHost.dispatchHost
   ▼
Kotlin 宿主能力：KV / Keystore / 日志 / 唤醒叙事泵
```

三条边界约定：

1. **JS → 原生**（引擎内调 `__host.*`）同步调用，返回 JSON 信封。
2. **原生 → JS**（`nativeCall`）同步调用，返回值与异常统一为 JSON 信封。
3. **WebView → 原生**（`SuperManureBridge.api`）同步调用，返回 JSON 信封。

## 2. 统一信封（所有边界）

```json
{ "ok": true, "data": <any> }
{ "ok": false, "error": "<中文可读消息>", "code": "<machine_code>" }
```

`code` 取值：`bad_request`、`not_found`、`method_not_allowed`、`invalid_json`、`payload_too_large`、`engine_timeout`、`engine_error`、`host_error`、`not_initialized`。

- 原生 → JS 的 `nativeCall` 永远返回信封，不向 C 抛异常、不让 JS 异常穿透到 C。
- JS 全局函数允许内部抛错，由 C 层 `try/catch`（`JS_IsException`）转换为 `engine_error`。
- WebView Bridge 返回给页面的是**被 shim 解包前的信封**：`ok=true` 时 `data = { status, body }`（`body` 即 `api-router` 的 JSON body）。shim 再据此构造 `Response`。

## 3. JS 全局接口（引擎 bundle 必须提供）

引擎 bundle（`dist-engine/engine.js`，esbuild `format: iife`、`target: es2020`）在顶层挂载：

```ts
globalThis.__supermanure = {
  contractVersion: 1,
  handleApi(method: string, pathAndQuery: string, bodyText: string): string, // 返回信封 JSON
  tickNow(): number,                                                          // 推进一次并返回下次间隔 ms，0=暂停；直接返回 number
  takeNarrationJob(): string,                                                 // 信封 JSON，data 为 job 或 null
  completeNarration(eventId: number, text: string): string,                   // 信封 JSON
  failNarration(eventId: number, errorMessage: string): string,               // 信封 JSON
};
```

- `handleApi` 的 `pathAndQuery` 含查询串（如 `/api/timeline?limit=50&kind=`），内部自行 parse 后调 `handleApiRequest`。
- `tickNow` 直接返回 number（不是信封），C 层用 `JS_ToInt32` 取值；抛错时 C 层返回 `-1`（Kotlin 视为 `engine_error` 并记录）。
- `takeNarrationJob` 的 `data` 结构：`{ eventId: number, systemPrompt: string, userPrompt: string, maxTokens: number } | null`。**不含** endpoint/apiKey（Kotlin 自己从 `ModelConfigStore` 读）。
- 引擎内**禁止**使用 `fetch`、`setTimeout`、`localStorage`、`window`、`document`；`console.*` 桩到 `__host.log`。
- 启动顺序：C 注入 `__host` → eval bundle → 校验 `__supermanure.contractVersion === 1`，不一致则拒绝启动。

### 3.1 `__host`（宿主注入，C 层挂载，全同步）

| 函数 | 参数 (JSON) | 返回 (JSON 信封) |
|---|---|---|
| `getKV(key)` | `{"key":"world.v1"}` | `{"ok":true,"data":"<string|null>"}` |
| `setKV(key, value)` | `{"key":"world.v1","value":"..."}` | `{"ok":true,"data":true}` |
| `getSecret(key)` | `{"key":"model.apiKey"}` | `{"ok":true,"data":"<string|null>"}` |
| `setSecret(key, value)` | `{"key":"model.apiKey","value":"..."}` | `{"ok":true,"data":true}` |
| `narrationRequested()` | `{}` | `{"ok":true,"data":true}` |
| `log(level, message)` | `{"level":"info","message":"..."}` | `{"ok":true,"data":true}` |

- 实现上 C 侧只为每个函数建一个 `JS_NewCFunctionData` 闭包，函数名编码在 `data` 里，统一回调 Kotlin 静态方法 `EngineHost.dispatchHost(name, argsUtf8[]) → byte[]（信封 JSON）`。
- `getSecret/setSecret` 在阶段 1 的浏览器实现里映射到 localStorage（仅验证用）；Android 侧映射 `ModelConfigStore`（Keystore/EncryptedSharedPreferences）。
- `narrationRequested()` 只置标志并唤醒叙事线程，**不得**在回调内同步取 job 或调 `handleApi`（会重入）。
- **重入禁令**：`__host` 回调期间，Kotlin 不得再调用任何 `nativeCall`（同一线程会重入同一 JS runtime）；`dispatchHost` 只能做存储、置标志、写日志。

## 4. JNI 导出（`cpp/quickjs_jni.c`）

绑定类 `com.supermanure.android.EngineHost`，全部为 `private external fun`，由 Kotlin 包装成公开 API。**二进制边界统一用 UTF-8 `byte[]`**，规避 JNI modified UTF-8 与 emoji 问题。

```c
// 生命周期
jlong   Java_com_supermanure_android_EngineHost_nativeCreate(JNIEnv*, jobject);
void    Java_com_supermanure_android_EngineHost_nativeDestroy(JNIEnv*, jobject, jlong handle);

// 求值：source 为 UTF-8 bundle 源码；filename 仅用于报错信息（ASCII）
jbyteArray Java_com_supermanure_android_EngineHost_nativeEval(
            JNIEnv*, jobject, jlong handle, jbyteArray source, jstring filename);

// 调用全局函数：fn 为 "__supermanure" 下的方法名；argsJson 为 JSON 数组文本
// 返回 UTF-8 信封 JSON
jbyteArray Java_com_supermanure_android_EngineHost_nativeCall(
            JNIEnv*, jobject, jlong handle, jstring fn, jbyteArray argsJson);
```

C 侧行为约定：

- `nativeCreate`：`JS_NewRuntime` → `JS_SetMaxStackSize` → `JS_NewContext` → 注册 `__host` 对象及 6 个 C 函数 → 缓存 `JavaVM*`、`EngineHost` 全局引用、`dispatchHost` 的 `jmethodID`（签名 `(Ljava/lang/String;[B)[B`）→ 若失败释放并返回 0。同时 `JS_SetInterruptHandler` 安装 deadline 检查。
- `nativeEval`：`JS_Eval`（`JS_EVAL_TYPE_GLOBAL`）→ 失败时取 `JS_GetException` 转 `engine_error` 信封（附 `JS_ToCStringLen` 消息）；成功返回 `{"ok":true,"data":true}`；每次求值/调用后 `JS_ExecutePendingJob` 排空 microtask（上限 1000 个 job，超限报 `engine_error`）。
- `nativeCall`：定位 `globalThis.__supermanure[fn]` → `JS_ParseJSON(argsJson)` 展开为 argv → `JS_Call` → 若返回 Promise 则 drain 后取 resolved/rejected → 结果 `JSON.stringify` 后返回信封；`fn` 不存在或类型不是函数 → `not_found`。
- deadline：单次 `nativeEval`/`nativeCall` 执行上限 2000 ms（中断处理返回 1，QuickJS 抛中断异常）；超时信封 `{"ok":false,"code":"engine_timeout","error":"引擎执行超时"}`。
- 载荷：入参/出参 ≤ 8 MiB；超限 `payload_too_large`。
- 内存：所有 `JSValue` 调用后 `JS_FreeValue`；handle 内含 `JSContext*` 与 `JSRuntime*`，`nativeDestroy` 按 context → runtime 顺序释放，重复 destroy 忽略；无静态可变全局状态（多 handle 安全仅限 create/destroy，运行期假定单实例）。
- 线程：一个 handle 只允许在创建它的线程使用；C 侧不提供锁，由 Kotlin `EngineHost` 的 `HandlerThread` 保证。
- C 层不得调用 `exit/abort`；任何 C 侧异常路径都转信封。

## 5. Kotlin `EngineHost` 公开 API

```kotlin
class EngineHost(
  private val kv: KVStore,              // 文件：world.v1 等
  private val secrets: SecretStore,     // Keystore：model.*
  private val onNarrationRequested: () -> Unit,
) : Closeable {
  sealed interface Result<out T> { data class Ok<T>(val value: T): Result<T>; data class Err(val code: String, val message: String): Result<Nothing> }

  fun init(engineBundle: ByteArray)     // 加载 lib、nativeCreate、注入完成后 nativeEval + 校验 contractVersion；失败抛 EngineInitException
  fun handleApi(method: String, pathAndQuery: String, bodyText: String): String  // 信封 JSON，供 ApiBridge 转发
  fun tickNow(onDone: (Int) -> Unit)    // 下次间隔 ms；0=暂停；-1=错误。回调在引擎线程
  fun takeNarrationJob(): Result<NarrationJob?>   // 在引擎线程调用
  fun completeNarration(eventId: Int, text: String): Result<Unit>
  fun failNarration(eventId: Int, message: String): Result<Unit>
  fun shutdown()                        // 停 ticker、存档、nativeDestroy
  @JvmStatic fun dispatchHost(name: String, argsJson: ByteArray): ByteArray   // 仅 C 回调，运行于引擎线程
}
data class NarrationJob(val eventId: Int, val systemPrompt: String, val userPrompt: String, val maxTokens: Int)
```

线程模型:

- `EngineHost` 内部持有 `HandlerThread("supermanure-engine")`；构造 `init` 在该线程执行。**非引擎线程**的调用通过 `runOnEngine { }` post + `CountDownLatch`，默认等待 3000 ms，超时返回 `engine_timeout` 信封（`handleApi`）或 `Result.Err`。
- 已在引擎线程（`Looper.myLooper() == engineLooper`）时直接执行，不 post，避免死锁。
- `tickNow(onDone)` 是异步回调版：由 Ticker 在引擎线程内用 `engineHandler.postDelayed` 驱动，Runnable 里直接 `nativeCall("tickNow", "[]")` 取返回值再 `postDelayed`，不走 latch。
- `dispatchHost` 必须校验当前线程是引擎线程；不是则记日志并返回 `host_error` 信封（防御 JNI FindClass 线程上下文错误）。
- 关闭顺序：`shutdown()` 在引擎线程执行 → 取消 postDelayed → 引擎 `save` 存档（通过 `__host.setKV` 已写）→ `nativeDestroy` → 退出 `HandlerThread`。`Service.onDestroy` 调用。

`tickNow` 的 C/JS 边界差异：JS 侧 `tickNow()` 返回 number；Kotlin 侧读取 `nativeCall` 的特殊结果——为统一，`nativeCall("tickNow", "[]")` 返回信封 `{"ok":true,"data":<number>}`（即 C 层对 `tickNow` 单独允许 number 结果并包进信封），Kotlin 取 `data` 转 `Int`。§3 的"直接返回 number"指 JS 函数本身，C 层负责包装。

## 6. WebView Bridge（`ApiBridge`）

```kotlin
class ApiBridge(private val host: EngineHost) {
  @JavascriptInterface
  fun api(method: String, pathAndQuery: String, bodyText: String): String  // 信封 JSON；data={status:Int, body:Any}
  @JavascriptInterface
  fun ping(): String                                                       // {"ok":true,"data":{"contractVersion":1,"running":true}}
}
```

- 注入名 `SuperManureBridge`（`addJavascriptInterface(ApiBridge(host), "SuperManureBridge")`），仅在 `https://appassets.androidplatform.net/` 页面加载前注入；不暴露给外部 URL（`shouldOverrideUrlLoading` 拦截非本地域）。
- `api` 在 JavaBridge 线程调用 → `host.handleApi(...)`（内部 post 到引擎线程等待）→ 返回信封。Ticker/叙事不经过 Bridge。
- 页面加载前先 `addJavascriptInterface`；`web-main.ts` 在 `window.SuperManureBridge` 存在时走 Bridge，否则走本地 `handleApiRequest`（阶段 1）。

## 7. 叙事泵（Kotlin 侧，不在 JNI 内）

1. 引擎内 `hooks.onNarrationRequested` → `__host.narrationRequested()` → `dispatchHost` 置 `narrationPending = true` 并唤醒叙事线程（`Condition`/`Semaphore`，不在引擎线程阻塞）。
2. 叙事线程循环：`host.takeNarrationJob()`（内部 post 引擎线程）→ 为 null 则复位 pending 并等待。
3. 读 `ModelConfigStore` 取 `endpoint/apiKey/model/maxTokens`；OkHttp POST `chat/completions`（非流式）。
   - `finish_reason == "length"`：`maxTokens = min(2 × 当前, 32768)` 重试，最多 3 次；仍截断 → `failNarration(eventId, "输出被截断")`。
   - 其它失败：`failNarration(eventId, <可读消息>)`；不记录 key、不把 key 写日志。
4. 成功 → `host.completeNarration(job.eventId, text)`（引擎写回 timeline + 存档）。
5. 模型未配置：`failNarration(job.eventId, "尚未配置叙事模型：请在设置页填写接口地址、API Key 与模型名")`。

## 8. 启动与状态时序

```
Service.onCreate
  → ModelConfigStore.load() / Store.init(filesDir)             // 原生线程
  → EngineHost(init) on engine thread:
       load libsupermanure.so
       handle = nativeCreate()                                  // runtime+ctx+__host
       nativeEval(engineBundle)                                 // 引擎入口：从 __host.getKV("world.v1") 恢复或新建 World
       nativeCall("handleApi", ["GET","/api/status",""]) 断言 ok  // 健康检查
  → Ticker 启动：engineHandler.postDelayed(tick, delay)
  → startForeground(NOTIF_ID, notification)                     // 先 startForeground 再耗时初始化可避免 ANR 风险
  → 通知「超级肥料正在运行」
Activity.onCreate
  → startForegroundService(if not running) → bind → ApiBridge → WebView load appassets
```

- `world.v1` 的读取/写入全部经引擎 `storage.ts` → `__host`；Kotlin 的 `Store` 只是文件读写实现（原子写：临时文件 + rename）。
- 引擎初始化失败（bundle 缺失、contractVersion 不符、eval 抛错）：Service 停止，通知一条可读错误；Activity 显示同一消息。

## 9. 测试清单（JNI 层）

- `nativeCreate/nativeDestroy` 各 100 次，无崩溃、无内存增长（粗略 RSS/Valgrind 可选）。
- `nativeEval` 语法错误 → `engine_error` 信封，runtime 仍可用。
- `nativeCall` 调 `handleApi` 覆盖 5 个端点：状态码/信封与 `api-router` 测试一致。
- `__host` 回调往返：KV/Secret 读写、`narrationRequested` 标志、log。
- 中文 + emoji 往返（byte[] UTF-8 边界）。
- Promise 返回值（`WorldSettingsBackend` 的 async 方法）经 microtask drain 后正确取值。
- 死循环 `while(true){}` → 2s 超时报 `engine_timeout`，后续调用仍正常（runtime 未被破坏；若 QuickJS 中断后不可复用，则返回 `engine_error` 并要求重启引擎，测试按此断言）。
- `tickNow` 在暂停/恢复/改 tps 下的返回值序列。
- 非引擎线程调用 `dispatchHost` → `host_error`。

## 10. 与主方案的一致性约束

- 本文所有 JSON 字段名 camelCase；TS 侧 `api-router` 返回的 body 原样透传，不在 Bridge/JNI 改写。
- 引擎 bundle 构建产物带 hash 文件名（如 `engine.<hash>.js`），Kotlin 按构建清单加载；`contractVersion` 校验失败即拒绝启动（防空/旧包错配）。
- 任何边界新增字段只能追加；破坏性变更必须递增 `contractVersion` 并同步更新主方案与本文。
