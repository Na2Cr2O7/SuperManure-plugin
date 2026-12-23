#include <jni.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "quickjs.h"

#define JNI_EXPORT __attribute__((visibility("default"))) JNIEXPORT
#define MAX_PAYLOAD (8 * 1024 * 1024)
#define CALL_DEADLINE_MS 2000
#define MAX_MICROTASKS 1000

static int64_t now_ms(void) {
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

typedef struct {
    JSRuntime *rt;
    JSContext *ctx;
    JavaVM *jvm;
    jclass host_class;         /* global ref to com.supermanure.android.EngineHost */
    jmethodID dispatch_mid;    /* static dispatchHost(String, byte[]): byte[] */
    int64_t deadline_ms;
    int interrupted;
} EngineHandle;

static char *bytes_to_cstr(JNIEnv *env, jbyteArray arr, size_t *out_len) {
    if (arr == NULL) return NULL;
    jsize len = (*env)->GetArrayLength(env, arr);
    if (len < 0 || len > MAX_PAYLOAD) return NULL;
    char *buf = (char *)malloc((size_t)len + 1);
    if (buf == NULL) return NULL;
    if (len > 0) {
        (*env)->GetByteArrayRegion(env, arr, 0, len, (jbyte *)buf);
        if ((*env)->ExceptionCheck(env)) {
            (*env)->ExceptionClear(env);
            free(buf);
            return NULL;
        }
    }
    buf[len] = '\0';
    if (out_len) *out_len = (size_t)len;
    return buf;
}

static jbyteArray cstr_to_bytes(JNIEnv *env, const char *s, size_t len) {
    if (len > MAX_PAYLOAD) return NULL;
    jbyteArray arr = (*env)->NewByteArray(env, (jsize)len);
    if (arr == NULL) return NULL;
    if (len > 0) (*env)->SetByteArrayRegion(env, arr, 0, (jsize)len, (const jbyte *)s);
    return arr;
}

static char *jstring_to_cstr(JNIEnv *env, jstring s) {
    if (s == NULL) return NULL;
    const char *chars = (*env)->GetStringUTFChars(env, s, NULL);
    if (chars == NULL) return NULL;
    size_t len = strlen(chars);
    char *copy = (char *)malloc(len + 1);
    if (copy != NULL) memcpy(copy, chars, len + 1);
    (*env)->ReleaseStringUTFChars(env, s, chars);
    return copy;
}

static JSValue make_envelope(JSContext *ctx, int ok, const char *code, const char *error, JSValue data) {
    JSValue obj = JS_NewObject(ctx);
    if (JS_IsException(obj)) {
        if (!JS_IsUndefined(data)) JS_FreeValue(ctx, data);
        return obj;
    }
    JS_SetPropertyStr(ctx, obj, "ok", ok ? JS_TRUE : JS_FALSE);
    if (ok) {
        JS_SetPropertyStr(ctx, obj, "data", data);
    } else {
        JS_SetPropertyStr(ctx, obj, "error", JS_NewString(ctx, error ? error : "引擎执行失败"));
        JS_SetPropertyStr(ctx, obj, "code", JS_NewString(ctx, code ? code : "engine_error"));
        if (!JS_IsUndefined(data)) JS_FreeValue(ctx, data);
    }
    return obj;
}

static JSValue make_error(JSContext *ctx, const char *code, const char *error) {
    return make_envelope(ctx, 0, code, error, JS_UNDEFINED);
}

static char *exception_message(JSContext *ctx, int *out_code) {
    JSValue exc = JS_GetException(ctx);
    const char *msg = JS_ToCString(ctx, exc);
    char *copy = NULL;
    if (msg != NULL) {
        size_t len = strlen(msg);
        copy = (char *)malloc(len + 1);
        if (copy != NULL) memcpy(copy, msg, len + 1);
        JS_FreeCString(ctx, msg);
    }
    JS_FreeValue(ctx, exc);
    if (out_code) *out_code = 0;
    return copy;
}

static int drain_jobs(EngineHandle *h) {
    for (int i = 0; i < MAX_MICROTASKS; i++) {
        JSContext *ctx = h->ctx;
        int r = JS_ExecutePendingJob(h->rt, &ctx);
        if (r <= 0) return r;
    }
    return -1;
}

static JSValue call_host(EngineHandle *h, const char *name, const char *args_json) {
    JNIEnv *env = NULL;
    if ((*h->jvm)->GetEnv(h->jvm, (void **)&env, JNI_VERSION_1_6) != JNI_OK || env == NULL) {
        return make_error(h->ctx, "host_error", "无法获取 JNI 环境");
    }
    jstring jname = (*env)->NewStringUTF(env, name);
    jbyteArray jargs = cstr_to_bytes(env, args_json, strlen(args_json));
    if (jname == NULL || jargs == NULL) {
        if (jname) (*env)->DeleteLocalRef(env, jname);
        if (jargs) (*env)->DeleteLocalRef(env, jargs);
        return make_error(h->ctx, "host_error", "宿主调用参数构造失败");
    }
    jbyteArray jret = (jbyteArray)(*env)->CallStaticObjectMethod(env, h->host_class, h->dispatch_mid, jname, jargs);
    (*env)->DeleteLocalRef(env, jname);
    (*env)->DeleteLocalRef(env, jargs);
    if ((*env)->ExceptionCheck(env)) {
        (*env)->ExceptionClear(env);
        return make_error(h->ctx, "host_error", "宿主回调抛出异常");
    }
    if (jret == NULL) return make_error(h->ctx, "host_error", "宿主回调无返回");
    size_t len = 0;
    char *json = bytes_to_cstr(env, jret, &len);
    (*env)->DeleteLocalRef(env, jret);
    if (json == NULL) return make_error(h->ctx, "host_error", "宿主回调返回无效信封");
    JSValue parsed = JS_ParseJSON(h->ctx, json, len, "<host>");
    free(json);
    if (JS_IsException(parsed)) {
        char *msg = exception_message(h->ctx, NULL);
        JSValue err = make_error(h->ctx, "host_error", msg ? msg : "宿主回调信封不是合法 JSON");
        free(msg);
        return err;
    }
    return parsed;
}

static JSValue host_cfunction(JSContext *ctx, JSValueConst this_val, int argc,
                              JSValueConst *argv, int magic, JSValueConst *func_data) {
    (void)this_val;
    (void)magic;
    EngineHandle *h = (EngineHandle *)JS_GetContextOpaque(ctx);
    if (h == NULL || func_data == NULL) return make_error(ctx, "host_error", "宿主上下文未初始化");
    size_t name_len = 0;
    const char *name = JS_ToCStringLen(ctx, &name_len, func_data[0]);
    if (name == NULL) return make_error(ctx, "host_error", "宿主函数名无效");
    char *args_owned = NULL;
    const char *args = "{}";
    if (argc > 0) {
        args_owned = (char *)JS_ToCStringLen(ctx, NULL, argv[0]);
        if (args_owned != NULL) args = args_owned;
    }
    JSValue res = call_host(h, name, args);
    if (args_owned != NULL) JS_FreeCString(ctx, args_owned);
    JS_FreeCString(ctx, name);
    return res;
}

static int interrupt_handler(JSContext *ctx, void *opaque) {
    (void)ctx;
    EngineHandle *h = (EngineHandle *)opaque;
    if (h != NULL && h->deadline_ms > 0 && now_ms() > h->deadline_ms) {
        h->interrupted = 1;
        return 1;
    }
    return 0;
}

static jbyteArray serialize_envelope(EngineHandle *h, JSValue val) {
    JNIEnv *env = NULL;
    if ((*h->jvm)->GetEnv(h->jvm, (void **)&env, JNI_VERSION_1_6) != JNI_OK || env == NULL) {
        JS_FreeValue(h->ctx, val);
        return NULL;
    }
    /* JS engine functions return an envelope JSON string; unwrap it to a single envelope. */
    if (JS_IsString(val)) {
        size_t slen = 0;
        const char *s = JS_ToCStringLen(h->ctx, &slen, val);
        if (s != NULL && slen > 0 && s[0] == '{') {
            jbyteArray out = cstr_to_bytes(env, s, slen);
            JS_FreeCString(h->ctx, s);
            JS_FreeValue(h->ctx, val);
            return out;
        }
        JS_FreeCString(h->ctx, s);
    }
    JSValue json = JS_JSONStringify(h->ctx, val, JS_UNDEFINED, JS_UNDEFINED);
    JS_FreeValue(h->ctx, val);
    if (JS_IsException(json)) {
        char *msg = exception_message(h->ctx, NULL);
        JSValue err = make_error(h->ctx, "engine_error", msg ? msg : "结果序列化失败");
        free(msg);
        json = JS_JSONStringify(h->ctx, err, JS_UNDEFINED, JS_UNDEFINED);
        JS_FreeValue(h->ctx, err);
        if (JS_IsException(json)) return NULL;
    }
    size_t len = 0;
    const char *str = JS_ToCStringLen(h->ctx, &len, json);
    jbyteArray out = NULL;
    if (str != NULL) out = cstr_to_bytes(env, str, len);
    JS_FreeCString(h->ctx, str);
    JS_FreeValue(h->ctx, json);
    return out;
}

static void install_host(EngineHandle *h) {
    JSValue global = JS_GetGlobalObject(h->ctx);
    JSValue host = JS_NewObject(h->ctx);
    static const char *NAMES[] = {
        "getKV", "setKV", "getSecret", "setSecret", "narrationRequested", "log"
    };
    for (int i = 0; i < 6; i++) {
        JSValue name_val = JS_NewString(h->ctx, NAMES[i]);
        JSValue fn = JS_NewCFunctionData2(h->ctx, host_cfunction, NAMES[i], 1, 0, 1, &name_val);
        JS_SetPropertyStr(h->ctx, host, NAMES[i], fn);
        JS_FreeValue(h->ctx, name_val);
    }
    JS_SetPropertyStr(h->ctx, global, "__host", host);
    JS_FreeValue(h->ctx, global);
}

JNI_EXPORT jlong JNICALL
Java_com_supermanure_android_EngineHost_nativeCreate(JNIEnv *env, jobject thiz) {
    EngineHandle *h = (EngineHandle *)calloc(1, sizeof(EngineHandle));
    if (h == NULL) return 0;
    (*env)->GetJavaVM(env, &h->jvm);
    jclass local_cls = (*env)->GetObjectClass(env, thiz);
    if (local_cls == NULL) {
        free(h);
        return 0;
    }
    h->host_class = (jclass)(*env)->NewGlobalRef(env, local_cls);
    (*env)->DeleteLocalRef(env, local_cls);
    h->dispatch_mid = (*env)->GetStaticMethodID(env, h->host_class, "dispatchHost",
                                                "(Ljava/lang/String;[B)[B");
    if (h->host_class == NULL || h->dispatch_mid == NULL) {
        if (h->host_class) (*env)->DeleteGlobalRef(env, h->host_class);
        free(h);
        return 0;
    }
    h->rt = JS_NewRuntime();
    if (h->rt == NULL) {
        (*env)->DeleteGlobalRef(env, h->host_class);
        free(h);
        return 0;
    }
    JS_SetMaxStackSize(h->rt, 1024 * 1024);
    JS_SetInterruptHandler(h->rt, interrupt_handler, h);
    h->ctx = JS_NewContext(h->rt);
    if (h->ctx == NULL) {
        JS_FreeRuntime(h->rt);
        (*env)->DeleteGlobalRef(env, h->host_class);
        free(h);
        return 0;
    }
    JS_SetContextOpaque(h->ctx, h);
    install_host(h);
    return (jlong)(intptr_t)h;
}

JNI_EXPORT void JNICALL
Java_com_supermanure_android_EngineHost_nativeDestroy(JNIEnv *env, jobject thiz, jlong handle) {
    (void)thiz;
    EngineHandle *h = (EngineHandle *)(intptr_t)handle;
    if (h == NULL) return;
    if (h->ctx != NULL) JS_FreeContext(h->ctx);
    if (h->rt != NULL) JS_FreeRuntime(h->rt);
    if (h->host_class != NULL) (*env)->DeleteGlobalRef(env, h->host_class);
    free(h);
}

JNI_EXPORT jbyteArray JNICALL
Java_com_supermanure_android_EngineHost_nativeEval(JNIEnv *env, jobject thiz, jlong handle,
                                                   jbyteArray source, jstring filename) {
    (void)thiz;
    EngineHandle *h = (EngineHandle *)(intptr_t)handle;
    if (h == NULL) return NULL;
    size_t len = 0;
    char *src = bytes_to_cstr(env, source, &len);
    char *fname = jstring_to_cstr(env, filename);
    if (src == NULL || fname == NULL) {
        free(src);
        free(fname);
        return serialize_envelope(h, make_error(h->ctx, "bad_request", "引擎源码为空或过大"));
    }
    h->interrupted = 0;
    h->deadline_ms = now_ms() + CALL_DEADLINE_MS;
    JSValue res = JS_Eval(h->ctx, src, len, fname, JS_EVAL_TYPE_GLOBAL);
    free(src);
    free(fname);
    h->deadline_ms = 0;
    if (JS_IsException(res)) {
        char *msg = exception_message(h->ctx, NULL);
        JSValue err = make_error(h->ctx, h->interrupted ? "engine_timeout" : "engine_error",
                                 h->interrupted ? "引擎执行超时" : (msg ? msg : "引擎求值失败"));
        free(msg);
        return serialize_envelope(h, err);
    }
    JS_FreeValue(h->ctx, res);
    int r = drain_jobs(h);
    if (r < 0) {
        char *msg = exception_message(h->ctx, NULL);
        JSValue err = make_error(h->ctx, "engine_error", msg ? msg : "微任务排空失败");
        free(msg);
        return serialize_envelope(h, err);
    }
    JSValue global = JS_GetGlobalObject(h->ctx);
    JSValue api_obj = JS_GetPropertyStr(h->ctx, global, "__supermanure");
    JSValue ver_val = JS_IsObject(api_obj) ? JS_GetPropertyStr(h->ctx, api_obj, "contractVersion") : JS_UNDEFINED;
    int32_t version = 0;
    JS_ToInt32(h->ctx, &version, ver_val);
    JS_FreeValue(h->ctx, ver_val);
    JS_FreeValue(h->ctx, api_obj);
    JS_FreeValue(h->ctx, global);
    if (version != 1) {
        return serialize_envelope(h, make_error(h->ctx, "not_initialized", "引擎契约版本不匹配"));
    }
    return serialize_envelope(h, make_envelope(h->ctx, 1, NULL, NULL, JS_TRUE));
}

JNI_EXPORT jbyteArray JNICALL
Java_com_supermanure_android_EngineHost_nativeCall(JNIEnv *env, jobject thiz, jlong handle,
                                                   jstring fn, jbyteArray args_json) {
    (void)thiz;
    EngineHandle *h = (EngineHandle *)(intptr_t)handle;
    if (h == NULL) return NULL;
    char *fn_name = jstring_to_cstr(env, fn);
    size_t args_len = 0;
    char *args = bytes_to_cstr(env, args_json, &args_len);
    if (fn_name == NULL || args == NULL) {
        free(fn_name);
        free(args);
        return serialize_envelope(h, make_error(h->ctx, "bad_request", "引擎调用参数无效"));
    }
    JSValue global = JS_GetGlobalObject(h->ctx);
    JSValue api_obj = JS_GetPropertyStr(h->ctx, global, "__supermanure");
    JS_FreeValue(h->ctx, global);
    JSValue func = JS_IsObject(api_obj) ? JS_GetPropertyStr(h->ctx, api_obj, fn_name) : JS_UNDEFINED;
    JS_FreeValue(h->ctx, api_obj);
    if (!JS_IsFunction(h->ctx, func)) {
        free(fn_name);
        free(args);
        JS_FreeValue(h->ctx, func);
        return serialize_envelope(h, make_error(h->ctx, "not_found", "引擎函数不存在"));
    }
    JSValue arr = JS_ParseJSON(h->ctx, args, args_len, "<args>");
    free(args);
    if (JS_IsException(arr) || !JS_IsArray(arr)) {
        free(fn_name);
        if (JS_IsException(arr)) exception_message(h->ctx, NULL);
        JS_FreeValue(h->ctx, arr);
        JS_FreeValue(h->ctx, func);
        return serialize_envelope(h, make_error(h->ctx, "bad_request", "参数不是合法 JSON 数组"));
    }
    JSValue len_val = JS_GetPropertyStr(h->ctx, arr, "length");
    int32_t argc = 0;
    JS_ToInt32(h->ctx, &argc, len_val);
    JS_FreeValue(h->ctx, len_val);
    if (argc < 0 || argc > 64) argc = 0;
    JSValue *argv = (JSValue *)calloc((size_t)(argc > 0 ? argc : 1), sizeof(JSValue));
    if (argv == NULL) {
        free(fn_name);
        JS_FreeValue(h->ctx, arr);
        JS_FreeValue(h->ctx, func);
        return serialize_envelope(h, make_error(h->ctx, "host_error", "参数内存分配失败"));
    }
    for (int32_t i = 0; i < argc; i++) argv[i] = JS_GetPropertyUint32(h->ctx, arr, (uint32_t)i);
    JSValue this_val = JS_GetGlobalObject(h->ctx);
    h->interrupted = 0;
    h->deadline_ms = now_ms() + CALL_DEADLINE_MS;
    JSValue res = JS_Call(h->ctx, func, this_val, argc, argv);
    for (int32_t i = 0; i < argc; i++) JS_FreeValue(h->ctx, argv[i]);
    free(argv);
    JS_FreeValue(h->ctx, this_val);
    JS_FreeValue(h->ctx, arr);
    JS_FreeValue(h->ctx, func);
    h->deadline_ms = 0;

    if (JS_IsException(res)) {
        char *msg = exception_message(h->ctx, NULL);
        free(fn_name);
        JSValue err = make_error(h->ctx, h->interrupted ? "engine_timeout" : "engine_error",
                                 h->interrupted ? "引擎执行超时" : (msg ? msg : "引擎调用失败"));
        free(msg);
        return serialize_envelope(h, err);
    }
    int r = drain_jobs(h);
    if (r < 0) {
        char *msg = exception_message(h->ctx, NULL);
        free(fn_name);
        JSValue err = make_error(h->ctx, "engine_error", msg ? msg : "微任务排空失败");
        free(msg);
        return serialize_envelope(h, err);
    }
    if (JS_IsPromise(res)) {
        JS_FreeValue(h->ctx, res);
        free(fn_name);
        return serialize_envelope(h, make_error(h->ctx, "engine_error", "引擎返回了异步 Promise"));
    }
    int is_tick = strcmp(fn_name, "tickNow") == 0;
    free(fn_name);
    if (is_tick) {
        JSValue json = JS_JSONStringify(h->ctx, res, JS_UNDEFINED, JS_UNDEFINED);
        JS_FreeValue(h->ctx, res);
        if (JS_IsException(json)) {
            exception_message(h->ctx, NULL);
            return serialize_envelope(h, make_error(h->ctx, "engine_error", "tickNow 结果序列化失败"));
        }
        size_t jlen = 0;
        const char *jstr = JS_ToCStringLen(h->ctx, &jlen, json);
        if (jstr == NULL || jlen > 64) {
            JS_FreeCString(h->ctx, jstr);
            JS_FreeValue(h->ctx, json);
            return serialize_envelope(h, make_error(h->ctx, "engine_error", "tickNow 返回值异常"));
        }
        char buf[128];
        snprintf(buf, sizeof(buf), "{\"ok\":true,\"data\":%s}", jstr);
        JS_FreeCString(h->ctx, jstr);
        JS_FreeValue(h->ctx, json);
        JNIEnv *cur = NULL;
        if ((*h->jvm)->GetEnv(h->jvm, (void **)&cur, JNI_VERSION_1_6) != JNI_OK || cur == NULL) return NULL;
        return cstr_to_bytes(cur, buf, strlen(buf));
    }
    return serialize_envelope(h, res);
}
