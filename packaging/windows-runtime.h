#include <bcrypt.h>
#include "quickjs.h"
#include "controller.h"
#include "windows-http.h"

static HANDLE fromDesktop, toDesktop;

static BOOL toWide(JSContext *ctx, JSValueConst value, wchar_t *dest, int size) {
    size_t len;
    const char *text = JS_ToCStringLen(ctx, &len, value);
    if (!text) return FALSE;
    BOOL ok = strlen(text) == len && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, text, -1, dest, size);
    JS_FreeCString(ctx, text);
    return ok;
}

#define HOST_FUNC(name) static JSValue name(JSContext *ctx, JSValueConst self, int argc, JSValueConst *argv)
HOST_FUNC(hostGet) {
    if (argc != 4 || InterlockedIncrement(&activeRequests) > 4) {
        if (argc == 4) InterlockedDecrement(&activeRequests);
        return JS_FALSE;
    }
    Query *q = calloc(1, sizeof(*q));
    if (q && !JS_ToInt32(ctx, &q->id, argv[0]) &&
        toWide(ctx, argv[1], q->url, ARRAYSIZE(q->url)) &&
        toWide(ctx, argv[2], q->key, ARRAYSIZE(q->key)) &&
        toWide(ctx, argv[3], q->thread, ARRAYSIZE(q->thread))) {
        q->owner = GetCurrentThreadId();
        HANDLE thread = CreateThread(NULL, 0, fetchJSON, q, 0, NULL);
        if (thread) { CloseHandle(thread); return JS_TRUE; }
    }
    if (q) SecureZeroMemory(q->key, sizeof(q->key));
    free(q);
    InterlockedDecrement(&activeRequests);
    return JS_FALSE;
}

HOST_FUNC(hostEnv) {
    wchar_t name[256], value[4096];
    if (argc != 1 || !toWide(ctx, argv[0], name, ARRAYSIZE(name))) return JS_UNDEFINED;
    DWORD size = GetEnvironmentVariableW(name, value, ARRAYSIZE(value));
    if (!size || size >= ARRAYSIZE(value)) return JS_UNDEFINED;
    char bytes[16384];
    int n = WideCharToMultiByte(CP_UTF8, 0, value, size, bytes, sizeof(bytes), NULL, NULL);
    return JS_NewStringLen(ctx, bytes, n);
}

HOST_FUNC(hostDigest) {
    if (argc != 1) return JS_NULL;
    size_t n;
    const char *input = JS_ToCStringLen(ctx, &n, argv[0]);
    if (!input) return JS_EXCEPTION;
    unsigned char hash[32];
    NTSTATUS status = BCryptHash(BCRYPT_SHA256_ALG_HANDLE, NULL, 0, (PUCHAR)input, (ULONG)n,
                                 hash, sizeof(hash));
    JS_FreeCString(ctx, input);
    if (status < 0) return JS_NULL;
    const char *hex = "0123456789abcdef";
    char result[64];
    for (int i=0;i<32;i++) {
        result[2*i] = hex[hash[i] >> 4];
        result[2*i+1] = hex[hash[i] & 15];
    }
    return JS_NewStringLen(ctx, result, sizeof(result));
}

#define CACHE_NAME L"input-prediction-cache.json"
static BOOL userPath(wchar_t *path, DWORD capacity, const wchar_t *fileName) {
    DWORD size = GetEnvironmentVariableW(L"CODEX_HOME", path, capacity);
    if (!size) {
        size = GetEnvironmentVariableW(L"USERPROFILE", path, capacity);
        if (!size || size >= capacity-8) return FALSE;
        wcscat(path,L"\\.codex");
    }
    if (size >= capacity || wcslen(path)+1+wcslen(fileName) >= capacity) return FALSE;
    wcscat(path,L"\\");
    wcscat(path,fileName);
    return TRUE;
}

static JSValue readUserFile(JSContext *ctx, const wchar_t *fileName, DWORD limit) {
    wchar_t path[2048];
    if (!userPath(path, ARRAYSIZE(path), fileName)) return JS_NULL;
    HANDLE file = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                              NULL, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    if (file == INVALID_HANDLE_VALUE) return JS_NULL;
    LARGE_INTEGER length;
    JSValue result = JS_NULL;
    if (GetFileSizeEx(file,&length) && length.QuadPart > 0 && length.QuadPart <= limit) {
        DWORD n, count = (DWORD)length.QuadPart;
        char *data = malloc(count);
        if (data && ReadFile(file,data,count,&n,NULL) && n == count) result = JS_NewStringLen(ctx,data,n);
        if (data) SecureZeroMemory(data, count);
        free(data);
    }
    CloseHandle(file);
    return result;
}

HOST_FUNC(hostConfig) {
    return readUserFile(ctx, L"config.toml", 2*1024*1024);
}

HOST_FUNC(hostLoadCache) {
    return readUserFile(ctx, CACHE_NAME, 512*1024);
}

HOST_FUNC(hostSaveCache) {
    wchar_t path[2048], temp[2100];
    if (argc != 1 || !userPath(path, ARRAYSIZE(path), CACHE_NAME)) return JS_FALSE;
    size_t size;
    const char *data = JS_ToCStringLen(ctx, &size, argv[0]);
    if (!data) return JS_EXCEPTION;
    swprintf(temp, ARRAYSIZE(temp), L"%ls.%lu.%llu.tmp", path, GetCurrentProcessId(), GetTickCount64());
    HANDLE file = CreateFileW(temp, GENERIC_WRITE, 0, NULL, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, NULL);
    BOOL ok = FALSE;
    if (file != INVALID_HANDLE_VALUE) {
        DWORD written;
        ok = size <= 512*1024 && WriteFile(file,data,(DWORD)size,&written,NULL) && written == size;
        if (!CloseHandle(file)) ok = FALSE;
        if (ok) ok = MoveFileExW(temp,path,MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH);
        if (!ok) DeleteFileW(temp);
    }
    JS_FreeCString(ctx,data);
    return JS_NewBool(ctx,ok);
}

HOST_FUNC(hostWrite) {
    size_t size;
    const char *text = JS_ToCStringLen(ctx,&size,argv[0]);
    if (!text) return JS_EXCEPTION;
    DWORD sent;
    BOOL ok = WriteFile(toDesktop,text,(DWORD)size,&sent,NULL) && sent == size;
    JS_FreeCString(ctx,text);
    return ok ? JS_UNDEFINED : JS_ThrowInternalError(ctx,"Desktop pipe closed");
}

HOST_FUNC(hostStatus) {
    wchar_t state[32];
    if (!toWide(ctx, argv[0], state, ARRAYSIZE(state))) return JS_UNDEFINED;
    int id;
    if (!wcscmp(state,L"ready")) {
        if (InterlockedExchange(&ready,1)) return JS_UNDEFINED;
        id = CONNECTED;
    } else if (!wcscmp(state,L"enhanced")) id = ENHANCED;
    else if (!wcscmp(state,L"fallback")) id = FALLBACK;
    else if (!wcscmp(state,L"disabled")) id = DISABLED;
    else if (!wcscmp(state,L"update")) id = UPDATE;
    else return JS_UNDEFINED;
    PostMessageW(tray.hWnd, TRAY_STATUS, id, 0);
    return JS_UNDEFINED;
}

static BOOL dispatch(JSContext *ctx, JSValue fn, int id, const char *data, size_t length, DWORD status) {
    JSValue args[] = { JS_NewInt32(ctx,id), data ? JS_NewStringLen(ctx,data,length) : JS_NULL, JS_NewUint32(ctx,status) };
    JSValue result = JS_Call(ctx,fn,JS_UNDEFINED,3,args);
    JS_FreeValue(ctx,args[1]);
    if (JS_IsException(result)) return FALSE;
    JS_FreeValue(ctx,result);
    JSContext *job;
    int n;
    do { n = JS_ExecutePendingJob(JS_GetRuntime(ctx), &job); } while (n > 0);
    return n == 0;
}

// Split CDP on NUL before UTF-8 decoding, including when a pipe read splits a multibyte character.
static DWORD runController(JSContext *ctx, JSValue fn) {
    char *buf = NULL;
    size_t used = 0, capacity = 0;
    DWORD result = 0;
    for (;;) {
        MSG msg;
        while (PeekMessageW(&msg,NULL,HTTP_RESULT,HTTP_RESULT,PM_REMOVE)) {
            Query *q = (Query *)msg.lParam;
            BOOL ok = dispatch(ctx,fn,q->id,q->body,q->length,q->status);
            free(q);
            if (!ok) { result = 2; goto done; }
        }
        DWORD avail;
        if (!PeekNamedPipe(fromDesktop,NULL,0,NULL,&avail,NULL)) break;
        if (!avail) {
            if (!dispatch(ctx,fn,0,NULL,0,0)) { result = 3; break; }
            MsgWaitForMultipleObjects(0,NULL,FALSE,40,QS_POSTMESSAGE);
            continue;
        }
        if (avail > 65536) avail = 65536;
        if (used + avail > capacity) {
            if (used + avail > 16*1024*1024) { result = 4; break; }
            capacity = (used + avail)*2;
            char *larger = realloc(buf,capacity);
            if (!larger) { result = 4; break; }
            buf = larger;
        }
        DWORD n;
        if (!ReadFile(fromDesktop,buf+used,avail,&n,NULL) || !n) break;
        size_t start = 0;
        for (size_t i=used; i<used+n; i++) {
            if (buf[i]) continue;
            if (!dispatch(ctx,fn,0,buf+start,i-start+1,0)) { result = 5; goto done; }
            start = i+1;
        }
        used += n;
        if (start) { used -= start; memmove(buf,buf+start,used); }
    }
done:
    free(buf);
    return result;
}

static DWORD WINAPI runtimeThread(void *unused) {
    MSG msg;
    PeekMessageW(&msg,NULL,0,0,PM_NOREMOVE);
    JSRuntime *rt = JS_NewRuntime();
    if (!rt) return 1;
    JS_SetMemoryLimit(rt, 96*1024*1024);
    JS_SetMaxStackSize(rt, 2*1024*1024);
    JSContext *ctx = JS_NewContext(rt);
    if (!ctx) { JS_FreeRuntime(rt); return 1; }
    JSValue global = JS_GetGlobalObject(ctx);
#define EXPORT(name, n) JS_SetPropertyStr(ctx,global,#name,JS_NewCFunction(ctx,name,#name,n))
    EXPORT(hostEnv,1);
    EXPORT(hostConfig,0);
    EXPORT(hostDigest,1);
    EXPORT(hostLoadCache,0);
    EXPORT(hostSaveCache,1);
    EXPORT(hostStatus,1);
    EXPORT(hostWrite,1);
    EXPORT(hostGet,4);
#undef EXPORT
    JSValue init = JS_Eval(ctx, controller, sizeof(controller)-1, "controller.js", JS_EVAL_TYPE_GLOBAL);
    DWORD result = 1;
    if (!JS_IsException(init)) {
        JSValue fn = JS_GetPropertyStr(ctx, global, "dispatch");
        result = runController(ctx,fn);
        JS_FreeValue(ctx,fn);
    }
    JS_FreeValue(ctx,init);
    JS_FreeValue(ctx,global);
    JS_FreeContext(ctx);
    JS_FreeRuntime(rt);
    return result;
}
